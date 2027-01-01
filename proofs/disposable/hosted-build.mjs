import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { hostedOrigin } from './link.ts'
import { assets } from './room-assets.ts'

const here = fileURLToPath(new URL('.', import.meta.url))
const [, , inputOrigin, inputDeadline, output] = process.argv
if (!output || !inputDeadline || !inputOrigin) throw Error('Usage: node hosted-build.mjs ORIGIN UTC-DEADLINE NEW-OUTPUT-DIR')
const origin = hostedOrigin(inputOrigin)
const deadline = Date.parse(inputDeadline)
if (!Number.isSafeInteger(deadline) || new Date(deadline).toISOString() !== inputDeadline)
  throw Error('Use a canonical UTC deadline such as 2030-01-01T00:00:00.000Z')
const name = new URL(origin).hostname.split('.')[0]
const root = resolve(output)
await mkdir(root)

const files = new Map()
const manifest = {}
for (const [path, { type, body }] of await assets(origin)) {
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
  absWorkingDir: here, entryPoints: ['hosted-worker.ts'], bundle: true, write: false,
  platform: 'node', target: 'es2022', format: 'esm', external: ['cloudflare:workers'],
  drop: ['console'],
  define: {
    APPROVED_ORIGIN: JSON.stringify(origin), DEADLINE: String(deadline),
    ROOM_ASSETS: JSON.stringify(manifest)
  },
  plugins: [{
    name: 'durable-sqlite',
    setup(build) {
      build.onResolve({ filter: /^node:sqlite$/ }, () => ({ path: resolve(here, 'durable-sqlite.ts') }))
    }
  }]
})
files.set('runtime/worker.mjs', worker.outputFiles[0].contents)

const base = {
  name, compatibility_date: '2026-10-01', workers_dev: true, preview_urls: false,
  observability: { enabled: false }
}
files.set('wrangler.json', JSON.stringify({
  ...base, main: 'runtime/worker.mjs', compatibility_flags: ['nodejs_compat'],
  assets: {
    directory: './assets', binding: 'ASSETS', run_worker_first: true,
    html_handling: 'none', not_found_handling: 'none'
  },
  durable_objects: { bindings: [{ name: 'ROOM', class_name: 'Room' }] },
  exports: { Room: { type: 'durable-object', storage: 'sqlite' } }
}, null, 2) + '\n')

files.set('retired/teardown.mjs', "export default { fetch() { return new Response('gone', { status: 410, headers: { 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' } }) } }\n")
files.set('teardown.json', JSON.stringify({
  ...base, main: 'retired/teardown.mjs',
  exports: { Room: { type: 'durable-object', state: 'deleted' } }
}, null, 2) + '\n')
files.set('README.md', [
  '# Temporary room deploy', '',
  'This folder needs Wrangler 4.151.1 and an existing authorized account session. Its origin and deadline are baked into the files.', '',
  'Set ORIGIN to the temporary HTTPS address and NAME to its first DNS label. Run from this folder.', '',
  '```sh',
  'shasum -a 256 -c SHA256SUMS',
  'wrangler deploy --no-bundle --config wrangler.json',
  'curl -fsS -D - -o /dev/null "$ORIGIN/"',
  '```', '',
  'An earlier Worker cannot admit new seats over upgraded storage. To roll back, follow the tombstone procedure, then start from empty storage.', '',
  'Give the walk runners client-pins.json from this verified folder as a separate setup input.', '',
  'When the walk ends, apply the tombstone. Check the output reports the Room namespace deleted.',
  'Apply the same tombstone again and check it reports no namespace exists with this class name.',
  'Delete the Worker and check the former address no longer serves a room or the tombstone.', '',
  '```sh',
  'wrangler deploy --no-bundle --config teardown.json',
  'wrangler deploy --no-bundle --config teardown.json',
  'wrangler delete --config teardown.json --name "$NAME" --force',
  'curl -sS --max-time 15 -o /dev/null -w "%{http_code}\\n" "$ORIGIN/"',
  '```', '',
  'Record the reconciliation, successful Worker removal and the external probe. A timeout alone does not prove deletion.', ''
].join('\n'))
files.set('SHA256SUMS', [...files.entries()].sort(([a], [b]) => a.localeCompare(b))
  .map(([path, bytes]) => digest(bytes) + '  ' + path + '\n').join(''))

for (const [path, bytes] of files) {
  const destination = resolve(root, path)
  await mkdir(dirname(destination), { recursive: true })
  await writeFile(destination, bytes, { flag: 'wx' })
}
