import { DurableObject } from 'cloudflare:workers'
import { callerAddress } from './hosted-address.ts'
import { durableRelay, sweepRelay } from './durable-relay.ts'
import type { Storage } from './durable-sqlite.ts'
import { roomExchange } from './room-exchange.ts'
import type { Relay } from './relay.ts'
import type { Packet } from './wire.ts'

declare const APPROVED_ORIGIN: string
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

export default {
  async fetch(request: Request, env: Env) {
    try {
      const url = new URL(request.url)
      if (url.origin !== APPROVED_ORIGIN || url.href !== url.origin + url.pathname) return denied()
      const asset = Object.hasOwn(ROOM_ASSETS, url.pathname) && ROOM_ASSETS[url.pathname]
      if (request.method === 'GET' && asset) {
        const response = await env.ASSETS.fetch(new Request(new URL(asset.filename, APPROVED_ORIGIN)))
        if (!response.ok) return denied(404)
        const headers = new Headers(security)
        headers.set('Content-Type', asset.type.startsWith('text/') ? asset.type + '; charset=utf-8' : asset.type)
        if (url.pathname === '/agent.mjs' || url.pathname === '/agent.mjs.sha256')
          headers.set('Content-Disposition', 'attachment')
        return new Response(response.body, { headers })
      }

      if (url.pathname !== '/relay') return denied(404)
      if (request.method !== 'POST' || request.headers.get('Origin') !== APPROVED_ORIGIN ||
          request.headers.get('Content-Type') !== 'application/json') return denied()
      // A same-zone Worker subrequest can set the address through x-real-ip.
      if (request.headers.has('CF-Worker')) return denied()
      const source = callerAddress(request.headers.get('CF-Connecting-IP'))
      if (!source) return denied()
      return await env.ROOM.getByName('relay').fetch(new Request(request.url, {
        method: 'POST', body: await boundedText(request, 20000), signal: request.signal,
        headers: { 'X-Relay-Source': source }
      }))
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
    this.scheduled = false
    const relay = this.open()
    sweepRelay(relay)
    if (relay.needsCleanup()) await this.schedule()
  }

  async fetch(request: Request): Promise<Response> {
    try {
      if (new URL(request.url).pathname !== '/relay' || request.method !== 'POST') return denied(404)
      const action = JSON.parse(await request.text())
      const id = crypto.randomUUID().replaceAll('-', '')
      const packet: Packet = { ...action, id }
      const source = request.headers.get('X-Relay-Source')
      if (!source) return denied()
      this.open()
      await this.schedule()
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(31_000)])
      const result = await this.exchange!(packet, signal, source)
      if (result.id !== id) return denied()
      const headers = new Headers(security)
      headers.set('Content-Type', 'application/json')
      if (result.error === 'wait') headers.set('Retry-After', String(result.retryAfter))
      return Response.json(result, { status: result.error === 'wait' ? 429 : 200, headers })
    } catch { return denied() }
  }
}
