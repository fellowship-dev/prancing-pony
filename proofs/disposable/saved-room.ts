import { readFields } from './client.ts'
import type { Seat } from './conversation.ts'
import { decode } from './protocol.ts'

export type SavedSeat = Seat & { planEnabled?: boolean, companions?: string[] }
export const roomSelection = 'one-time-selection'

// A listing is not a ticket. Recheck the saved seat at the point of use,
// including after another tab has forgotten it. Never try a replacement join.
export function localRoom(room: string): SavedSeat | undefined {
  try {
    const seat: SavedSeat = JSON.parse(localStorage.getItem('one-time:' + room) ?? 'null')
    const { auth, key, ticket } = seat.device
    if (!seat.joined || auth.room !== room || ticket.admission.room !== room ||
        ticket.auth.room !== room || ticket.auth.seat !== auth.seat || ticket.auth.bearer !== auth.bearer) return
    readFields([room, ticket.admission.token, key])
    decode(auth.seat, 16)
    decode(auth.bearer, 32)
    return seat
  } catch { return }
}
