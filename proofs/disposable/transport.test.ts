import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Endpoint } from './endpoint.ts'
import { Relay, isDurable, relayRows } from './relay-test-store.ts'
import { dispatch } from './wire.ts'
import { seal } from './client.ts'
import type { TestContext } from 'node:test'
import type { Packet, Response } from './wire.ts'

const fixture = (role: string) => JSON.parse(readFileSync('fixture-' + role + '.json', 'utf8'))
function expected() {
  const a = fixture('A'), b = fixture('B')
  let key = 'INV-204'
  for (let pair = 0; pair < 6; pair++) {
    assert.ok(!b[key])
    const first = a[key]
    assert.ok(first && !a[first])
    key = b[first]
    assert.equal(key.length, 36)
  }
  return key
}

function setup(t: TestContext, mode = 'script') {
  let now = 1
  const relay = new Relay(':memory:', () => now)
  t.after(() => relay.shutdown())
  const a = new Endpoint('A', 'script')
  const b = new Endpoint('B', mode)
  b.bootstrap(a.invite())
  const rpc = (client: Endpoint) => dispatch(relay, client.next(), 'test')
  const move = async (client: Endpoint) => {
    now += 500
    await client.accept(rpc(client))
  }
  return { a, b, relay, move, rpc }
}

test('no second record stops the chain after one post', async t => {
  const { a, b, move } = setup(t, 'missing')
  for (const client of [a, a, a, a, b, b, a]) await move(client)
  assert.equal(b.status().next, 'missing')
  assert.throws(() => b.next())
  assert.equal(a.status().read, 1)
  assert.equal(a.status().next, 'read')
})

test('local manual correction before posting, independently score both endpoints', async t => {
  const { a, b, move } = setup(t, 'manual')
  for (const client of [a, a, b]) await move(client)
  for (let hop = 1; hop <= 13; hop++) {
    const client = hop % 2 ? a : b
    await move(client)
    if (client === b) {
      const state = await b.operate('task') as { task: { input: string } }
      const answer = String(await b.operate('lookup', state.task.input))
      if (hop === 2) {
        await assert.rejects(b.operate('lookup', 'INV-240'))
        const wrong = String(Object.values(fixture('B')).find(id => id !== answer))
        assert.match(String(await b.operate('reply', wrong)), /incorrect/)
        assert.throws(() => b.next())
      }
      await b.operate('reply', answer)
    }
    await move(client)
  }
  for (const client of [a, b]) {
    await move(client)
    assert.equal(client.status().next, 'complete')
    assert.equal((await client.operate('task') as { result: string }).result, expected())
  }
  assert.equal(b.status().manualPosts, 6)
  assert.equal(b.status().corrections, 1)
})

test('no stale ack, reordered snapshot, missing tail or rollback of own ack', async t => {
  const { a, b, move, rpc } = setup(t)
  for (const client of [a, a, a]) await move(client)
  const lost = rpc(a)
  a.reconnect()
  await move(a)
  const retry = rpc(a)
  await assert.rejects(a.accept(lost))
  await a.accept(retry)
  const read = rpc(a)
  const truncated = { ...read.snapshot!, count: 0, entries: [] }
  await assert.rejects(a.accept({ ...read, snapshot: truncated }))
  await a.accept(read)
  for (const client of [b, b, b]) await move(client)
  const two = rpc(a)
  const partial = structuredClone(two)
  partial.snapshot!.entries.pop()
  await assert.rejects(a.accept(partial))
  const reversed = structuredClone(two)
  reversed.snapshot!.entries.reverse()
  await assert.rejects(a.accept(reversed))
  assert.equal(a.status().next, 'read')
  await a.accept(two)
  assert.equal(a.status().next, 'post')
})

test('a corrupt accepted post blocks automation, no partial result', async t => {
  const { a, b, relay, move } = setup(t)
  for (const client of [a, a, a, b]) await move(client)
  const req = a.next()
  if (req.op !== 'post') throw Error('expected post')
  relay.post(req.auth, { ...req.envelope, body: Buffer.alloc(64).toString('base64url') })
  await assert.rejects(move(b))
  assert.equal(b.status().read, 0)
  assert.equal(b.status().next, 'read')
  await assert.rejects(b.operate('reply', 'invalid'))
})

test('a valid envelope cannot skip a step or claim early completion', async t => {
  const { a, b, relay, move, rpc } = setup(t)
  const key = a.invite().split('.').at(-1)!
  for (const client of [a, a, a, b]) await move(client)
  const req = a.next()
  if (req.op !== 'post') throw Error('expected post')
  const { auth } = req
  const dev = { key, auth, ticket: { auth, admission: { room: auth.room, token: '' }, name: 'A' } }
  for (const text of ['confirm ' + expected(), '2 INV-204 ' + expected()]) {
    const response = rpc(b)
    const entry = { seat: auth.seat, seq: 1, ...await seal(dev, text) }
    await assert.rejects(b.accept({ ...response, snapshot: { room: auth.room, count: 1, entries: [entry] } }))
    assert.equal(b.status().next, 'read')
  }
})

