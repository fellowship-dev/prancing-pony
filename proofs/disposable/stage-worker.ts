// The only ingress remains the free Worker, including its address and origin checks.
export { default } from './production-worker.ts'
import { Room as FreeRoom } from './production-worker.ts'
import { reserveStage } from './stage-budget.ts'

export class Room extends FreeRoom {
  async fetch(request: Request) {
    const source = request.headers.get('X-Relay-Source')
    if (!source) return new Response('denied', { status: 400 })
    let op: string
    try { ({ op } = await request.clone().json<{ op: string }>()) }
    catch { return new Response('denied', { status: 400 }) }
    const storage = this.ctx.storage
    const retryAfter = reserveStage(storage, source, op, Date.now())
    if (await storage.getAlarm() === null) await storage.setAlarm(Date.now() + 60000)
    if (retryAfter) {
      const reason = op === 'create' ? 'create limit' : op === 'post' ? 'rate limited' : 'access limit'
      return Response.json({ id: crypto.randomUUID().replaceAll('-', ''), error: 'wait', reason, retryAfter },
        { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' } })
    }
    return super.fetch(request)
  }

  async alarm() {
    await super.alarm()
    const storage = this.ctx.storage
    storage.sql.exec('DELETE FROM stage_limits WHERE until_ms <= ?', Date.now())
    if (storage.sql.exec('SELECT 1 FROM stage_limits LIMIT 1').toArray().length &&
        await storage.getAlarm() === null) await storage.setAlarm(Date.now() + 60000)
  }
}
