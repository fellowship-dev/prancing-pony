import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const room = fileURLToPath(new URL('../../', import.meta.url))
const source = name => readFileSync(resolve(room, 'proofs/disposable', name), 'utf8')
const quickstart = source('QUICKSTART.md')
const privateTrust = source('PRIVATE-TRUST.md')
const local = 'http://127.0.0.1:8787'
const privateOrigin = 'https://room.internal:8787'
const start = name => '<!-- BEGIN GENERATED ' + name + ' -->'
const end = name => '<!-- END GENERATED ' + name + ' -->'
const [, , mode, site] = process.argv
if (!['--check', '--write', '--check-room'].includes(mode) || (mode !== '--check-room' && !site))
  throw Error('Usage: node proofs/disposable/guide-sync.mjs --check SITE_CHECKOUT (or --write SITE_CHECKOUT)')
const writing = mode === '--write'

function ensure(path, current, expected) {
  if (writing) writeFileSync(path, expected)
  else if (current !== expected) throw Error('Room guide drift: ' + path)
}

function mirror(relative, sections) {
  const path = resolve(room, relative)
  const current = readFileSync(path, 'utf8')
  let expected = current
  for (const [name, value] of sections) {
    const first = start(name)
    const last = end(name)
    if (expected.split(first).length !== 2 || expected.split(last).length !== 2)
      throw Error('Exactly one generated section required in ' + relative)
    const from = expected.indexOf(first)
    const to = expected.indexOf(last)
    if (from >= to) throw Error('Generated section out of order in ' + relative)
    expected = expected.slice(0, from) + first + '\n\n' + value.trimEnd() + '\n\n' + expected.slice(to)
  }
  ensure(path, current, expected)
}

const short = ['ROOM QUICKSTART', quickstart.replaceAll('{{ORIGIN}}', local)]
for (const path of ['README.md', 'openwiki/handbook/agents.md']) mirror(path, [short])
mirror('proofs/disposable/ONE-ROOM.md', [
  short,
  ['ROOM PRIVATE TRUST', privateTrust.replaceAll('{{ORIGIN}}', privateOrigin).replaceAll('{{HOST}}', 'room.internal')]
])
if (mode !== '--check-room') {
  const content = JSON.stringify({ quickstart, privateTrust }, null, 2) + '\n'
  const hash = createHash('sha256').update(content).digest('hex') + '\n'
  for (const [name, expected] of [['room-guide.json', content], ['room-guide.sha256', hash]]) {
    const path = resolve(site, 'frontend/content', name)
    ensure(path, writing ? undefined : readFileSync(path, 'utf8'), expected)
  }
}
console.log('Room guide sources agree')
