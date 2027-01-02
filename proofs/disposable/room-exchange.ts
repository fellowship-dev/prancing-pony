import type { Relay } from './relay.ts'
import { dispatch, type Packet, type Response } from './wire.ts'

export function roomExchange(relay: Relay) {
  const held = new Set<{ room: string, listener?: string, wake: () => void }>()
  function listeners(room: string) {
    return [...new Set([...held].flatMap(w => w.room === room && w.listener ? [w.listener] : []))]
  }
  function notify(room: string) {
    for (const call of [...held]) if (call.room === room) call.wake()
  }

  async function watch(packet: Extract<Packet, { op: 'watch' }>, signal: AbortSignal, status: NonNullable<Response['status']>): Promise<Response> {
    const { auth, id, ms } = packet
    const { room, seat } = auth
    const agent = status.seats.find(s => s.seat === seat)?.agent
    const changed = !agent && (status.seats.length !== packet.seats ||
      JSON.stringify(listeners(room)) !== JSON.stringify(packet.listening))
    if (status.count === packet.count && !changed && !signal.aborted) {
      await new Promise<void>(done => {
        const call = { room, listener: agent ? seat : undefined, wake() {
          try {
            const next = relay.inspect(auth)
            if (next.count === packet.count && (agent || (next.seats.length === packet.seats &&
              JSON.stringify(listeners(room)) === JSON.stringify(packet.listening)))) return
          } catch { /* Closed while waiting. Check access again below. */ }
          finish()
        } }
        const finish = () => {
          if (!held.delete(call)) return
          clearTimeout(timer)
          signal.removeEventListener('abort', finish)
          if (agent) notify(room)
          done()
        }
        const timer = setTimeout(finish, Math.min(ms, Math.max(1, relay.timeLeft(status.expires))))
        held.add(call)
        signal.addEventListener('abort', finish)
        if (agent) notify(room)
      })
    }
    return { id, status: relay.inspect(auth), listening: listeners(room) }
  }

  return async (packet: Packet, signal: AbortSignal, source: string): Promise<Response> => {
    const result = dispatch(relay, packet, source)
    if (packet.op === 'watch' && result.status) {
      try { return await watch(packet, signal, result.status) }
      catch (e) {
        return { id: packet.id, error: 'refused', reason:
          e instanceof Error && e.message === 'closed or expired' ? e.message : 'denied' }
      }
    }
    if (!result.error) {
      if (packet.op === 'post') notify(packet.auth.room)
      if (packet.op === 'join') notify(packet.ticket.auth.room)
      if (packet.op === 'close') notify(packet.creator.room)
      if (packet.op === 'read') result.listening = listeners(packet.ticket.auth.room)
      if (packet.op === 'preview') result.listening = listeners(packet.admission.room)
    }
    return result
  }
}
