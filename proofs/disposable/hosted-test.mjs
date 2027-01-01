import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { device, invitation, seal } from './client.ts'

const [, , origin, root, expiredRoot] = process.argv
const sha = input => createHash('sha256').update(input).digest('hex')
const originHeaders = { Origin: origin }
const relayHeaders = {
  ...originHeaders, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.7'
}
const key = size => randomBytes(size).toString('base64url')

function localWorker(name, date, code, options) {
  return new Miniflare({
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
  return localWorker(config.name, config.compatibility_date, await readFile(resolve(path, config.main), 'utf8'), {
    env: { ROOM: { type: 'durable-object', worker: config.name, exportName: 'Room' }, ASSETS: { type: 'assets' } },
    exports: config.exports,
    assets: { directory: resolve(path, 'assets'), hasUserWorker: true, runWorkerFirst: true, htmlHandling: 'none', notFoundHandling: 'none' }
  })
}

async function checkHosting() {
  const mf = await runtime(root)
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
    for (const path of ['/room.html', '/?x=1', '/agent.mjs?anything'])
      assert.equal((await fetch(path)).status, 400, path)
    assert.equal((await mf.dispatchFetch('https://other.example.workers.dev/')).status, 400)

    const invite = invitation()
    const alice = device(invite, 'Alice')
    alice.ticket.agent = true
    const bob = device(invite, 'Bob')
    const create = { op: 'create', admission: invite.admission, bearer: key(32) }
    for (const [index, headers] of [
      { ...relayHeaders, Origin: 'https://other.example.workers.dev' },
      { ...relayHeaders, 'Content-Type': 'text/plain' },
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

    const code = randomBytes(32).toString('hex')
    const path = '/mailbox/' + sha(code)
    const parcel = key(60)
    const post = body => fetch(path, { method: 'POST', headers: originHeaders, body })
    const pickup = value => fetch(path, { headers: { ...originHeaders, 'X-Pickup-Code': value } })
    assert.equal((await post('https://example.invalid/#invite')).status, 400)
    assert.equal((await post(parcel)).status, 201)
    assert.equal((await post(parcel)).status, 409)
    assert.equal((await pickup('a'.repeat(64))).status, 404)
    const picked = await pickup(code)
    assert.equal(picked.status, 200)
    assert.ok(await picked.text() === parcel)
    assert.equal((await pickup(code)).status, 404)
    assert.equal((await post(parcel)).status, 409)
    console.log('Mailbox refuses malformed parcels, replacement and wrong pickup code. Valid pickup is one-time.')
  } finally { await mf.dispose() }
}

async function checkRollback() {
  const here = new URL('.', import.meta.url).pathname
  const result = await build({
    stdin: { resolveDir: here, loader: 'ts', contents: `
      import { DurableObject } from 'cloudflare:workers'
      import { durableRelay } from './durable-relay.ts'
      export class Probe extends DurableObject {
        fetch() {
          const storage = this.ctx.storage
          const relay = durableRelay(storage)
          const sql = storage.sql
          const room = 'AAAAAAAAAAAAAAAAAAAAAA'
          const admission = { room, token: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }
          sql.exec("CREATE TRIGGER midway BEFORE INSERT ON creators BEGIN SELECT RAISE(ABORT, 'midway'); END")
          let hit = false
          try { relay.create(admission, 'rehearsal') } catch (e) {
            hit = String(e).includes('midway')
          }
          const rooms = sql.exec('SELECT COUNT(*) AS n FROM rooms').one().n
          sql.exec('DROP TRIGGER midway')
          relay.create(admission, 'rehearsal')
          return Response.json({ hit, rooms, recovered: relay.preview(admission).remaining === 4 })
        }
      }
      export default { fetch(request, env) { return env.PROBE.getByName('rollback').fetch(request) } }
    ` },
    bundle: true, write: false, format: 'esm', platform: 'node',
    external: ['cloudflare:workers'], alias: { 'node:sqlite': resolve(here, 'durable-sqlite.ts') }
  })
  const mf = localWorker('rollback', '2026-10-01', result.outputFiles[0].text, {
    env: { PROBE: { type: 'durable-object', worker: 'rollback', exportName: 'Probe' } },
    exports: { Probe: { type: 'durable-object', storage: 'sqlite' } }
  })
  try {
    const outcome = await (await (await mf.getWorker()).fetch('http://rollback.test/')).json()
    assert.deepEqual(outcome, { hit: true, rooms: 0, recovered: true })
    console.log('In workerd, the second create write threw; the first write rolled back and retry succeeded')
  } finally { await mf.dispose() }
}

await checkHosting()
await checkRollback()
const expired = await runtime(expiredRoot)
try {
  for (const path of ['/', '/agent.mjs', '/relay', '/mailbox/' + 'a'.repeat(64)]) {
    const response = await (await expired.getWorker()).fetch(origin + path)
    assert.equal(response.status, 410)
    assert.equal(response.headers.get('X-Robots-Tag'), 'noindex')
  }
  console.log('Expired Worker refuses page, client, relay and mailbox')
} finally { await expired.dispose() }
