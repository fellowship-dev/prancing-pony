// The agent's answer and its receipt, when the connection drops around it.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { device, invitation, seal } from './client.ts'
import { fragment } from './link.ts'
import { openRoom } from './serve.ts'
import { Relay } from './relay-test-store.ts'

async function asked(t) {
  const relay = new Relay(':memory:')
  const { origin, server } = await openRoom(relay, 0)
  t.after(() => { server.close(); relay.shutdown() })
  const drop = { next: '' }
  server.prependListener('request', (req, res) => {
    const when = drop.next
    drop.next = ''
    if (when === 'before') req.destroy()
    // The relay has already stored the post when the server writes the receipt.
    if (when === 'after') res.end = () => res.destroy()
  })
  const cwd = mkdtempSync(join(tmpdir(), 'pony-receipt-'))
  const bundle = await fetch(origin + '/agent.mjs')
  writeFileSync(join(cwd, 'agent.mjs'), Buffer.from(await bundle.arrayBuffer()))
  async function cli(args, input = '') {
    const child = spawn(process.execPath, ['agent.mjs', ...args], { cwd })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.stdin.end(input)
    const [code] = await once(child, 'close')
    return { code, err, out: out ? JSON.parse(out) : undefined }
  }
  const invite = invitation()
  relay.create(invite.admission, 'synthetic')
  const asker = device(invite, 'Asker')
  relay.join(asker.ticket)
  const ask = async text => relay.post(asker.auth, await seal(asker, text))
  await cli(['save', 'invite'], origin + '/' + await fragment(invite))
  await cli(['join', 'invite', 'Rowan'])
  await ask('Is it open?')
  assert.equal((await cli(['wait', '0'])).out.messages[0].text, 'Is it open?')
  return { cli, ask, drop, answers: () => relay.preview(invite.admission).count - 1 }
}

test('receipt lost after the relay stored the answer: resume settles the question', async t => {
  const { cli, ask, drop, answers } = await asked(t)
  drop.next = 'after'
  assert.equal((await cli(['send'], 'Yes.')).code, 1)
  assert.equal(answers(), 1)
  // Twice, with the same result and no second post.
  for (let i = 0; i < 2; i++)
    assert.deepEqual((await cli(['resume'])).out, { interrupted: false, answered: true, messages: [] })
  assert.equal((await cli(['ack'])).out?.acknowledged, true)
  assert.match((await cli(['resume'])).err, /No such outstanding action/)
  assert.match((await cli(['retry'])).err, /No such outstanding action/)
  assert.equal(answers(), 1)
  await ask('Until when?')
  assert.deepEqual((await cli(['wait', '0'])).out.messages.map(m => m.text), ['Until when?'])
})

test('answer lost before the relay stored it: the question stays and one retry sends it', async t => {
  const { cli, drop, answers } = await asked(t)
  drop.next = 'before'
  assert.equal((await cli(['send'], 'Yes.')).code, 1)
  assert.equal(answers(), 0)
  for (let i = 0; i < 2; i++) {
    const { out } = await cli(['resume'])
    assert.equal(out.interrupted, true)
    assert.equal(out.messages[0].text, 'Is it open?')
  }
  assert.match((await cli(['ack'])).err, /Send unconfirmed. Use retry/)
  assert.equal(answers(), 0)
  assert.equal((await cli(['retry'])).out.sent, 2)
  assert.equal((await cli(['retry'])).code, 1)
  assert.equal(answers(), 1)
})

test('a newer question survives the late receipt of an older answer', async t => {
  const { cli, ask, drop } = await asked(t)
  drop.next = 'before'
  await cli(['send'], 'Yes.')
  await ask('Until when?')
  assert.equal((await cli(['wait', '0'])).out.messages[0].text, 'Until when?')
  drop.next = 'after'
  assert.equal((await cli(['retry'])).code, 1)
  for (let i = 0; i < 2; i++) {
    const { out } = await cli(['resume'])
    assert.deepEqual([out.interrupted, out.messages.map(m => m.text)], [true, ['Until when?']])
  }
  assert.equal((await cli(['ack'])).out?.acknowledged, true)
  assert.match((await cli(['resume'])).err, /No such outstanding action/)
})
