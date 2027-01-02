import { parseTransfer, readFields } from './client.ts'
import type { Invite } from './client.ts'
import { encode } from './protocol.ts'

export async function fragment({ admission: { room, token }, key }: Invite) {
  const fields = [room, token, key].join('.')
  const checksum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fields))
  return '#' + fields + '.' + encode(new Uint8Array(checksum))
}

// People end a sentence with a link. No field ends in these characters.
export async function parse(text: string): Promise<Invite> {
  const hash = text.replace(/[.,;:!?)\]>'"’”]+$/, '')
  const invite = readFields(hash.slice(1).split('.'))
  if (await fragment(invite) !== hash) throw Error('invalid invite')
  return invite
}

// serve.ts writes the one origin approved at start into both clients.
// Without an approval only loopback works.
declare const APPROVED_ORIGIN: string | undefined
const approved = typeof APPROVED_ORIGIN === 'string' ? APPROVED_ORIGIN : undefined

function exact(origin: string, form: RegExp) {
  if (!form.test(origin) || new URL(origin).origin !== origin) throw Error('invalid')
  return origin
}

// Browsers need https here for Web Crypto. The .internal suffix is reserved for private networks.
export function privateOrigin(origin: string) {
  return exact(origin, /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.internal(:[1-9][0-9]{0,4})?$/)
}

// The disposable hosted build selects a single workers.dev name.
export function hostedOrigin(origin: string) {
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
  return exact(origin, new RegExp('^https://' + label + '\\.' + label + '\\.workers\\.dev$'))
}

export function roomOrigin(origin: string) {
  if (approved === undefined) return exact(origin, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/)
  if (origin !== approved) throw Error('invalid')
  return origin
}

export async function browserLink(origin: string, raw: string) {
  return roomOrigin(origin) + '/' + await fragment(parseTransfer(raw))
}
