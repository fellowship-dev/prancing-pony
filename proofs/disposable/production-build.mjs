import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { productionOrigin, productionWorkerName } from './production-target.mjs'
import { assets } from './room-assets.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const [, , output, ...extra] = process.argv
if (!output || extra.length) throw Error('Usage: node production-build.mjs NEW-OUTPUT-DIR')
const origin = productionOrigin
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
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const pins = Object.fromEntries(Object.entries(manifest).map(([path, { filename }]) =>
  [path, digest(files.get('assets' + filename))]))
files.set('client-pins.json', JSON.stringify(pins, null, 2) + '\n')

const worker = await build({
  absWorkingDir: here, entryPoints: ['production-worker.ts'], bundle: true, write: false, metafile: true,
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
for (const path of Object.keys(worker.metafile.inputs)) {
  if (!freeInputs.has(path)) throw Error('Unreviewed free Worker input: ' + path)
}
files.set('runtime/worker.mjs', worker.outputFiles[0].contents)

files.set('wrangler.json', JSON.stringify({
  name: productionWorkerName,
  compatibility_date: '2026-10-01',
  workers_dev: false,
  preview_urls: false,
  routes: [{ pattern: new URL(origin).hostname, custom_domain: true }],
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
