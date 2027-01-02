import { test } from 'node:test'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { device, invitation, seal, replay } from './client.ts'
import { Relay } from './relay-test-store.ts'
import { dispatch } from './wire.ts'
import type { Packet } from './wire.ts'
import { reserve, verifyPrefix } from './conversation.ts'
import { validName } from './protocol.ts'
import { openRoom } from './serve.ts'

function check(condition: unknown) {
  if (!condition) throw Error('invariant failed')
}

test('each seat refuses leave, removal and replacement at two and four members', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'ponyseats-')), 'private.db')
  const invite = invitation()
  const all = ['Ada', 'Ash', 'Elm', 'Fern', 'Sky'].map(name => device(invite, name))
  let relay = new Relay(path)
  relay.create(invite.admission, 'local')
  let refusals = 0
  for (const count of [2, 4]) {
    const seats = all.slice(0, count)
    for (const reader of seats) relay.join(reader.ticket)
    relay.post(seats[0].auth, await seal(seats[0], 'unchanged membership'))
    const roster = JSON.stringify(relay.preview(invite.admission))
    const history = JSON.stringify(relay.history(seats[0].auth))
    for (const [i, reader] of seats.entries()) {
      const target = seats[(i + 1) % count]
      for (const op of ['leave', 'remove', 'replace']) {
        const result = dispatch(relay, {
          id: 'a'.repeat(32), op, auth: reader.auth, target: target.auth.seat, ticket: all[4].ticket
        } as unknown as Packet, 'local')
        check(result.error === 'refused')
        check(JSON.stringify(relay.preview(invite.admission)) === roster)
        for (const member of seats) check(JSON.stringify(relay.history(member.auth)) === history)
        refusals++
      }
    }
    relay.shutdown()
    relay = new Relay(path)
    for (const reader of seats) check(JSON.stringify(relay.join(reader.ticket)) === roster)
    const next = JSON.parse(history).count + 1
    check(relay.post(seats[0].auth, await seal(seats[0], 'next post')) === next)
    check((await replay(seats[0], relay.history(seats[0].auth))).length === next)
    for (const outsider of [device(invite, 'ada'), ...(count === 4 ? [all[4]] : [])]) {
      let rejected = false
      try { relay.join(outsider.ticket) } catch { rejected = true }
      check(rejected)
    }
  }
  check(refusals === 18)
  relay.shutdown()
})

test('a cold reader rejects a shortened or substituted accepted prefix', () => {
  verifyPrefix(['1', '2'], ['1', '2', '3'])
  for (const altered of [['1'], ['2', '1'], ['1', '3']]) {
    let rejected = false
    try { verifyPrefix(['1', '2'], altered) } catch { rejected = true }
    check(rejected)
  }
})

test('one workspace renderer per chat surface, no second line or composer', () => {
  const ui = readFileSync('chat.tsx', 'utf8')
  const html = readFileSync('chat.html', 'utf8')
  for (const fn of ['mountHeader', 'mountLog', 'mountComposer', 'showLines'])
    check(ui.includes(fn + '('))
  check(!/<textarea|class=["']msg|innerHTML|\/api\/|fetch\(/.test(ui + html))
  check(readFileSync('../../web/src/lines/log.tsx', 'utf8').includes('<KeptLine '))
})

test('one owner states the invite warning', () => {
  const owners = readdirSync('.').filter(name => /\.(ts|tsx|html|mjs)$/.test(name) && !/\.test\./.test(name) &&
    /names are unverified/i.test(readFileSync(name, 'utf8')))
  check(owners.join() === 'conversation.ts')
  for (const name of ['chat.tsx', 'agent.ts', 'browser.ts'])
    check(/import \{[^}]*\bwarning\b[^}]*\} from '\.\/conversation\.ts'/.test(readFileSync(name, 'utf8')))
})

test('every client cleans and checks a name with the shared rule', () => {
  for (const name of [' Ana', 'Ana ', '  Zoe\u0308  ']) check(validName(reserve(name).device.ticket.name))
  check(reserve(' ' + 'e\u0301'.repeat(40) + ' ').device.ticket.name === 'é'.repeat(40))
  for (const name of ['chat.tsx', 'room.html']) check(!/maxlength/i.test(readFileSync(name, 'utf8')))
  for (const name of ['a'.repeat(41), 'e\u0301'.repeat(41), '\tAna', 'Ana\n', '\ufeffAna', '   ']) {
    let refused = ''
    try { reserve(name) } catch (e) { refused = (e as Error).message }
    check(refused === 'invalid name')
  }
  for (const name of ['chat.tsx', 'agent.ts', 'browser.ts'])
    check(!/normalize\(|name\.trim|value\.trim\(\)\)/.test(readFileSync(name, 'utf8')))
})

test('a name takes accents and one spelling, in the page, the agent and the relay', () => {
  for (const name of ['José', 'Zoë', 'Łukasz', 'Ana 2', '7', 'é'.repeat(40)]) {
    check(validName(name))
    check(reserve(name.normalize('NFD')).device.ticket.name === name)
  }
  for (const name of ['', ' ', ' Ana', '_Ana', 'a'.repeat(41), 'é'.repeat(41), 'Ana\n', 'Ana\u0000', 'Ana\u200b',
    'Ana\u202e', 'R\u043ewan', 'Ａna', 'Ana\ufe0f', 'Zoe\u0308']) check(!validName(name))
})

test('the room server never offers the earlier standalone page', async t => {
  const relay = new Relay(join(mkdtempSync(join(tmpdir(), 'ponypages-')), 'private.db'))
  const { origin, server } = await openRoom(relay, 0)
  t.after(() => { server.close(); server.closeAllConnections(); relay.shutdown() })
  for (const path of ['/', '/create', '/chat']) {
    const page = await (await fetch(origin + path)).text()
    check(page.includes('/chat.js') && !page.includes('id="door"'))
  }
  for (const path of ['/room.html', '/room.js', '/room.css'])
    check((await fetch(origin + path)).status === 400)
})
