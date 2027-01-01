import type { Relay } from './relay.ts'
import type { Packet, Response } from './protocol.ts'
export type { Packet, Request, Response } from './protocol.ts'

const reasons = ['closed or expired', 'name occupied', 'full', 'invalid name', 'read only', 'writing paused', 'create limit']

export function dispatch(relay: Relay, req: Packet, source: string): Response {
  const { id } = req
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw Error('bad request')
  try {
    switch (req.op) {
      case 'create':
        relay.create(req.admission, source, req.bearer)
        return { id }
      case 'close':
        relay.close(req.creator)
        return { id }
      case 'preview':
        return { id, status: relay.from(source).preview(req.admission) }
      case 'join':
        return { id, status: relay.from(source).join(req.ticket) }
      case 'read':
        return { id, ...relay.from(source).read(req.ticket, req.after) }
      case 'watch':
        if (!Number.isSafeInteger(req.ms) || req.ms <= 0 || req.ms > 30000) throw Error('bad request')
        return { id, status: relay.from(source).watch(req.auth) }
      case 'post':
        return { id, seq: relay.from(source).post(req.auth, req.envelope) }
      default: throw Error('bad request')
    }
  } catch (e) {
    if (e instanceof Error && 'retryAfter' in e && typeof e.retryAfter === 'number')
      return { id, error: 'wait', reason: e.message, retryAfter: e.retryAfter }
    const reason = e instanceof Error && reasons.includes(e.message) ? e.message : 'denied'
    return { id, error: 'refused', reason }
  }
}
