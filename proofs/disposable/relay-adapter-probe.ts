// Private test fixture. This module is never imported by the deployed Worker.
import { DurableObject } from 'cloudflare:workers'
import { durableRelay, sweepRelay } from './durable-relay.ts'

const methods = ['create', 'preview', 'inspect', 'join', 'post', 'history', 'read', 'watch', 'close'] as const
type Operation = typeof methods[number]

export class Probe extends DurableObject {
  private relay?: ReturnType<typeof durableRelay>
  private now = 0
  private swept = 0

  async fetch(request: Request) {
    const { method, now, args, source, sql } = await request.json() as {
      method: string, now: number, args: unknown[], source?: string, sql: string
    }
    try {
      const store = this.ctx.storage
      if (method === 'sql') {
        const query = sql === "SELECT name FROM pragma_table_info('seats') WHERE name='connected'"
        const rows = store.sql.exec(query ? 'PRAGMA table_info(seats)' : sql, ...args).toArray()
        return Response.json({ value: query ? rows.filter(row => row.name === 'connected') : rows })
      }
      if (method === 'stop') {
        this.relay = undefined
        return Response.json({})
      }
      this.now = now
      if (!this.relay || method === 'start') {
        this.relay = durableRelay(store, () => this.now)
        this.swept = now
      }
      if (method === 'start') return Response.json({})
      if (!methods.includes(method as Operation)) return Response.json({ error: 'bad test operation' })
      if (now - this.swept >= 60_000) {
        sweepRelay(this.relay)
        this.swept = now
      }
      const relay = source === undefined ? this.relay : this.relay.from(source)
      const run = relay[method as Operation] as (...args: unknown[]) => unknown
      return Response.json({ value: run.apply(relay, args) })
    } catch (error) {
      const fault = error as Error & { retryAfter?: number, status?: number }
      return Response.json({ error: fault.message, details: { retryAfter: fault.retryAfter, status: fault.status } })
    }
  }
}

export default {
  fetch(request: Request, env: { PROBE: DurableObjectNamespace }) {
    const name = new URL(request.url).pathname.slice(1)
    if (!/^[a-f0-9]{64}$/.test(name)) return new Response(null, { status: 404 })
    return env.PROBE.getByName(name).fetch(request)
  }
}
