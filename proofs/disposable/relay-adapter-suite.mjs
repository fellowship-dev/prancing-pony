import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { device, invitation, replay, seal } from './client.ts'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'

const result = await build({
  entryPoints: ['relay-adapter-probe.ts'], bundle: true, write: false,
  format: 'esm', platform: 'node', external: ['cloudflare:workers'],
  alias: { 'node:sqlite': resolve('durable-sqlite.ts') }
})
function runtime(resourcePersistencePath) {
  return new Miniflare({
  host: '127.0.0.1', resourcePersistencePath,
  telemetry: { enabled: false },
  workers: [{ config: {
    name: 'adapter-suite', compatibilityDate: '2026-10-01', compatibilityFlags: ['nodejs_compat'],
    manifest: { mainModule: 'entry.mjs', modules: {
      'entry.mjs': { type: 'esm', contents: result.outputFiles[0].text }
    } },
    env: { PROBE: { type: 'durable-object', worker: 'adapter-suite', exportName: 'Probe' } },
    exports: { Probe: { type: 'durable-object', storage: 'sqlite' } }
  } }]
  })
}
const suites = process.argv.slice(2)
if (suites[0] === '--restart') {
  const directory = await mkdtemp(join(tmpdir(), 'pony-workerd-restart-'))
  let mf = runtime(directory)
  const name = 'b'.repeat(64)
  const clock = 1_000_000
  async function call(method, ...args) {
    const address = (await mf.ready).origin + '/' + name
    const response = await fetch(address, { method: 'POST', body: JSON.stringify({ method, args, now: clock }) })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.error, undefined)
    return result.value
  }
  try {
    const invite = invitation()
    const original = device(invite, 'Original')
    const visitor = device(invite, 'Visitor')
    await call('create', invite.admission, 'sample')
    await call('join', original.ticket)
    await call('post', original.auth, await seal(original, 'synthetic restart history'))
    await mf.dispose()
    mf = runtime(directory)
    assert.equal((await call('preview', invite.admission)).remaining, 3)
    await call('join', visitor.ticket)
    assert.deepEqual(await replay(visitor, await call('history', visitor.auth)), ['synthetic restart history'])
    console.log('Pass: new workerd runtime reopens persistent Durable Object and replays history')
  } finally {
    await mf.dispose()
    await rm(directory, { recursive: true, force: true })
  }
} else {
  const mf = runtime()
  try {
    const endpoint = (await mf.ready).origin
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', ...suites], {
      env: { ...process.env, RELAY_TEST_WORKER: endpoint }, stdio: 'inherit'
    })
    const [code] = await once(child, 'exit')
    process.exitCode = code ?? 1
  } finally { await mf.dispose() }
}
