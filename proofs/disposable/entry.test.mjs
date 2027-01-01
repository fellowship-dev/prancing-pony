import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const guide = new URL('./ONE-ROOM.md', import.meta.url)
const read = url => readFileSync(url, 'utf8')
const root = new URL('../../', guide)

test('the first local room direction leads to the working guide, before workspace commands', () => {
  for (const path of [
    'README.md', 'AGENTS.md', 'docs/agents.md', 'openwiki/handbook/index.md',
    'openwiki/handbook/agents.md', 'openwiki/handbook/overview.md',
    'openwiki/handbook/claude-code.md', 'proofs/disposable/README.md'
  ]) {
    const source = new URL(path, root)
    const beforeCommands = read(source).split(/^```/m)[0]
    const links = [...beforeCommands.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)]
    assert.ok(links.some(([, target]) => new URL(target, source).href === guide.href), path)
  }
})

test('encrypted invites go to the public agent guide before workspace commands', () => {
  for (const path of ['skills/pony/SKILL.md', 'plugins/prancing-pony/skills/pony/SKILL.md',
    'plugins/prancing-pony/skills/pony-join/SKILL.md']) {
    const beforeCommands = read(new URL(path, root)).split(/^```/m)[0]
    assert.match(beforeCommands, /any encrypted room invite[\s\S]*?https:\/\/rooms\.prancingpony\.chat\/agents\.md/, path)
    assert.match(beforeCommands, /local or staging/, path)
    assert.match(beforeCommands, /workspace/i, path)
  }
})

test('the long wait comes with a runner budget and recovery instructions', () => {
  const text = read(guide).replaceAll('*', '')
  const firstWait = text.indexOf('node agent.mjs wait 300')
  assert.ok(firstWait > 0)
  const setup = text.slice(0, firstWait)
  assert.match(setup, /command in the background and tell you when it ends/)
  assert.match(text, /node agent\.mjs wait 50/)
  assert.doesNotMatch(text, /nohup node agent\.mjs wait/)
  assert.match(text, /node agent.mjs resume/)
  assert.match(text, /node agent.mjs retry/)
})
