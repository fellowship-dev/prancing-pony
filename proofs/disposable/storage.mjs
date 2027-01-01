import { readFileSync, readdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Log, Miniflare } from 'miniflare'
import { createRequire } from 'node:module'
import { verifyCosts, scan } from './storage-check.mjs'
import { seal } from './client.ts'
import { check, Store } from './storage-stores.mjs'
import { fixture, walk, controls, canary } from './storage-walk.mjs'

const require = createRequire(import.meta.url)
const root = mkdtempSync(tmpdir() + '/disposable-')
const kinds = ['relay', 'journal', 'file']
const profiles = [
  [13, 0, 1], [100, 1024, 1], [100, 1024, 10],
  [500, 1024, 1], [500, 1024, 10], [10, 8192, 10]
]
const reports = []

function files(dir, secrets) {
  let bytes = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = dir + '/' + entry.name
    if (entry.isDirectory()) bytes += files(name, secrets)
    else {
      const data = readFileSync(name)
      scan(data, secrets)
      bytes += data.length
    }
  }
  return bytes
}

async function measure(kind, f, width, scenario) {
  const dir = mkdtempSync(root + '/' + kind + '-')
  const logs = []
  const log = new Log()
  log.log = line => logs.push(String(line))
  const launch = () => kind === 'file' ? null : new Miniflare({
    modules: true, scriptPath: './storage-worker.mjs', compatibilityDate: '2026-07-01',
    durableObjects: { ROOM: { className: 'Meter', useSQLite: true } },
    durableObjectsPersist: dir + '/objects', log
  })
  const initial = 1_800_000_000_000
  const start = performance.now()
  const s = new Store(kind, dir, launch(), () => s.now, data => scan(data, f.secrets))
  s.now = initial
  const restart = async () => {
    const begin = performance.now()
    await s.mf?.dispose()
    s.mf = launch()
    await s.open('restart')
    s.timings.restartTotal = performance.now() - begin
  }

  let result
  try {
    result = scenario ? await controls(s, f, scenario, restart) : await walk(s, f, width, restart)
    files(dir, f.secrets)
    await s.cleanup()
  } finally {
    await s.log?.stop()
    s.relay?.shutdown()
    await s.mf?.dispose()
  }
  const disk = files(dir, f.secrets)
  if (s.log) check(disk === s.log.metrics.bytes, 'file size mismatch')
  const report = {
    kind, scenario: scenario ?? 'history', count: f.count, size: f.size, width,
    ...result, simulatedMs: s.now - initial, elapsedMs: performance.now() - start,
    timings: s.timings, dispatchMs: s.dispatchMs, cost: s.cost, dbBytes: s.bytes, file: s.log?.metrics
  }
  scan(logs.join('\n') + JSON.stringify(report), f.secrets)
  if (!scenario) verifyCosts(report)
  reports.push(report)
}

async function main() {
  const mf = require('miniflare/package.json').version
  check(process.version === 'v24.22.1' && mf === '4.20260730.0', 'version mismatch')
  const cache = new Map()
  const selection = process.argv[2] ?? 'all'
  check(['all', 'small', 'large', 'controls'].includes(selection), 'unknown profile')
  for (const [count, size, width] of profiles) {
    if (selection !== 'all' && selection !== (count === 500 ? 'large' : 'small')) continue
    if (!cache.has(count)) cache.set(count, await fixture(count, size))
    for (const kind of kinds) await measure(kind, cache.get(count), width)
  }
  for (const scenario of ['close', 'expiry', 'day', 'credit', 'partial']) {
    if (!['all', 'controls'].includes(selection)) continue
    const f = await fixture(scenario === 'day' ? 24 : 11, 1024, true)
    f.peer = await seal(f.devices[1], canary + 'peer')
    for (const kind of scenario === 'partial' ? ['file'] : kinds)
      await measure(kind, f, 1, scenario)
  }
  console.log(JSON.stringify({ node: process.version, mf, reports }, (_, value) =>
    typeof value === 'number' ? Math.round(value * 1000) / 1000 : value))
}

// Avoid printing driver inputs or host errors that include SQL parameters.
main().catch(error => {
  const frames = String(error.stack).split('\n').filter(line => /^ +at .*storage.*mjs:\d+/.test(line))
  console.error('comparison failed', frames.map(line => line.match(/storage[-\w]*\.mjs:\d+/)?.[0]))
  process.exitCode = 1
})
