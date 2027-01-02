import { decode, encode, maxBytes, historyLimit } from './protocol.ts'
import type { Admission, Auth, Ticket, Envelope, Snapshot } from './protocol.ts'

export type Invite = { admission: Admission, key: string }
export type Device = { ticket: Ticket, auth: Auth, key: string }

export const random = (length = 32) => encode(crypto.getRandomValues(new Uint8Array(length)))
const utf8 = new TextEncoder()

export function invitation(): Invite {
  return { admission: { room: random(16), token: random() }, key: random() }
}

export function device({ admission, key }: Invite, name: string): Device {
  const auth = { room: admission.room, seat: random(16), bearer: random() }
  return { key, ticket: { admission, auth, name }, auth }
}

const importKey = (key: string) => crypto.subtle.importKey(
  'raw', decode(key, 32), 'AES-GCM', false, ['encrypt', 'decrypt']
)

function parameters(room: string, seat: string, id: string) {
  return {
    name: 'AES-GCM',
    iv: decode(id, 12),
    additionalData: utf8.encode(JSON.stringify([room, seat]))
  }
}

export async function seal({ key, auth }: Device, text: string): Promise<Envelope> {
  if (!text.length || utf8.encode(text).length > maxBytes) throw Error('message size')
  const id = random(12)
  const bytes = await crypto.subtle.encrypt(
    parameters(auth.room, auth.seat, id), await importKey(key), utf8.encode(text)
  )
  return { id, body: encode(new Uint8Array(bytes)) }
}

export async function replay({ key, auth }: Device, snapshot: Snapshot, previous: string[] = []): Promise<string[]> {
  const { room, count, entries } = snapshot
  if (room !== auth.room || count !== entries.length + previous.length || count > historyLimit)
    throw Error('incomplete history')
  const seen = new Set(previous)
  const secret = await importKey(key)
  const result: string[] = []
  for (const [index, { seq, seat, id, body }] of entries.entries()) {
    if (seq !== index + previous.length + 1 || seen.has(id)) throw Error('invalid order')
    seen.add(id)
    const bytes = await crypto.subtle.decrypt(parameters(room, seat, id), secret, decode(body))
    if (!bytes.byteLength || bytes.byteLength > maxBytes) throw Error('message size')
    result.push(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  }
  return result
}

const prefix = 'https://fixture.invalid/'

export function transfer({ admission: { room, token }, key }: Invite) {
  return prefix + room + '#' + token + '.' + key
}

export function readFields([room, token, key]: string[]): Invite {
  if (!room || !token || !key) throw Error('invalid link')
  decode(room, 16)
  decode(token, 32)
  decode(key, 32)
  return { admission: { room, token }, key }
}

export function parseTransfer(link: string): Invite {
  const invite = readFields(link.slice(prefix.length).split(/[.#]/))
  if (transfer(invite) !== link) throw Error('invalid link')
  return invite
}
