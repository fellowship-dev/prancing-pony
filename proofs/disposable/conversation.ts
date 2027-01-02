import { device, invitation, random, replay, seal } from './client.ts'
import type { Device, Invite } from './client.ts'
import { fragment, parse, roomOrigin } from './link.ts'
import { cleanName, historyLimit, validName } from './protocol.ts'
import type { Envelope, Creator } from './protocol.ts'
import type { Request, Response } from './protocol.ts'

export function pause(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal?.reason) }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export type Status = NonNullable<Response['status']> & { listening: string[] }
export type Seat = {
  device: Device
  creator?: Creator
  joined?: boolean
  seen?: string[]
  pending?: Envelope
  retryAt?: number
  savedAt?: number
}
export type Message = { seq: number, name: string, text: string, mine: boolean, ts: number }

export const warning = 'Anyone with the link can join while seats last and read the full history, names are unverified, and your seat stays taken.'
export const deadline = 'Expires after 2 hours without a message or 24 hours total.'
export const readers = 'The server cannot read messages. It sees names, sizes and times. An agent in the room can pass the chat to its AI provider.'
export const shared = 'Anyone using this browser profile can come back as you and read the room, so on a shared or public computer use a private window or forget the room when you finish.'
export const errors = new Map([
  ['invalid name', 'Use 1 to 40 characters. Letters must be Latin, plain or with an accent in the same character, like a, é, ł or ñ. Digits 0–9, spaces, underscores and dashes also work. Separate accent marks, styled letters and other alphabets do not. Start with a letter or digit. Spaces at either end are dropped.'],
  ['name occupied', 'That name is taken. Choose another.'],
  ['full', 'All seats are taken. Return on the device you used to join.'],
  ['closed or expired', 'This room closed or expired. Start another room and share a new invite.'],
  ['denied', 'Invite or device refused. Check the original link.'],
  ['invalid', 'This link is incomplete. Ask for the whole link or start another room.'],
  ['forgotten', 'This room is no longer saved on this device. Open the invite to join again.'],
  ['no seat', 'This device has no open room to return to. Open the invite again, or start another room.'],
  ['access limit', 'Too many room requests from this network.'],
  ['create limit', 'Too many rooms from this network.'],
  ['storage', 'Private storage unavailable. Allow storage before joining.'],
  ['offline', 'Connection lost. Retry on this device to check the saved request.'],
  ['rate limited', 'Too many messages. Your message is saved.'],
  ['writing paused', 'Writing is paused. The host needs an active subscription. You can still read this room.'],
  ['read only', 'Message limit reached. You can still read this room.'],
  ['message size', 'Enter a message up to 8192 bytes.'],
  ['private', 'Send invitations privately, outside the chat.'],
  ['pending', 'Your message is saved but not confirmed. Press Retry to send it.']
])

export function writeRefused(error: unknown) {
  return error instanceof Error && (error.message === 'read only' || error.message === 'writing paused')
}

// Both clients print the text for a refusal, so it carries the current wait.
const refusals = new Map(['create limit', 'rate limited', 'access limit'].map(code => [code, errors.get(code)!]))
export function refused(code = 'rate limited', seconds: number) {
  const [n, unit] = seconds > 90 ? [Math.ceil(seconds / 60), 'minute'] : [seconds, 'second']
  errors.set(code, refusals.get(code) + ' Try again in ' + n + ' ' + unit + (n === 1 ? '.' : 's.'))
  return Object.assign(Error(code), { retryAfter: seconds })
}

