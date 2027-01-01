import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { productionOrigin as origin, productionWorkerName } from './production-target.mjs'
import { Miniflare } from 'miniflare'
import { device, invitation, replay, seal } from './client.ts'

const [, , root, ...extra] = process.argv
if (!root || extra.length) throw Error('Usage: node production-rehearsal.mjs PACKAGE-DIR')
const persistence = await mkdtemp(join(tmpdir(), 'pony-production-rehearsal-'))
const sha = input => createHash('sha256').update(input).digest('hex')
const originHeaders = { Origin: origin }
const relayHeaders = {
  ...originHeaders, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.7'
}
const key = size => randomBytes(size).toString('base64url')

function localWorker(name, date, code, options) {
  return new Miniflare({
    host: '127.0.0.1', resourcePersistencePath: persistence,
    telemetry: { enabled: false },
    workers: [{ config: {
      name, compatibilityDate: date, compatibilityFlags: ['nodejs_compat'],
      manifest: { mainModule: 'entry.mjs', modules: { 'entry.mjs': { type: 'esm', contents: code } } },
      ...options
    }, dev: { stripCfConnectingIp: false } }]
  })
}

async function runtime(path) {
  const config = JSON.parse(await readFile(resolve(path, 'wrangler.json')))
  assert.equal(config.name, productionWorkerName)
  assert.equal(config.workers_dev, false)
  assert.equal(config.preview_urls, false)
  assert.deepEqual(config.observability, { enabled: false })
  assert.deepEqual(config.routes, [{ pattern: new URL(origin).hostname, custom_domain: true }])
  assert.deepEqual(config.migrations, [{ tag: 'rooms-v1', new_sqlite_classes: ['Room'] }])
  assert.deepEqual(config.durable_objects.bindings, [{ name: 'ROOM', class_name: 'Room' }])
  return localWorker(config.name, config.compatibility_date, await readFile(resolve(path, config.main), 'utf8'), {
    env: { ROOM: { type: 'durable-object', worker: config.name, exportName: 'Room' }, ASSETS: { type: 'assets' } },
    exports: { Room: { type: 'durable-object', storage: 'sqlite' } },
    assets: { directory: resolve(path, 'assets'), hasUserWorker: true, runWorkerFirst: true, htmlHandling: 'none', notFoundHandling: 'none' }
  })
}

async function checkHosting() {
  let mf = await runtime(root)
  const fetch = (path, init) => mf.dispatchFetch(origin + path, init)
  const request = (packet, headers = relayHeaders) => fetch('/relay', {
    method: 'POST', headers, body: JSON.stringify(packet)
  })
  async function relay(packet) {
    const response = await request(packet)
    assert.equal(response.status, 200, packet.op)
    const result = await response.json()
    assert.equal(result.error, undefined, packet.op)
    return result
  }
  try {
    const page = await fetch('/')
    assert.equal(page.status, 200)
    assert.equal(page.headers.get('X-Robots-Tag'), 'noindex')
    assert.equal(page.headers.get('Cache-Control'), 'no-store')
    assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer')
    assert.equal(page.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.match(page.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/)
    const pins = JSON.parse(await readFile(resolve(root, 'client-pins.json')))
    for (const [path, digest] of Object.entries(pins)) {
      const asset = await fetch(path)
      assert.equal(asset.status, 200, path)
      assert.equal(sha(Buffer.from(await asset.arrayBuffer())), digest, path)
    }
    for (const path of ['/?x=1', '/agent.mjs?anything'])
      assert.equal((await fetch(path)).status, 400, path)
    for (const wrongOrigin of ['https://other.example.workers.dev', 'http://rooms.prancingpony.chat',
      origin + ':8443', 'https://prancingpony.chat']) {
      assert.equal((await mf.dispatchFetch(wrongOrigin + '/')).status, 400)
    }
    for (const path of ['/room.html', '/rooms', '/rooms.js', '/account', '/claim', '/billing', '/checkout',
      '/fixture', '/mailbox/' + 'a'.repeat(64)]) {
      for (const method of ['GET', 'POST']) {
        assert.equal((await fetch(path, { method, headers: relayHeaders })).status, 404, method + ' ' + path)
      }
    }
    for (const path of ['/', '/create', '/agents.md', '/chat.js', '/agent.mjs']) {
      const asset = await fetch(path)
      assert.doesNotMatch(await asset.text(), /data-claims|Private test, made-up|Private room rehearsal|simulated checkout|\/account\/|\/claim['"]/i, path)
    }
    for (const path of ['/agent.mjs', '/agent.mjs.sha256'])
      assert.equal((await fetch(path)).headers.get('Content-Disposition'), 'attachment')

    const invite = invitation()
    const alice = device(invite, 'Alice')
    alice.ticket.agent = true
    const bob = device(invite, 'Bob')
    const create = { op: 'create', admission: invite.admission, bearer: key(32) }
    for (const [index, headers] of [
      { ...relayHeaders, Origin: 'https://other.example.workers.dev' },
      { ...relayHeaders, 'Content-Type': 'text/plain' },
      { ...relayHeaders, Origin: '' },
      { ...relayHeaders, 'CF-Worker': 'example.com' },
      { ...relayHeaders, 'CF-Connecting-IP': '192.0.2.7, 192.0.2.8' },
      { ...relayHeaders, 'CF-Connecting-IP': 'invalid', 'X-Relay-Source': '192.0.2.7' }
    ].entries()) {
      const refused = await request(create, headers)
      assert.equal(refused.status, 400, 'relay guard ' + index)
    }
    assert.equal((await fetch('/relay', { method: 'POST', headers: relayHeaders, body: 'x'.repeat(20001) })).status, 400)
    await relay(create)
    await relay({ op: 'join', ticket: alice.ticket })
    assert.equal((await relay({ op: 'preview', admission: invite.admission })).status.remaining, 3)
    await relay({ op: 'join', ticket: bob.ticket })
    const watch = relay({ op: 'watch', auth: alice.auth, count: 0, seats: 2, listening: [], ms: 2_000 })
    // Observe the held agent before waking it with a different request.
    let listening = false
    for (let attempt = 0; attempt < 20 && !listening; attempt++) {
      const result = await relay({ op: 'preview', admission: invite.admission })
      listening = result.listening.length === 1
      if (!listening) await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(listening, true)
    const envelope = await seal(bob, 'synthetic rehearsal question')
    await relay({ op: 'post', auth: bob.auth, envelope })
    assert.equal((await watch).status.count, 1)
    assert.equal((await relay({ op: 'read', ticket: alice.ticket, after: 0 })).snapshot.count, 1)
    console.log('Worker assets, headers, exact origin, ingress header guards, preview, join, post, read and held-watch wake passed')

    await mf.dispose()
    mf = await runtime(root)
    const history = (await relay({ op: 'read', ticket: alice.ticket, after: 0 })).snapshot
    assert.equal(history.count, 1)
    assert.deepEqual(await replay(alice, history), ['synthetic rehearsal question'])
    await relay({ op: 'post', auth: alice.auth, envelope: await seal(alice, 'synthetic reply after restart') })
    assert.equal((await relay({ op: 'read', ticket: bob.ticket, after: 0 })).snapshot.count, 2)
    console.log('Stable SQLite namespace reopens history, then accepts a reply after restart')
  } finally {
    await mf.dispose()
  }
}

try {
  await checkHosting()
} finally {
  await rm(persistence, { recursive: true, force: true })
}
