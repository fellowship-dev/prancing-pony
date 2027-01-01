import { DurableObject } from 'cloudflare:workers'
import { callerAddress } from './hosted-address.ts'
import { durableRelay, sweepRelay } from './durable-relay.ts'
import type { Storage } from './durable-sqlite.ts'
import { roomExchange } from './room-exchange.ts'
import type { Relay } from './relay.ts'
import type { Packet } from './wire.ts'

declare const APPROVED_ORIGIN: string
declare const DEADLINE: number
declare const ROOM_ASSETS: Record<string, { filename: string, type: string }>

type Fetcher = { fetch(request: Request): Promise<Response> }
type Env = {
  ROOM: { getByName(name: string): Fetcher }
  ASSETS: Fetcher
}

const security = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'self'; img-src data: 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  'X-Robots-Tag': 'noindex'
}
const denied = (status = 400) => new Response('denied', { status, headers: security })

async function boundedText(request: Request, maximum: number) {
  if (!request.body) throw Error('missing body')
  const reader = request.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let text = ''
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return text + decoder.decode()
      size += chunk.value.length
      if (size > maximum) throw Error('body too large')
      text += decoder.decode(chunk.value, { stream: true })
    }
  } finally { await reader.cancel().catch(() => {}) }
}

const mailboxPath = /^\/mailbox\/([a-f0-9]{64})$/
const pickupCode = /^[a-f0-9]{64}$/
const parcelForm = /^[A-Za-z0-9_-]{38,1500}$/
const parcelLifetime = 120_000

export default {
  async fetch(request: Request, env: Env) {
    if (Date.now() >= DEADLINE) return denied(410)
    try {
      const url = new URL(request.url)
      if (url.origin !== APPROVED_ORIGIN || url.href !== url.origin + url.pathname) return denied()
      const asset = Object.hasOwn(ROOM_ASSETS, url.pathname) && ROOM_ASSETS[url.pathname]
      if (request.method === 'GET' && asset) {
        const response = await env.ASSETS.fetch(new Request(new URL(asset.filename, APPROVED_ORIGIN)))
        if (Date.now() >= DEADLINE) return denied(410)
        if (!response.ok) return denied(404)
        const headers = new Headers(security)
        headers.set('Content-Type', asset.type + '; charset=utf-8')
        if (url.pathname === '/agent.mjs' || url.pathname === '/agent.mjs.sha256')
          headers.set('Content-Disposition', 'attachment')
        return new Response(response.body, { headers })
      }

      if (request.headers.get('Origin') !== APPROVED_ORIGIN) return denied()
      if (url.pathname === '/relay' && request.method === 'POST' &&
          request.headers.get('Content-Type') === 'application/json') {
        // A same-zone Worker subrequest can set the address through x-real-ip.
        if (request.headers.has('CF-Worker')) return denied()
        const source = callerAddress(request.headers.get('CF-Connecting-IP'))
        if (!source) return denied()
        return await env.ROOM.getByName('relay').fetch(new Request(request.url, {
          method: 'POST', body: await boundedText(request, 20000), signal: request.signal,
          headers: { 'X-Relay-Source': source }
        }))
      }

      if (mailboxPath.test(url.pathname) && ['POST', 'GET'].includes(request.method)) {
        const headers = new Headers()
        const code = request.headers.get('X-Pickup-Code')
        if (code) headers.set('X-Pickup-Code', code)
        return await env.ROOM.getByName('mailbox').fetch(new Request(request.url, {
          method: request.method, headers,
          body: request.method === 'POST' ? await boundedText(request, 1500) : undefined
        }))
      }
      return denied()
    } catch { return denied() }
  }
}

export class Room extends DurableObject {
  private relay?: Relay
  private exchange?: ReturnType<typeof roomExchange>
  private lastSweep = 0
  private scheduled = false
  private get storage() {
    return this.ctx.storage as Storage & { getAlarm(): Promise<number | null>, setAlarm(at: number): Promise<void> }
  }

  private open() {
    if (!this.relay) {
      this.relay = durableRelay(this.storage)
      this.exchange = roomExchange(this.relay)
      this.lastSweep = Date.now()
    } else if (Date.now() - this.lastSweep >= 60_000) {
      sweepRelay(this.relay)
      this.lastSweep = Date.now()
    }
    return this.relay
  }

  // An evicted object runs no timer. The alarm wakes it, so ended rooms and old
  // addresses leave even when nobody sends another request.
  private async schedule() {
    if (!this.scheduled && await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now() + 60_000)
    this.scheduled = true
  }

  async alarm() {
    // Cleanup goes on after the deadline, until nothing is left.
    this.scheduled = false
    const relay = this.open()
    sweepRelay(relay)
    if (relay.needsCleanup()) await this.schedule()
  }

  async fetch(request: Request): Promise<Response> {
    if (Date.now() >= DEADLINE) return denied(410)
    try {
      const path = new URL(request.url).pathname
      const mailbox = mailboxPath.exec(path)
      if (mailbox) return await this.mailbox(request, mailbox[1])
      if (path !== '/relay') return denied()
      const action = JSON.parse(await request.text())
      const id = crypto.randomUUID().replaceAll('-', '')
      const packet: Packet = { ...action, id }
      const source = request.headers.get('X-Relay-Source')
      if (!source) return denied()
      this.open()
      await this.schedule()
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, Math.min(31_000, DEADLINE - Date.now())))])
      const result = await this.exchange!(packet, signal, source)
      if (Date.now() >= DEADLINE) return denied(410)
      if (result.id !== id) return denied()
      const headers = new Headers(security)
      headers.set('Content-Type', 'application/json')
      if (result.error === 'wait') headers.set('Retry-After', String(result.retryAfter))
      return Response.json(result, { status: result.error === 'wait' ? 429 : 200, headers })
    } catch { return denied() }
  }

  private async mailbox(request: Request, channel: string) {
    const posting = request.method === 'POST'
    let parcel: string | undefined
    if (posting) {
      parcel = await request.text()
      if (!parcelForm.test(parcel)) return denied()
    } else {
      const code = request.headers.get('X-Pickup-Code')
      if (!code || !pickupCode.test(code)) return denied(404)
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code))
      if (Buffer.from(digest).toString('hex') !== channel) return denied(404)
    }
    const now = Date.now()
    if (now >= DEADLINE) return denied(410)
    const sql = this.storage.sql
    return this.storage.transactionSync(() => {
      sql.exec('CREATE TABLE IF NOT EXISTS mailbox (channel TEXT PRIMARY KEY, parcel TEXT, expires INTEGER) STRICT')
      sql.exec('DELETE FROM mailbox WHERE expires <= ?', now)
      const row = sql.exec('SELECT parcel FROM mailbox WHERE channel=?', channel).toArray()[0]
      if (posting) {
        if (row) return denied(409)
        const count = sql.exec('SELECT COUNT(*) AS n FROM mailbox').toArray()[0].n
        if (Number(count) >= 8) return denied(429)
        sql.exec('INSERT INTO mailbox VALUES (?, ?, ?)', channel, parcel!, now + parcelLifetime)
        return new Response(null, { status: 201, headers: security })
      }
      if (!row || typeof row.parcel !== 'string') return denied(404)
      sql.exec('UPDATE mailbox SET parcel=NULL WHERE channel=?', channel)
      return new Response(row.parcel, { headers: security })
    })
  }
}
