import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Miniflare } from 'miniflare'
import { approve, report, setup } from './walk-keys.mjs'

const origin = 'https://rehearsal.example.workers.dev'
const [, , folder, output, ...requested] = process.argv
const buildRoot = resolve(folder)
const receipts = resolve(output)
mkdirSync(receipts)
const entry = fileURLToPath(new URL('./hosted-walk.mjs', import.meta.url))
const config = JSON.parse(readFileSync(join(buildRoot, 'wrangler.json')))
const mf = new Miniflare({
  telemetry: { enabled: false },
  workers: [{
    config: {
      name: config.name, compatibilityDate: config.compatibility_date,
      compatibilityFlags: config.compatibility_flags,
      manifest: { mainModule: 'entry.mjs', modules: {
        'entry.mjs': { type: 'esm', contents: readFileSync(join(buildRoot, config.main), 'utf8') }
      } },
      env: { ROOM: { type: 'durable-object', worker: config.name, exportName: 'Room' }, ASSETS: { type: 'assets' } },
      exports: config.exports,
      assets: { directory: join(buildRoot, 'assets'), hasUserWorker: true, runWorkerFirst: true,
        htmlHandling: 'none', notFoundHandling: 'none' }
    },
    dev: { stripCfConnectingIp: false }
  }]
})

async function ingress(address, socket) {
  const server = createServer(async (incoming, outgoing) => {
    try {
      const path = incoming.url
      assert.ok(path.startsWith('/') && !path.startsWith('//'))
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (!['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding'].includes(key))
          headers.set(key, String(value))
      }
      headers.set('CF-Connecting-IP', address)
      const chunks = []
      for await (const chunk of incoming) chunks.push(chunk)
      const response = await mf.dispatchFetch(origin + path, {
        headers, method: incoming.method,
        body: chunks.length ? Buffer.concat(chunks) : undefined
      })
      outgoing.statusCode = response.status
      for (const [key, value] of response.headers)
        if (!['content-length', 'content-encoding', 'transfer-encoding'].includes(key)) outgoing.setHeader(key, value)
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    } catch {
      outgoing.statusCode = 502
      outgoing.end()
    }
  })
  server.listen(socket)
  await once(server, 'listening')
  return { server, socket }
}

const tests = [
  ['person-first', 'person', 'normal', 'normal', {}],
  ['agent-first', 'agent', 'normal', 'normal', {}],
  ['swapped-key', 'person', 'normal', 'normal', { person: 'fingerprint mismatch' }],
  ['altered-bundle', 'person', 'altered-bundle', 'normal', { person: 'client pin mismatch' }],
  ['hidden-question', 'person', 'normal', 'hidden-question', { agent: 'earlier question required' }],
  ['reused-profile', 'person', 'reused-profile', 'normal', { person: 'reused client state' }],
  ['skipped-seal', 'person', 'skipped-seal', 'normal', { person: 'outgoing invite leak' }]
]

async function pair([label, order, personControl, agentControl, negative]) {
  const temp = mkdtempSync('/dev/shm/pr-')
  const services = {}
  try {
    const dirs = { person: join(temp, 'person'), agent: join(temp, 'agent') }
    const paths = { person: join(dirs.agent, 'public.json'), agent: join(dirs.person, 'public.json') }
    for (const role of ['person', 'agent']) setup(dirs[role], role, 'rehearsal-process-' + role)
    const approved = approve(report(dirs.person, paths.person), report(dirs.agent, paths.agent))
    const approval = join(temp, 'approval.json')
    writeFileSync(approval, JSON.stringify(approved))
    const homes = { person: join(temp, 'p'), agent: join(temp, 'a') }
    for (const role of ['person', 'agent']) {
      mkdirSync(homes[role], { mode: 0o700 })
      copyFileSync(label === 'swapped-key' && role === 'person' ?
        join(dirs.person, 'public.json') : paths[role], join(homes[role], 'peer.json'))
      services[role] = await ingress(role === 'person' ? '192.0.2.7' : '192.0.2.8',
        join(homes[role], 'transport.sock'))
    }
    const children = new Map()
    for (const [role, control] of [['person', personControl], ['agent', agentControl]]) {
      if (['swapped-key', 'altered-bundle'].includes(label) && role === 'agent') continue
      const other = role === 'person' ? 'agent' : 'person'
      const home = homes[role]
      const output = join(receipts, label + '-' + role + '.jsonl')
      const child = spawn('unshare', ['-Urmipnf', '--kill-child', '--mount-proc', 'bash', '-c',
        'set -e; mount -t tmpfs tmpfs "$1"; mount -t tmpfs tmpfs "$2"; shift 2; exec "$@"',
        'walk-namespace', dirs[other], homes[other], process.execPath, entry, origin, role,
        dirs[role], join(home, 'peer.json'), approval, join(buildRoot, 'client-pins.json'),
        order, output, control], {
        cwd: home, env: { HOME: home, PATH: process.env.PATH, WALK_REHEARSAL: services[role].socket },
        stdio: ['ignore', 'ignore', 'inherit'], timeout: 105_000
      })
      children.set(role, { child, output, done: once(child, 'exit') })
    }
    const roles = Object.keys(negative)
    const peerBlocked = ['hidden-question', 'skipped-seal'].includes(label)
    // These failures prevent the peer from ever progressing. Let the other
    // runner record its own bounded protocol failure before harvesting.
    const history = []
    for (const [role, { output, done }] of children) {
      const [code] = await done
      const rows = readFileSync(output, 'utf8').trim().split('\n').map(JSON.parse)
      const last = rows.at(-1)
      assert.equal(last.mode, 'rehearsal')
      if (roles.includes(role)) {
        assert.equal(code, 1)
        assert.equal(last.fault, negative[role])
        if (label === 'skipped-seal') assert.equal(last.leaked, true)
        if (['swapped-key', 'altered-bundle'].includes(label))
          assert.equal(rows.some(row => row.phase === 'create room'), false)
      } else if (peerBlocked) {
        assert.equal(code, 1)
      } else {
        assert.equal(code, 0, last.fault)
        assert.equal(last.result, 'pass')
        history.push(rows.find(row => row.historyDigest)?.historyDigest)
      }
    }
    if (!roles.length) assert.ok(history[0] && history[0] === history[1], 'endpoint histories differ')
    console.log(label + ' passed')
  } finally {
    for (const { server } of Object.values(services)) {
      server.closeAllConnections()
      server.close()
    }
    rmSync(temp, { recursive: true, force: true })
  }
}
try {
  for (const test of tests) if (!requested.length || requested.includes(test[0])) await pair(test)
} finally {
  await mf.dispose()
}
