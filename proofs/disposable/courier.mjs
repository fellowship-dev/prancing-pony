// Test stand-in for a private messenger between two devices that already know each other.
// It runs on its own address, away from the room host, and only ever holds a sealed parcel.
// The two devices agree a pickup code and a sealing key before any room exists.
import {
  createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync,
  randomBytes, timingSafeEqual
} from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer as createPlainServer } from 'node:http'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const digest = text => createHash('sha256').update(text).digest()

function agree(mine, theirs) {
  const publicKey = createPublicKey({ key: Buffer.from(theirs, 'base64url'), format: 'der', type: 'spki' })
  const secret = diffieHellman({ privateKey: mine.privateKey, publicKey })
  const derive = use => Buffer.from(hkdfSync('sha256', secret, '', use, 32))
  return { code: derive('pickup code').toString('base64url'), key: derive('sealing key') }
}
const spoken = pair => pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')

// The devices exchange public keys directly. Neither the room host nor the courier takes part.
// They recognise each other by network address only.
export async function expectPeer(address, port, peer) {
  const pair = generateKeyPairSync('x25519')
  const agreed = Promise.withResolvers()
  const server = createPlainServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) if ((body += chunk).length > 200) return req.destroy()
    if (req.socket.remoteAddress !== peer) return req.destroy()
    res.end(spoken(pair), () => { server.close(); agreed.resolve(agree(pair, body)) })
  })
  server.listen(port, address)
  return agreed.promise
}
export async function meetPeer(url) {
  const pair = generateKeyPairSync('x25519')
  for (let i = 0; i < 600; i++) {
    const answer = await fetch(url, { method: 'POST', body: spoken(pair) }).then(r => r.text(), () => undefined)
    if (answer) return agree(pair, answer)
    await delay(50)
  }
  throw Error('peer missing')
}

function seal(key, text) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString('base64url')
}
export function unseal(key, parcel) {
  const bytes = Buffer.from(parcel, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  decipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString()
}

// Everything the sender hands to the courier.
export const wrap = ({ code, key }, invite) =>
  JSON.stringify({ label: digest(code).toString('base64url'), parcel: seal(key, invite) })
export async function leave(url, agreed, invite) {
  const body = wrap(agreed, invite)
  if (!(await fetch(url + '/leave', { method: 'POST', body })).ok) throw Error('courier')
}
export const pickUp = (url, code) => fetch(url + '/pickup', { method: 'POST', body: code })

// One parcel, one pickup, short expiry. The courier stores a digest of the code, never the code.
export async function openCourier({ dir, address, port, key, cert, lifetime = 60000 }) {
  const file = join(dir, 'parcel')
  const events = []
  let held, timer
  const drop = () => { clearTimeout(timer); held = undefined; if (existsSync(file)) unlinkSync(file) }
  const server = createServer({ key, cert }, async (req, res) => {
    const end = (status, body) => { res.statusCode = status; res.end(body) }
    let body = ''
    for await (const chunk of req) if ((body += chunk).length > 2000) return req.destroy()
    const note = (event, status) => { events.push({ event, status, peer: req.socket.remoteAddress }) }
    if (req.method === 'POST' && req.url === '/leave') {
      if (held) return end(409)
      const { label, parcel } = JSON.parse(body)
      held = Buffer.from(label, 'base64url')
      writeFileSync(file, parcel, { mode: 0o600 })
      timer = setTimeout(drop, lifetime)
      note('left', 200)
      return end(200)
    }
    if (req.method === 'POST' && req.url === '/pickup') {
      if (!held) { if (events.length) note('pickup', 404); return end(404) }
      if (!timingSafeEqual(held, digest(body))) { note('pickup', 403); return end(403) }
      const parcel = readFileSync(file, 'utf8')
      drop()
      note('pickup', 200)
      return end(200, parcel)
    }
    end(404)
  })
  server.listen(port, address)
  await once(server, 'listening')
  return { server, events }
}