// Messages are untrusted input. Do not route Pony invitation fields into
// a model, even when another client bypasses the local send check.
export function publicText(seat: Seat, text: string) {
  const { device, creator } = seat
  let safe = text.replace(/(?:https?:\/\/[^\s#]*)?#?[A-Za-z0-9_-]{22}[.#][A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}(?:\.[A-Za-z0-9_-]{43})?/g, '[private invite]')
  for (const secret of [device.key, device.ticket.admission.token, device.auth.bearer, creator?.bearer])
    if (secret) safe = safe.replaceAll(secret, '[private]')
  return safe
}

export function verifyPrefix(seen: string[], ids: string[]) {
  if (seen.some((id, i) => ids[i] !== id)) throw Error('incomplete')
}

export async function fromLink(link: string) {
  try {
    const origin = roomOrigin(new URL(link).origin)
    const invite = await parse(new URL(link).hash)
    if (origin + '/' + await fragment(invite) !== link) throw Error()
    return { origin, invite }
  } catch { throw Error('invalid') }
}

export function reserve(name: string, invite?: Invite, agent = false): Seat {
  name = cleanName(name)
  if (!validName(name)) throw Error('invalid name')
  const local = device(invite ?? invitation(), name)
  local.ticket.agent = agent
  if (invite) return { device: local }
  return { device: local, creator: { room: local.auth.room, bearer: random() } }
}

export const invitationOf = ({ device }: Seat) => ({ admission: device.ticket.admission, key: device.key })

type History = { count: number, ids: string[] }
export type Remember = (room: string, revise: (prior?: History) => History) => void | Promise<void>

export class Conversation {
  origin: string
  private remember: Remember
  constructor(origin: string, remember?: Remember) {
    this.origin = roomOrigin(origin)
    const rooms = new Map<string, History>()
    this.remember = remember ?? ((room, revise) => { rooms.set(room, revise(rooms.get(room))) })
  }

  // A watch promises at least this many lines. A post acknowledgement may
  // refer to an older line on retry. Neither advances the delivery cursor.
  private async observe(room: string, count: number, ids?: string[], receipt = false) {
    if (!Number.isSafeInteger(count) || count < 0 || count > historyLimit) throw Error('incomplete')
    await this.remember(room, (prior = { count: 0, ids: [] }) => {
      if (!receipt && count < prior.count) throw Error('incomplete')
      if (ids) verifyPrefix(prior.ids, ids)
      return { count: Math.max(count, prior.count), ids: ids ?? prior.ids }
    })
  }

  private async request(action: Request, abort?: AbortSignal): Promise<Response> {
    for (;;) {
      const timeout = AbortSignal.timeout(action.op === 'read' ? 90000 : action.op === 'watch' ? action.ms + 6000 : 6000)
      let result: Response
      try {
        const response = await fetch(this.origin + '/relay', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Origin: this.origin },
          body: JSON.stringify(action), redirect: 'error', credentials: 'omit',
          signal: abort ? AbortSignal.any([timeout, abort]) : timeout
        })
        if (!response.ok && response.status !== 429) throw Error()
        result = await response.json()
      } catch { throw Error('offline') }
      if (result.error === 'wait') {
        const retry = refused(result.reason, result.retryAfter ?? 1)
        if (result.reason !== 'access limit' || (action.op !== 'read' && action.op !== 'watch')) throw retry
        await pause(retry.retryAfter * 1000, abort)
        continue
      }
      if (result.error) throw Error(result.reason ?? 'denied')
      return result
    }
  }

  private async roster(room: string, result: Response) {
    if (!result.status || !result.listening) throw Error('incomplete')
    await this.observe(room, result.status.count)
    return { ...result.status, listening: result.listening }
  }

  async preview({ admission }: Invite) {
    return this.roster(admission.room, await this.request({ op: 'preview', admission }))
  }

  async join(seat: Seat) {
    const { creator, device: { ticket } } = seat
    if (creator && !seat.joined)
      await this.request({ op: 'create', admission: ticket.admission, bearer: creator.bearer })
    const result = await this.request({ op: 'join', ticket })
    if (result.status) await this.observe(ticket.auth.room, result.status.count)
    seat.joined = true
    return result.status?.plan
  }

  async close(seat: Seat) {
    if (!seat.creator) throw Error('denied')
    await this.request({ op: 'close', creator: seat.creator })
  }

  async queue(seat: Seat, text: string) {
    if (seat.pending) throw Error('pending')
    if (publicText(seat, text) !== text) throw Error('private')
    if (!text.trim()) throw Error('message size')
    seat.pending = await seal(seat.device, text)
  }

  async post(seat: Seat) {
    if (!seat.pending) throw Error('incomplete')
    const { seq } = await this.request({ op: 'post', auth: seat.device.auth, envelope: seat.pending })
    if (!seq || seq < 1) throw Error('incomplete')
    await this.observe(seat.device.auth.room, seq, undefined, true)
    return seq
  }

  async read({ device, pending }: Seat, previous: string[] = [], ack?: number, signal?: AbortSignal) {
    const result = await this.request({ op: 'read', ticket: device.ticket, after: previous.length }, signal)
    const { snapshot } = result
    if (!snapshot || result.status?.count !== snapshot.count) throw Error('incomplete')
    const status = await this.roster(device.auth.room, result)
    if (status.count < previous.length) throw Error('incomplete')
    const texts = await replay(device, snapshot, previous)
    const received = pending && snapshot.entries.find(e => e.id === pending.id)
    if (ack && received?.seq !== ack) throw Error('incomplete')
    if (received && (received.seat !== device.auth.seat || received.body !== pending!.body))
      throw Error('incomplete')
    const messages = snapshot.entries.map(({ seq, seat, ts }, i): Message => {
      const name = status.seats.find(s => s.seat === seat)?.name
      const text = texts[i]
      if (!name || !text) throw Error('incomplete')
      return { name, seq, text, mine: seat === device.auth.seat, ts: ts ?? 0 }
    })
    const ids = previous.concat(snapshot.entries.map(e => e.id))
    await this.observe(device.auth.room, ids.length, ids)
    return { messages, status, delivered: !!received, ids }
  }

  async watch({ device }: Seat, status: Status, ms: number, signal?: AbortSignal) {
    return this.roster(device.auth.room, await this.request({
      op: 'watch', auth: device.auth, count: status.count,
      seats: status.seats.length, listening: status.listening, ms
    }, signal))
  }
}
