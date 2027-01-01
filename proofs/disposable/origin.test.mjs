import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { connect } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { invitation } from './client.ts'
import * as link from './link.ts'
import { openRoom } from './serve.ts'
import { Relay } from './relay.ts'

const origin = 'https://room.internal:8793'
const dir = mkdtempSync(join(tmpdir(), 'pony-origin-'))
const address = Object.values(networkInterfaces()).flat()
  .find(a => a.family === 'IPv4' && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address
const hash = await link.fragment(invitation())
let room, key, cert

before(async () => {
  execFileSync('bash', [new URL('devices.sh', import.meta.url).pathname, 'certificate', 'room.internal',
    join(dir, 'key.pem'), join(dir, 'cert.pem')])
  key = readFileSync(join(dir, 'key.pem'))
  cert = readFileSync(join(dir, 'cert.pem'))
  room = await openRoom(new Relay(':memory:'), { origin, address, key, cert }).catch(() => undefined)
  if (room) writeFileSync(join(dir, 'agent.mjs'), (await ask('/agent.mjs')).body)
})
after(() => room?.server.close())

function ask(path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => request({
    host: address, port: 8793, path, method, ca: cert, servername: 'room.internal',
    headers: { Host: 'room.internal:8793', ...headers }
  }, async res => {
    let text = ''
    for await (const chunk of res) text += chunk
    resolve({ status: res.statusCode, body: text })
  }).on('error', reject).end(body))
}

const { admission } = invitation()
const preview = JSON.stringify({ op: 'preview', admission })
const relayed = headers => ask('/relay', {
  method: 'POST', body: preview, headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }
})

let files = 0
function save(invite) {
  const name = 'invite' + ++files
  const { status } = spawnSync(process.execPath, ['agent.mjs', 'save', name], { cwd: dir, input: invite })
  assert.equal(existsSync(join(dir, name)), status === 0)
  return status === 0
}

test('one approved private origin serves the page and a client that accepts its invite', async () => {
  assert.equal(room?.origin, origin)
  assert.equal((await ask('/create')).status, 200)
  assert.equal((await relayed()).status, 200)
  assert.ok(save(origin + '/' + hash))
  assert.ok((await ask('/chat.js')).body.includes(origin), 'the page carries the approval')
})

// A missing client would refuse everything. Each refusal test first accepts the real invite.
const control = () => assert.ok(save(origin + '/' + hash))

test('guard: the approved client refuses any other origin', () => {
  control()
  for (const other of ['https://other.internal:8793', 'https://room.internal:8794', 'https://room.internal',
    'http://room.internal:8793', 'https://room.internal.example.com:8793', 'https://user@room.internal:8793'])
    assert.equal(save(other + '/' + hash), false, other)
})

test('guard: the approved client refuses a loopback link', () => {
  control()
  assert.equal(save('http://127.0.0.1:8793/' + hash), false)
})

test('guard: the approved client refuses a link whose parts do not reconstruct', () => {
  control()
  const [room, token, secret, sum] = hash.slice(1).split('.')
  const flip = sum[0] === 'A' ? 'B' : 'A'
  for (const parts of [[room, token, secret], [room, secret, token, sum], [room, token, secret, flip + sum.slice(1)]])
    assert.equal(save(origin + '/#' + parts.join('.')), false)
  for (const whole of [origin + '/chat' + hash, origin + '/?x' + hash, origin + hash])
    assert.equal(save(whole), false)
})

test('guard: the page refuses a link whose checksum does not match', async () => {
  await link.parse(hash)
  const at = hash.lastIndexOf('.') + 1
  await assert.rejects(link.parse(hash.slice(0, at) + (hash[at] === 'A' ? 'B' : 'A') + hash.slice(at + 1)), /invalid/)
})

test('guard: a client without an approval accepts loopback only', () => {
  assert.equal(link.roomOrigin('http://127.0.0.1:8787'), 'http://127.0.0.1:8787')
  assert.throws(() => link.roomOrigin(origin))
})

test('guard: the private server refuses another Host', async () => {
  for (const Host of [address + ':8793', 'other.internal:8793', '127.0.0.1:8793', 'room.internal'])
    assert.equal((await ask('/create', { headers: { Host } })).status, 400, Host)
})

test('guard: the private server refuses another Origin', async () => {
  for (const Origin of ['https://other.internal:8793', 'http://127.0.0.1:8793', 'http://room.internal:8793', 'null', ''])
    assert.equal((await relayed({ Origin })).status, 400, Origin)
})

test('guard: only an exact https origin under a private name can be approved', async () => {
  for (const wrong of ['http://room.internal:8793', 'https://example.com', 'https://room.internal:8793/',
    'https://room.internal:443', 'https://ROOM.internal', 'https://user@room.internal', 'https://*.internal',
    'https://room.internal:8793\n', 'https://internal', 'https://10.0.0.1:8793', 'https://127.0.0.1:8793'])
    await assert.rejects(openRoom(new Relay(':memory:'), { origin: wrong, address, key, cert }), /invalid/, wrong)
})

test('guard: the service binds one private address and nothing else', async () => {
  for (const wrong of ['0.0.0.0', '::', '127.0.0.1', '203.0.113.9', '::ffff:203.0.113.9', 'room.internal', ''])
    await assert.rejects(openRoom(new Relay(':memory:'), { origin, address: wrong, key, cert }), /invalid/, wrong)
  assert.equal(room?.server.address().address, address)
  const reached = await new Promise(done => connect(8793, '127.0.0.1')
    .on('connect', function () { this.destroy(); done(true) }).on('error', () => done(false)))
  assert.equal(reached, false)
})