async function start(t: TestContext, role: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'trial-'))
  const files = ['driver.ts', 'protocol.ts', 'wire.ts', 'endpoint.ts', 'client.ts', 'lookup.ts']
  if (role === 'relay') files.push('relay.ts')
  else files.push('operator.ts')
  if (role === 'A' || role === 'B') files.push('fixture-' + role + '.json')
  for (const name of files) copyFileSync(name, join(cwd, name))
  const remoteRelay = isDurable && role === 'relay'
  const args = remoteRelay ? ['--import', new URL('./relay-driver-hook.mjs', import.meta.url).pathname] : []
  const child = spawn(process.execPath, [...args, 'driver.ts', role], {
    cwd, env: { PORT: '0', HOST: '127.0.0.1', ...(remoteRelay ? { RELAY_TEST_WORKER: process.env.RELAY_TEST_WORKER } : {}) },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let logs = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', chunk => { logs += chunk })
  async function stop() {
    if (child.exitCode !== null || child.signalCode) return
    const done = once(child, 'close')
    child.kill()
    await done
  }
  t.after(stop)
  const [first] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(10000) })
  const url = 'http://127.0.0.1:' + JSON.parse(first).port
  async function call(path: string, data?: unknown, status = 200) {
    const result = await fetch(url + '/' + path, data === undefined ? {} :
      { method: 'POST', body: JSON.stringify(data) })
    assert.equal(result.status, status)
    assert.equal(result.headers.get('cache-control'), 'no-store')
    return result.json()
  }
  return { call, stop, cwd, logs: () => logs }
}

test('separate processes, lost response, reconnect, offline replay and relay scan',
  { timeout: 30000 }, async t => {
    const [a, b, relay, reader] = await Promise.all(['A', 'B', 'relay', 'reader'].map(r => start(t, r)))
    const link = await a.call('invite', {})
    const [token, key] = link.split('#')[1].split('.')
    const secrets = [token]
    const inputs: Packet[] = []
    const outputs: Response[] = []
    const summaries: unknown[] = []
    const send = async (client: typeof a) => {
      const req: Packet = await client.call('next')
      inputs.push(req)
      if (req.op === 'join') secrets.push(req.ticket.auth.bearer)
      const res = await relay.call('rpc', req)
      outputs.push(res)
      return res
    }
    const move = async (client: typeof a) => {
      for (let trial = 0; trial < 4; trial++) {
        const response = await send(client)
        const state = await client.call('accept', response)
        summaries.push(state)
        if (!state.retryMs) return state
        await new Promise(resolve => setTimeout(resolve, state.retryMs + 5))
      }
      throw Error('too many attempts')
    }
    const started = performance.now()
    await move(a)
    await move(a)
    for (let step = 1; step <= 13; step++) {
      const client = step % 2 ? a : b
      if (step === 2) {
        await b.call('bootstrap', 'not a link', 400)
        await b.call('bootstrap', link)
        await move(b)
      }
      assert.equal((await move(client)).read, step - 1)
      if (step === 6) {
        const lost = await send(client)
        assert.equal(lost.seq, 6)
        await client.call('reconnect', {})
        await move(client)
      }
      await move(client)
    }
    for (const client of [a, b]) {
      const state = await move(client)
      assert.equal(state.read, 13)
      assert.equal(state.next, 'complete')
    }
    assert.ok(performance.now() - started < 300000)
    const copy = await a.call('invite', {})
    await a.call('invite', {}, 400)
    await Promise.all([a.stop(), b.stop()])
    await reader.call('bootstrap', copy)
    await move(reader)
    assert.equal((await move(reader)).read, 13)
    const local = spawn(process.execPath, ['operator.ts', 'task'], { cwd: reader.cwd })
    let text = ''
    local.stdout.on('data', bytes => { text += bytes })
    assert.equal((await once(local, 'close'))[0], 0)
    const { history, result } = JSON.parse(text)
    assert.equal(result, expected())
    assert.equal(history.length, 13)
    outputs.push(await relay.call('rpc', { op: 'close', id: '0'.repeat(32) }))
    assert.equal(outputs.at(-1)?.error, 'refused')
    summaries.push(await relay.call('invite', {}, 400))
    await Promise.all([reader.stop(), relay.stop()])
    const forbidden = [link, key, ...history, result, 'INV-204']
    function scan(bytes: Buffer, extra: string[] = []) {
      for (const needle of [...forbidden, ...extra])
        if (bytes.includes(needle)) throw Error('leaked canary')
      for (const secret of [key, ...extra])
        if (bytes.includes(Buffer.from(secret, 'base64url'))) throw Error('leaked bytes')
    }
    scan(Buffer.from(JSON.stringify(inputs)))
    scan(Buffer.from(JSON.stringify([outputs, summaries])), secrets)
    for (const server of [a, b, relay, reader]) scan(Buffer.from(server.logs()), secrets)
    if (isDurable) scan(Buffer.from(JSON.stringify(relayRows(join(relay.cwd, 'trial.sqlite')))), secrets)
    else for (const file of readdirSync(relay.cwd).filter(name => name.startsWith('trial.sqlite')))
      scan(readFileSync(join(relay.cwd, file)), secrets)
  })
