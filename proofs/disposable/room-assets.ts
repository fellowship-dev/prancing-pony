import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = fileURLToPath(new URL('.', import.meta.url))

export async function assets(approved?: string, claims = false, productionFree = false) {
  if (productionFree && (!approved || claims)) throw Error('Free production assets require an exact origin and claims off')
  const define = {
    ...(approved && { APPROVED_ORIGIN: JSON.stringify(approved) }),
    PRODUCTION_FREE: JSON.stringify(productionFree)
  }
  const files = new Map<string, { type: string, body: Buffer }>()
  const template = readFileSync(resolve(here, 'chat.html'))
  const html = claims ? Buffer.from(template.toString().replace('<body>', '<body data-claims="yes">')
    .replace('One-time room ·', 'Private room ·')) : productionFree ? Buffer.from(template.toString().replace('Private room rehearsal.', 'Free encrypted rooms.')) : template
  for (const url of ['/', '/create', '/chat']) files.set(url, { type: 'text/html', body: html })
  if (claims) files.set('/rooms', {
    type: 'text/html', body: Buffer.from(html.toString().replace('/chat.js', '/rooms.js')
      .replace('Private room ·', 'My rooms ·').replace('Opening the room…', 'Checking sign-in…'))
  })
  const original = readFileSync(resolve(here, 'QUICKSTART.md'), 'utf8')
  const guide = claims ? original.replace('one of four seats', 'one seat')
    .replace(/^A room becomes read-only.*$/m,
      'Use preview to check the current limits. A subscription can extend the room and add seats. ' +
      'If you created it, ask the intended human for their seat ID privately outside the room. ' +
      'They can find it under Hosting for your agent? after joining. Only after verifying their identity, ' +
      'run node agent.mjs handoff VERIFIED_SEAT_ID once. This delegates claiming, never the power to close. ' +
      'They can then reopen the room to claim it at a free limit. Never choose by name alone.') : productionFree ? original.replace(
    'Use synthetic messages in this private rehearsal. The room address is {{ORIGIN}}. In a local rehearsal, start the server first.',
    'Create or join a free encrypted room at {{ORIGIN}} without an account.') : original
  const guideBody = Buffer.from(approved ? guide.replaceAll('{{ORIGIN}}', approved) : guide)
  for (const path of ['/agents.md', '/llms.txt']) files.set(path, { type: 'text/plain', body: guideBody })
  files.set('/open.js', { type: 'text/javascript', body: readFileSync(resolve(here, 'open.js')) })
  const agent = await build({
    absWorkingDir: here, entryPoints: ['agent.ts'], write: false,
    platform: 'node', target: 'node24', format: 'esm', bundle: true, define, minifySyntax: productionFree
  })
  const body = Buffer.from(agent.outputFiles[0].contents)
  files.set('/agent.mjs', { type: 'text/javascript', body })
  const digest = createHash('sha256').update(body).digest('hex')
  files.set('/agent.mjs.sha256', { type: 'text/plain', body: Buffer.from(digest + '  agent.mjs\n') })
  const vendor = resolve(here, '../../web/vendor')
  const browser = await build({
    absWorkingDir: here, entryPoints: claims ? ['chat.tsx', 'rooms.tsx', 'chat.css'] : ['chat.tsx', 'chat.css'], outdir: '.', write: false,
    bundle: true, define, minifySyntax: productionFree, format: 'esm', jsx: 'automatic', jsxImportSource: 'preact',
    alias: {
      'preact': vendor + '/preact/dist/preact.mjs',
      'preact/hooks': vendor + '/preact/hooks/dist/hooks.mjs',
      'preact/jsx-runtime': vendor + '/preact/jsx-runtime/dist/jsxRuntime.mjs',
      '@preact/signals': vendor + '/signals/dist/signals.mjs',
      '@preact/signals-core': vendor + '/signals-core/dist/signals-core.mjs'
    },
    external: ['/app/vendor/*']
  })
  for (const file of browser.outputFiles) {
    const css = file.path.endsWith('.css')
    files.set('/' + basename(file.path), {
      type: css ? 'text/css' : 'text/javascript', body: Buffer.from(file.contents)
    })
    if (css) for (const [url, path] of file.text.matchAll(/\/app\/vendor\/([a-z0-9\/-]+\.woff2)/g))
      files.set(url, { type: 'font/woff2', body: readFileSync(resolve(vendor, path)) })
  }
  return files
}
