import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { expectPeer, meetPeer, openCourier, unseal, wrap } from './courier.mjs'

const dir = mkdtempSync(join(tmpdir(), 'pony-courier-'))
execFileSync('bash', [new URL('devices.sh', import.meta.url).pathname, 'certificate', 'courier.internal',
  join(dir, 'key.pem'), join(dir, 'cert.pem')])
const key = readFileSync(join(dir, 'key.pem')), cert = readFileSync(join(dir, 'cert.pem'))
const invite = 'synthetic-invite-with-a-secret'

async function start(t, lifetime) {
  const store = mkdtempSync(join(dir, 'store-'))
  const { server } = await openCourier({ dir: store, address: '127.0.0.1', port: 0, key, cert, lifetime })
  t.after(() => server.close())
  const send = (path, body) => new Promise((resolve, reject) => request({
    host: '127.0.0.1', port: server.address().port, path, method: 'POST', ca: cert, servername: 'courier.internal', agent: false
  }, async res => {
    let text = ''
    for await (const chunk of res) text += chunk
    resolve({ status: res.statusCode, text })
  }).on('error', reject).end(body))
  const waiting = expectPeer('127.0.0.1', 8791, '127.0.0.1')
  const [mine, theirs] = await Promise.all([waiting, meetPeer('http://127.0.0.1:8791')])
  assert.deepEqual(mine, theirs)
  const sent = await send('/leave', wrap(mine, invite))
  assert.equal(sent.status, 200)
  return { store, send, ...theirs }
}
const stored = store => readdirSync(store).map(f => readFileSync(join(store, f), 'utf8')).join('')

test('guard: the courier holds only a sealed parcel and nothing after pickup', async t => {
  const { store, send, code, key } = await start(t)
  assert.ok(stored(store).length > 0 && !stored(store).includes(invite) && !stored(store).includes(code))
  const { status, text } = await send('/pickup', code)
  assert.equal(status, 200)
  assert.equal(unseal(key, text), invite)
  assert.equal(stored(store), '')
})

test('guard: another code gets nothing and the parcel stays for its recipient', async t => {
  const { send, code } = await start(t)
  for (const other of ['', 'x', code.slice(1), code + 'A'])
    assert.deepEqual(await send('/pickup', other), { status: 403, text: '' })
  assert.equal((await send('/pickup', code)).status, 200)
})

test('guard: a code works once', async t => {
  const { send, code } = await start(t)
  assert.equal((await send('/pickup', code)).status, 200)
  assert.deepEqual(await send('/pickup', code), { status: 404, text: '' })
})

test('guard: an uncollected parcel expires and leaves storage', async t => {
  const { store, send, code } = await start(t, 50)
  await delay(120)
  assert.equal((await send('/pickup', code)).status, 404)
  assert.equal(stored(store), '')
})
