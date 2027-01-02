import { pathToFileURL } from 'node:url'
import {
  createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync,
  hkdfSync, randomBytes
} from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const roles = ['person', 'agent']

export function setup(dir, role, box) {
  if (!roles.includes(role) || !box) throw Error('role and box ID required')
  mkdirSync(dir, { mode: 0o700 })
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const publicBytes = publicKey.export({ type: 'spki', format: 'der' })
  writeFileSync(join(dir, 'private.der'), privateKey.export({ type: 'pkcs8', format: 'der' }), { mode: 0o600 })
  writeFileSync(join(dir, 'public.json'), JSON.stringify({
    role, box, nonce: randomBytes(16).toString('hex'), publicKey: publicBytes.toString('base64')
  }) + '\n')
}

export function report(dir, peerPath) {
  const own = readJson(join(dir, 'public.json'))
  const peer = readJson(peerPath)
  return { role: own.role, box: own.box, nonce: own.nonce, own: hash(Buffer.from(own.publicKey, 'base64')),
    peerRole: peer.role, peerBox: peer.box, peer: hash(Buffer.from(peer.publicKey, 'base64')) }
}

export function approve(a, b) {
  if (a.role !== 'person' || b.role !== 'agent' || a.peerRole !== b.role || b.peerRole !== a.role ||
      a.box === b.box || a.peerBox !== b.box || b.peerBox !== a.box || a.nonce === b.nonce ||
      a.own !== b.peer || b.own !== a.peer || a.own === b.own) throw Error('fingerprint mismatch')
  return { person: a, agent: b, run: hash(JSON.stringify([a, b])) }
}

export function keys(dir, peerPath, approvalPath, origin, order) {
  const approved = readJson(approvalPath)
  const own = report(dir, peerPath)
  const agreement = approve(approved.person, approved.agent)
  if (agreement.run !== approved.run ||
      JSON.stringify(agreement[own.role]) !== JSON.stringify(own)) throw Error('fingerprint mismatch')
  const privateKey = createPrivateKey({ key: readFileSync(join(dir, 'private.der')), type: 'pkcs8', format: 'der' })
  const ownKey = Buffer.from(readJson(join(dir, 'public.json')).publicKey, 'base64')
  if (!createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).equals(ownKey))
    throw Error('fingerprint mismatch')
  const publicKey = createPublicKey({
    key: Buffer.from(readJson(peerPath).publicKey, 'base64'), type: 'spki', format: 'der'
  })
  const secret = diffieHellman({ privateKey, publicKey })
  return {
    own,
    derive(label) {
      const context = JSON.stringify([origin, agreement.run, order, label])
      return Buffer.from(hkdfSync('sha256', secret, Buffer.from(agreement.run, 'hex'), context, 32))
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [, , command, ...args] = process.argv
  try {
    if (command === 'setup') setup(...args)
    else if (command === 'report') console.log(JSON.stringify(report(...args)))
    else if (command === 'approve') console.log(JSON.stringify(approve(...args.map(readJson))))
    else throw Error('unsupported setup command')
  } catch (error) {
    console.error(error.message === 'fingerprint mismatch' ? 'fingerprint mismatch' : 'key setup failed')
    process.exitCode = 1
  }
}
