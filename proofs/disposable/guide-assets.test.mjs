import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assets } from './room-assets.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'

test('the room describes its guide in HTML and serves it with its own exact origin', async t => {
  const relay = new Relay(':memory:')
  const { origin, server } = await openRoom(relay, 0)
  t.after(() => { server.closeAllConnections(); server.close(); relay.shutdown() })
  const page = await (await fetch(origin)).text()
  assert.match(page, /<link rel="alternate" type="text\/plain"[^>]* href="\/agents.md">/)
  assert.match(page, /<noscript>[^]*?<a href="\/agents.md">room guide<\/a>\.<\/noscript>/)
  const guide = await fetch(origin + '/agents.md')
  assert.equal(guide.status, 200)
  assert.match(guide.headers.get('Content-Type'), /^text\/plain/)
  const body = await guide.text()
  assert.equal(body, await (await fetch(origin + '/llms.txt')).text())
  assert.ok(body.includes(origin + '/agent.mjs'))
  assert.ok(!body.includes('{{ORIGIN}}'))
})

test('an approved HTTPS bundle substitutes the address without certificate instructions', async () => {
  const origin = 'https://guide-fixture.invalid.workers.dev'
  const hosted = await assets(origin)
  const guide = hosted.get('/agents.md')
  assert.equal(guide.type, 'text/plain')
  assert.deepEqual(guide, hosted.get('/llms.txt'))
  const text = guide.body.toString()
  assert.ok(text.includes(origin + '/agent.mjs'))
  assert.doesNotMatch(text, /ca\.pem|NODE_EXTRA_CA_CERTS|CURL_CA_BUNDLE|\{\{ORIGIN\}\}/)
})
