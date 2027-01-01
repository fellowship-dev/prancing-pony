import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { productionOrigin, productionWorkerName } from './production-target.mjs'
import { assets } from './room-assets.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const [, , output, ...extra] = process.argv
const stage = extra.length === 1 && extra[0] === '--stage'
if (!output || (extra.length && !stage)) throw Error('Usage: node production-build.mjs NEW-OUTPUT-DIR [--stage]')
const origin = stage ? 'https://rooms-stage.prancingpony.chat' : productionOrigin
const root = resolve(output)
await mkdir(root)

const files = new Map()
const manifest = {}
for (const [path, { type, body }] of await assets(origin, false, true)) {
  // Different public entry points intentionally share the same HTML bytes.
  const filename = path === '/' || path === '/chat' || path === '/create' ? '/room.html' : path
  files.set('assets' + filename, body)
  manifest[path] = { filename, type }
}
if (stage) {
  const change = (path, before, after) => {
    const text = files.get(path).toString()
    if (text.split(before).length !== 2) throw Error('Unexpected staging asset: ' + path)
    files.set(path, Buffer.from(text.replace(before, after)))
  }
  change('assets/chat.js', '"One-time room"', '"Staging · One-time room"')
  change('assets/room.html', '<title>', '<title>Staging · ')
  for (const path of ['assets/chat.js', 'assets/agent.mjs']) {
    change(path, 'Too many rooms from this network.', 'Staging room creation limit reached.')
    change(path, 'Too many room requests from this network.', 'Staging request limit reached.')
  }
  for (const path of ['assets/agents.md', 'assets/llms.txt']) {
    change(path, '## Quickstart', '## Staging · Quickstart')
    change(path, '### Limits and expiry', `### Limits and expiry

Use test messages only. Each network can attempt 4 creations per clock hour and 20 sends per minute. All visitors share 12 creations per clock hour and 60 sends per minute. Total relay requests are limited to 180 per network and 600 overall per minute. Retries count. A network is one IPv4 address or IPv6 /64. On HTTP 429, observe Retry-After in seconds before retrying.`)
  }
  const agent = createHash('sha256').update(files.get('assets/agent.mjs')).digest('hex')
  files.set('assets/agent.mjs.sha256', Buffer.from(agent + '  agent.mjs\n'))
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const pins = Object.fromEntries(Object.entries(manifest).map(([path, { filename }]) =>
  [path, digest(files.get('assets' + filename))]))
files.set('client-pins.json', JSON.stringify(pins, null, 2) + '\n')

const worker = await build({
  absWorkingDir: here, entryPoints: [stage ? 'stage-worker.ts' : 'production-worker.ts'], bundle: true, write: false, metafile: true,
  platform: 'node', target: 'es2022', format: 'esm', external: ['cloudflare:workers'],
  drop: ['console'],
  define: {
    APPROVED_ORIGIN: JSON.stringify(origin),
    ROOM_ASSETS: JSON.stringify(manifest)
  },
  plugins: [{
    name: 'durable-sqlite',
    setup(build) {
      build.onResolve({ filter: /^node:sqlite$/ }, () => ({ path: resolve(here, 'durable-sqlite.ts') }))
    }
  }]
})
// Stop at the build boundary even if an imported account module is tree-shaken.
const freeInputs = new Set([
  '<define:ROOM_ASSETS>', 'production-worker.ts', 'hosted-address.ts', 'durable-relay.ts',
  'durable-sqlite.ts', 'relay.ts', 'protocol.ts', 'room-exchange.ts', 'wire.ts'
])
if (stage) {
  freeInputs.add('stage-worker.ts')
  freeInputs.add('stage-budget.ts')
}
for (const path of Object.keys(worker.metafile.inputs)) {
  if (!freeInputs.has(path)) throw Error('Unreviewed free Worker input: ' + path)
}
files.set('runtime/worker.mjs', worker.outputFiles[0].contents)

files.set('wrangler.json', JSON.stringify({
  name: stage ? 'prancing-pony-rooms-stage' : productionWorkerName,
  compatibility_date: '2026-10-01',
  workers_dev: false,
  preview_urls: false,
  routes: stage ? [] : [{ pattern: new URL(origin).hostname, custom_domain: true }],
  observability: { enabled: false },
  main: 'runtime/worker.mjs',
  compatibility_flags: ['nodejs_compat'],
  assets: {
    directory: './assets', binding: 'ASSETS', run_worker_first: true,
    html_handling: 'none', not_found_handling: 'none'
  },
  durable_objects: { bindings: [{ name: 'ROOM', class_name: 'Room' }] },
  migrations: [{ tag: 'rooms-v1', new_sqlite_classes: ['Room'] }]
}, null, 2) + '\n')

files.set('SHA256SUMS', [...files.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  .map(([path, bytes]) => digest(bytes) + '  ' + path + '\n').join(''))

for (const [path, bytes] of files) {
  const destination = resolve(root, path)
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(destination, bytes, { flag: 'wx' })
}
