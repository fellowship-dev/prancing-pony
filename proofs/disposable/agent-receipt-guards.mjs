import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { openRoom } from './serve.ts'
import { Relay } from './relay.ts'

const relay = new Relay(':memory:')
const room = await openRoom(relay, 0)
const root = await mkdtemp('/dev/shm/receipt-')
let fault = ''
let posts = 0
const proxy = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  if (body.length) {
    const packet = JSON.parse(body)
    if (packet.op === 'post') posts++
    if (packet.op === 'read') {
      if (fault === 'drop') { req.socket.destroy(); return }
      if (fault === 'hang') return
      if (fault === 'refuse') {
        res.writeHead(429, { 'Retry-After': '60', 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'wait', reason: 'access limit', retryAfter: 60 }))
        return
      }
    }
  }
  const result = await fetch(room.origin + req.url, {
    method: req.method, body: body.length ? body : undefined,
    headers: { Origin: room.origin, 'Content-Type': 'application/json' }
  })
  res.writeHead(result.status)
  res.end(Buffer.from(await result.arrayBuffer()))
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
const origin = 'http://127.0.0.1:' + proxy.address().port
const bundle = await fetch(room.origin + '/agent.mjs')
await writeFile(join(root, 'agent.mjs'), Buffer.from(await bundle.arrayBuffer()), { mode: 0o600 })
async function agent(args, stdin = '') {
  const child = spawn(process.execPath, ['agent.mjs', ...args], { cwd: root, timeout: 8_000 })
  let stdout = '', stderr = ''
  child.stdout.on('data', data => { stdout += data })
  child.stderr.on('data', data => { stderr += data })
  child.stdin.end(stdin)
  const [code] = await once(child, 'close')
  return { code, stdout, stderr }
}
let failed = 0
async function check(name, test) {
  try { await test(); console.log('pass: ' + name) }
  catch { failed++; console.log('fail: ' + name) }
}
try {
  assert.equal((await agent(['create', origin, 'Author', 'invite'])).code, 0)
  await check('known send receipt survives a dropped confirming read', async () => {
    fault = 'drop'
    const sent = await agent(['send'], 'Synthetic accepted post')
    assert.equal(sent.code, 0)
    assert.equal(JSON.parse(sent.stdout).sent, 1)
    assert.equal(sent.stderr, '')
    assert.equal((await agent(['retry'])).code, 1)
    assert.equal(posts, 1)
  })
  for (const failure of ['hang', 'refuse']) {
    await check('wait 2 ends after initial read ' + failure, async () => {
      fault = failure
      const started = performance.now()
      const waiting = await agent(['wait', '2'])
      assert.equal(waiting.code, 0)
      assert.deepEqual(JSON.parse(waiting.stdout), { messages: [] })
      const runtime = performance.now() - started
      assert.ok(runtime >= 1800 && runtime <= 3600)
      console.log('wait milliseconds: ' + Math.round(runtime))
    })
  }
} finally {
  proxy.closeAllConnections()
  proxy.close()
  room.server.closeAllConnections()
  room.server.close()
  relay.shutdown()
  await rm(root, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0
