export type Admission = { room: string, token: string }
export type Auth = { room: string, seat: string, bearer: string }
export type Ticket = { admission: Admission, auth: Auth, name: string, agent?: boolean }
export type Envelope = { id: string, body: string }
export type Entry = Envelope & { seq: number, seat: string, ts?: number }
export type Snapshot = { room: string, count: number, entries: Entry[] }
export const maxBytes = 8192
export const maxPosts = 500
export const capacity = 4
export const historyLimit = 4096
export type Creator = Pick<Auth, 'room' | 'bearer'>
// Every client cleans a name this way before it checks the rule below.
export const cleanName = (name: string) => name.replace(/^ +| +$/g, '').normalize('NFC')
// Latin only, in one normal form, so look-alike letters cannot copy a name.
export const validName = (name: string) => typeof name === 'string' &&
  /^[\p{Script=Latin}0-9][\p{Script=Latin}0-9 _-]{0,39}$/u.test(name) &&
  name === name.trim().normalize('NFKC')

export function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decode(value: string, length?: number) {
  if (typeof value !== 'string' || value.length > 2 * (maxBytes + 16))
    throw Error('invalid encoding')
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) throw Error('invalid encoding')
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0))
  if (encode(bytes) !== value || (length !== undefined && bytes.length !== length))
    throw Error('invalid encoding')
  return bytes
}

export type Plan = {
  state: 'free' | 'blocked' | 'active' | 'lapsed'
  claimable: boolean
  deleteAt?: number
  delegate?: string
  seatLimit: number
  postLimit: number
}

export type Roster = {
  plan?: Plan
  seats: { seat: string, name: string, agent: number, connected?: number | null }[]
  remaining: number
  count: number
  expires: number
  // The relay's time, with a read or a wait.
  now?: number
  warning: boolean
  readOnly: boolean
}

export type Request =
  | { op: 'create', admission: Admission, bearer?: string }
  | { op: 'close', creator: Creator }
  | { op: 'watch', auth: Auth, count: number, seats: number, listening: string[], ms: number }
  | { op: 'preview', admission: Admission }
  | { op: 'join', ticket: Ticket }
  | { op: 'read', ticket: Ticket, after?: number }
  | { op: 'post', auth: Auth, envelope: Envelope }

export type Packet = Request & { id: string }
export type Response = {
  id: string
  error?: 'refused' | 'wait'
  reason?: string
  retryAfter?: number
  seq?: number
  snapshot?: Snapshot
  listening?: string[]
  status?: Roster
}
