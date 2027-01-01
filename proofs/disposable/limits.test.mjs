// Limits as a client meets them: over HTTP, from separate source addresses.
// Linux answers on all of 127.0.0.0/8, so each address below is a real one.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { mock } from 'node:test'
import { device, invitation, random, replay, seal } from './client.ts'
import { openRoom } from './serve.ts'
import { Relay, isDurable, DatabaseSync } from './relay-test-store.ts'

const office = '127.0.0.1'
const elsewhere = '127.0.0.2'
const second = 1000
const minute = 60 * second
const hour = 60 * minute
const fresh = () => join(mkdtempSync(join(tmpdir(), 'limits-')), 'synthetic.sqlite')

async function call(port, action, from = office, headers = {}) {
  const req = request({
    host: '127.0.0.1', port, localAddress: from, method: 'POST', path: '/relay', agent: false,
    headers: { Origin: 'http://127.0.0.1:' + port, 'Content-Type': 'application/json', ...headers }
  })
  req.end(JSON.stringify(action))
  const [res] = await once(req, 'response')
  let body = ''
  for await (const chunk of res) body += chunk
  return { status: res.statusCode, retryAfter: Number(res.headers['retry-after']), body: JSON.parse(body) }
}

function accepted({ status, body }) {
  assert.equal(status, 200)
  assert.equal(body.error, undefined)
  return body
}

function refused({ status, retryAfter, body }) {
  assert.equal(status, 429)
  assert.ok(Number.isSafeInteger(retryAfter) && retryAfter > 0, 'Retry-After in whole seconds')
  assert.equal(body.error, 'wait')
  assert.equal(body.retryAfter, retryAfter)
  return retryAfter
}

const creation = () => ({ op: 'create', admission: invitation().admission, bearer: random() })
const post = async (who, text = 'synthetic') => ({ op: 'post', auth: who.auth, envelope: await seal(who, text) })

async function host(t) {
  const file = fresh()
  let now = Date.parse('2026-01-01')
  const relay = new Relay(file, () => now)
  const { server } = await openRoom(relay, 0)
  const { port } = server.address()
  t.after(() => { server.close(); relay.shutdown() })
  const send = (action, from, headers) => call(port, action, from, headers)
  async function room(names, from = office) {
    const invite = invitation()
    const creator = { room: invite.admission.room, bearer: random() }
    accepted(await send({ op: 'create', admission: invite.admission, bearer: creator.bearer }, from))
    const seats = names.map(name => device(invite, name))
    for (const { ticket } of seats) accepted(await send({ op: 'join', ticket }, from))
    return { invite, creator, seats }
  }
  return { file, send, room, advance: ms => { now += ms }, clock: () => now }
}

async function launch(file, mode = '') {
  const child = spawn(process.execPath, [new URL('./limits-host.mjs', import.meta.url).pathname, file, mode],
    { stdio: ['ignore', 'pipe', 'inherit'] })
  const [line] = await once(child.stdout, 'data')
  return { child, port: Number(line) }
}

function count(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return db.prepare('SELECT count(*) AS n FROM rooms').get().n } finally { db.close() }
}

test('1. 21 creations race from one address across two workers',
  { skip: isDurable && 'two processes opening one SQLite file' }, async t => {
  const file = fresh()
  const hosts = [await launch(file), await launch(file)]
  t.after(() => { for (const { child } of hosts) child.kill() })
  const attempts = Array.from({ length: 21 }, creation)
  const results = await Promise.all(attempts.map((a, i) => call(hosts[i % 2].port, a)))
  assert.equal(count(file), 20)
  const late = results.filter(r => r.body.error)
  assert.equal(late.length, 1)
  const wait = refused(late[0])
  assert.ok(wait > 3500 && wait <= 3600, 'the wait ends when the oldest creation is an hour old')
  // A lost receipt: the same creation, sent again to the other worker.
  const admitted = results.findIndex(r => !r.body.error)
  accepted(await call(hosts[(admitted + 1) % 2].port, attempts[admitted]))
  assert.equal(count(file), 20)
  accepted(await call(hosts[0].port, creation(), elsewhere))
  assert.equal(count(file), 21)
  // The full hour survives a restart.
  const later = await launch(file)
  t.after(() => later.child.kill())
  refused(await call(later.port, creation()))
})

test('1. an interrupted creation frees its reservation',
  { skip: isDurable && 'SIGKILL and recovery of a process sharing a file' }, async t => {
  const file = fresh()
  const broken = await launch(file, 'interrupt')
  const died = once(broken.child, 'exit')
  const attempt = creation()
  await assert.rejects(call(broken.port, attempt))
  assert.deepEqual(await died, [null, 'SIGKILL'])
  assert.equal(count(file), 0)
  const { child, port } = await launch(file)
  t.after(() => child.kill())
  accepted(await call(port, attempt))
  for (let i = 1; i < 20; i++) accepted(await call(port, creation()))
  refused(await call(port, creation()))
  assert.equal(count(file), 20)
})

test('1. a header cannot choose the source address', async t => {
  const { send } = await host(t)
  const claim = i => Object.fromEntries(['X-Forwarded-For', 'X-Real-IP', 'CF-Connecting-IP', 'Forwarded']
    .map(name => [name, '203.0.113.' + i]))
  for (let i = 0; i < 20; i++) accepted(await send(creation(), office, claim(i)))
  refused(await send(creation(), office, claim(99)))
})

test('2. a flood in one room slows down and a peer still gets a reply through', async t => {
  const { send, room, advance } = await host(t)
  const { seats: [noisy, peer] } = await room(['Ada', 'Elm'])
  for (let i = 0; i < 10; i++) accepted(await send(await post(noisy)))
  const flood = await post(noisy)
  assert.equal(refused(await send(flood)), 2)
  const reply = await post(peer, 'a normal reply')
  advance(second / 2)
  refused(await send(flood))
  assert.equal(accepted(await send(reply, elsewhere)).seq, 11)
  const { snapshot } = accepted(await send({ op: 'read', ticket: peer.ticket }, elsewhere))
  assert.equal((await replay(peer, snapshot)).at(-1), 'a normal reply')
  // The wait it was told is enough.
  advance(2 * second)
  accepted(await send(flood))
})

test('3. one address posting to many rooms meets a shared cap', async t => {
  const { send, room, advance } = await host(t)
  const rooms = []
  for (let i = 0; i < 10; i++) rooms.push(await room(['Ada', 'Elm']))
  for (let i = 0; i < 20; i++) accepted(await send(await post(rooms[i % 10].seats[0])))
  refused(await send(await post(rooms[0].seats[0])))
  // Two posts per room so far, far below each room's own burst of ten.
  accepted(await send(await post(rooms[0].seats[1]), elsewhere))
  advance(second)
  for (const { seats: [ada] } of rooms.slice(0, 4)) accepted(await send(await post(ada)))
  refused(await send(await post(rooms[4].seats[0])))
})

async function exhaust(send, who) {
  for (let i = 0; i < 40; i++) if ((await send(await post(who))).status === 429) return
  assert.fail('no refusal in 40 posts')
}

async function excess(send, make) {
  let wait
  for (let i = 0; i < 10; i++) wait = refused(await send(await make()))
  return wait
}

test('4. repeated excess blocks sending for a growing, capped time that ends by itself', async t => {
  const { send, room, advance } = await host(t)
  const { seats: [ada, elm], creator } = await room(['Ada', 'Elm'])
  const quiet = await room(['Fern'])
  const waits = []
  for (let round = 0; round < 7; round++) {
    await exhaust(send, ada)
    const wait = await excess(send, () => post(ada))
    waits.push(wait)
    // Still trying does not make the block longer.
    advance((wait - 1) * second)
    for (let i = 0; i < 20; i++) assert.equal(refused(await send(await post(ada))), 1)
    assert.equal(refused(await send(await post(quiet.seats[0]))), 1)
    // Everything but sending stays open, and so does sending from elsewhere.
    accepted(await send({ op: 'read', ticket: ada.ticket }))
    accepted(await send({ op: 'preview', admission: quiet.invite.admission }))
    accepted(await send(await post(elm), elsewhere))
    advance(second)
    accepted(await send(await post(quiet.seats[0])))
  }
  assert.deepEqual(waits, [30, 60, 120, 240, 480, 900, 900])
  // An hour without a block and the next one is short again.
  advance(hour)
  await exhaust(send, ada)
  assert.equal(await excess(send, () => post(ada)), 30)
  accepted(await send(creation()))
  accepted(await send({ op: 'close', creator }))
})

test('4. a creation block leaves the rooms of that address alone', async t => {
  const { send, room, advance } = await host(t)
  const { seats: [ada], creator } = await room(['Ada'])
  for (let i = 1; i < 20; i++) accepted(await send(creation()))
  advance(hour - 10 * second)
  // Without a block the first slot would reopen in ten seconds.
  assert.equal(refused(await send(creation())), 10)
  for (let i = 1; i < 10; i++) refused(await send(creation()))
  assert.equal(refused(await send(creation())), 30)
  accepted(await send(await post(ada)))
  accepted(await send({ op: 'read', ticket: ada.ticket }))
  accepted(await send(creation(), elsewhere))
  advance(29 * second)
  assert.equal(refused(await send(creation())), 1)
  advance(second)
  accepted(await send(creation()))
  accepted(await send({ op: 'close', creator }))
})

test('4. the wait for a new room covers both the block and the full hour', async t => {
  const { send, advance } = await host(t)
  for (let i = 0; i < 20; i++) accepted(await send(creation()))
  await excess(send, creation)
  assert.equal(refused(await send(creation())), 3600)
  advance(hour)
  accepted(await send(creation()))
})

test('4. the minute for repeated refusals starts with the first refusal', async t => {
  const { send, room, advance } = await host(t)
  const { seats: [ada] } = await room(['Ada'])
  accepted(await send(await post(ada)))
  advance(55 * second)
  await exhaust(send, ada)
  for (let i = 0; i < 8; i++) refused(await send(await post(ada)))
  advance(6 * second)
  let wait = 0
  for (let i = 0; i < 40 && !wait; i++) {
    const result = await send(await post(ada))
    if (result.status === 429) wait = refused(result)
  }
  assert.equal(wait, 30)
})

test('5. refusals use no message allowance and add no room life', async t => {
  const { file, send, room, advance, clock } = await host(t)
  const { seats: [ada], invite } = await room(['Ada'])
  const other = await room(['Fern'])
  const status = async () => accepted(await send({ op: 'preview', admission: invite.admission })).status
  for (let i = 0; i < 10; i++) accepted(await send(await post(ada)))
  const before = await status()
  for (let i = 0; i < 8; i++) {
    advance(40)
    refused(await send(await post(ada)))
  }
  assert.deepEqual(await status(), before)
  advance(180)
  // Half a second in all: one post earned in the room. The address still has
  // the ten it had left, plus two earned.
  accepted(await send(await post(ada)))
  refused(await send(await post(ada)))
  for (let i = 0; i < 10; i++) accepted(await send(await post(other.seats[0])))
  const last = clock()
  assert.equal((await status()).expires, last + 2 * hour)
  advance(2 * hour - 1)
  const db = new DatabaseSync(file)
  db.prepare('UPDATE rooms SET credit=-10000000 WHERE room=?').run(invite.admission.room)
  db.close()
  refused(await send(await post(ada)))
  advance(1)
  const ended = await send({ op: 'preview', admission: invite.admission })
  assert.equal(ended.body.reason, 'closed or expired')
})

// A made-up office hour, not recorded traffic. The random numbers are fixed.
function schedule(seed) {
  let state = seed
  const chance = () => (state = state * 48271 % 2147483647) / 2147483647
  const events = []
  const at = (ms, room, who, texts, gap) => {
    for (let i = 0; i < texts; i++) events.push({ ms: ms + i * gap, room, who, retry: chance() < 0.05 })
  }
  // Both rooms open in the same second: everyone says hello, agents list what they know.
  for (const [room, people] of [[0, ['Ada', 'Elm']], [1, ['Ada', 'Fern']]]) {
    for (const who of people) at(chance() * 1000, room, who, 1, 0)
    for (const who of ['Rowan', 'Sky']) at(200 + chance() * 1000, room, who, 3, 150)
  }
  for (const [room, people] of [[0, ['Ada', 'Elm']], [1, ['Ada', 'Fern']]]) for (const who of people) {
    for (let ms = 5000 + chance() * 20000; ms < 10 * minute; ms += 8000 + chance() * 30000) {
      at(ms, room, who, chance() < 0.3 ? 3 : 1, 900)
      const agent = chance() < 0.5 ? 'Rowan' : 'Sky'
      if (chance() < 0.8) at(ms + 2500 + chance() * 6000, room, agent, 1 + Math.floor(chance() * 4), 250)
    }
  }
  return events.sort((a, b) => a.ms - b.ms)
}

test('6. two agents and three coworkers behind one address see no refusal', async t => {
  let sent = 0, falseRefusals = 0, firstLimit = 0
  for (const seed of [11, 23, 47]) {
    const { send, room, advance } = await host(t)
    const rooms = [await room(['Ada', 'Elm', 'Rowan', 'Sky']), await room(['Ada', 'Fern', 'Rowan', 'Sky'])]
    let clock = 0
    for (const { ms, room, who, retry } of schedule(seed)) {
      advance(Math.floor(ms) - clock)
      clock = Math.floor(ms)
      const action = await post(rooms[room].seats.find(s => s.ticket.name === who))
      for (let i = 0; i < (retry ? 2 : 1); i++) {
        const result = await send(action)
        sent++
        if (result.status !== 200 || result.body.error) falseRefusals++
      }
    }
    for (const { seats } of rooms) for (const reader of seats) {
      const { snapshot } = accepted(await send({ op: 'read', ticket: reader.ticket }))
      assert.equal((await replay(reader, snapshot)).length, snapshot.count)
    }
    // The guard was on all along: the same address runs out when it floods.
    let extra = 0
    while (extra < 100 && (await send(await post(rooms[extra % 2].seats[0]))).status === 200) extra++
    if (extra < 100) firstLimit++
  }
  t.diagnostic(JSON.stringify({ sent, falseRefusals, replaysWithGuardOn: firstLimit }))
  assert.equal(falseRefusals, 0)
  assert.equal(firstLimit, 3)
})

// Raw bytes too, so a deleted address does not linger in the database file.
function stored(file, address) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
    return (!isDurable && readFileSync(file).includes(address)) ||
      tables.some(({ name }) => JSON.stringify(db.prepare('SELECT * FROM ' + name).all()).includes(address))
  } finally { db.close() }
}

test('source addresses leave within an hour and a minute, with no request at all',
  { skip: isDurable && 'idle timer and raw file scan; the hosted sweep is request-driven' }, async t => {
  mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => mock.timers.reset())
  const { file, send, room, advance } = await host(t)
  const { seats: [ada] } = await room(['Ada'], elsewhere)
  let wait = 0
  while (wait < 900) {
    advance(wait * second)
    await exhaust(send, ada)
    wait = await excess(send, () => post(ada))
  }
  assert.equal(stored(file, office), true)
  advance(hour)
  mock.timers.tick(minute)
  assert.equal(stored(file, office), false)
  assert.equal(stored(file, elsewhere), false)
})

test('a failed cleanup leaves the relay running and the next pass finishes it',
  { skip: isDurable && 'external SQLite writer lock does not apply' }, async t => {
  mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => mock.timers.reset())
  const { file, send, room, advance } = await host(t)
  const { seats: [ada] } = await room(['Ada'])
  accepted(await send(await post(ada)))
  advance(hour)
  const peer = new DatabaseSync(file)
  peer.exec('BEGIN IMMEDIATE')
  const start = performance.now()
  assert.doesNotThrow(() => mock.timers.tick(minute))
  assert.ok(performance.now() - start < 1000, 'cleanup does not hold up requests')
  assert.equal(stored(file, office), true)
  peer.exec('ROLLBACK')
  peer.close()
  // Keep the expired address idle while another reader exercises the live relay.
  accepted(await send({ op: 'read', ticket: ada.ticket }, elsewhere))
  accepted(await send(await post(ada), elsewhere))
  mock.timers.tick(minute)
  assert.equal(stored(file, office), false)
})

test('a restart deletes only addresses that are already an hour old', t => {
  const file = fresh()
  let now = 0
  const start = () => new Relay(file, () => now)
  const first = start()
  first.create(invitation().admission, office)
  first.shutdown()
  now = 10 * minute
  start().shutdown()
  assert.equal(stored(file, office), true)
  now = hour
  start().shutdown()
  assert.equal(stored(file, office), false)
})

test('an ended room keeps no messages, names or credentials, and its ID opens nothing again', async t => {
  mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => mock.timers.reset())
  const { file, send, room, advance } = await host(t)
  const left = who => {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return ['posts', 'seats', 'creators'].map(table =>
        db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE room=?').get(who.auth.room).n)
    } finally { db.close() }
  }
  const { seats: [idle, peer] } = await room(['Ada', 'Elm'])
  const { seats: [open] } = await room(['Fern'])
  accepted(await send(await post(idle, 'first')))
  accepted(await send(await post(peer, 'second')))
  advance(hour)
  accepted(await send(await post(open, 'still here')))
  advance(hour - 1)
  mock.timers.tick(minute)
  assert.deepEqual(left(idle), [2, 2, 1], 'an open room loses nothing')
  advance(minute)
  mock.timers.tick(minute)
  // A hosted store cleans up when a request arrives, not on a timer.
  assert.equal(accepted(await send({ op: 'read', ticket: open.ticket })).snapshot.entries.length, 1)
  assert.deepEqual(left(idle), [0, 0, 0])
  assert.deepEqual(left(open), [1, 1, 1], 'the room beside it stays whole')
  for (const action of [{ op: 'read', ticket: idle.ticket }, { op: 'join', ticket: idle.ticket },
    { op: 'create', admission: idle.ticket.admission, bearer: random() }])
    assert.equal((await send(action)).body.reason, 'closed or expired')
  // A clock that steps back reopens nothing.
  advance(-2 * hour)
  assert.equal((await send({ op: 'join', ticket: idle.ticket }, elsewhere)).body.reason, 'closed or expired')
  const db = new DatabaseSync(file, { readOnly: true })
  const row = db.prepare('SELECT admission, authors, count FROM rooms WHERE room=?').get(idle.auth.room)
  db.close()
  assert.deepEqual({ ...row }, { admission: '', authors: 2, count: 2 })
})

test('source addresses leave even when every request fails', async t => {
  mock.timers.enable({ apis: ['setInterval'] })
  t.after(() => mock.timers.reset())
  const { file, send, room, advance } = await host(t)
  const { seats: [ada] } = await room(['Ada'])
  accepted(await send(await post(ada)))
  advance(hour)
  const stranger = device(invitation(), 'Ada')
  assert.equal((await send(await post(stranger))).body.reason, 'closed or expired')
  mock.timers.tick(minute)
  assert.equal(stored(file, office), false)
})

function watching(who, count = 0, seats = 1) {
  return { op: 'watch', auth: who.auth, count, seats, listening: [], ms: 1 }
}

test('measured office exchange with two agents and three coworkers', async t => {
  const { send, advance } = await host(t)
  const totals = { preview: 0, join: 0, read: 0, watch: 0 }
  const exchange = async action => {
    if (action.op in totals) totals[action.op]++
    return accepted(await send(action))
  }
  const rooms = []
  for (const names of [['Ada', 'Elm', 'Rowan', 'Sky'], ['Ada', 'Fern', 'Rowan', 'Sky']]) {
    const invite = invitation()
    await exchange({ op: 'create', admission: invite.admission })
    rooms.push(names.map(name => {
      const who = device(invite, name)
      who.ticket.agent = name === 'Rowan' || name === 'Sky'
      return who
    }))
  }
  for (const seats of rooms) {
    for (const who of seats) await exchange({ op: 'preview', admission: who.ticket.admission })
    for (const who of seats) await exchange({ op: 'join', ticket: who.ticket })
    for (const who of seats) await exchange({ op: 'read', ticket: who.ticket })
  }
  for (let round = 0; round < 6; round++) {
    for (const seats of rooms) {
      await exchange(await post(seats[round % seats.length]))
      for (const who of seats) {
        const changed = await exchange(watching(who, round, seats.length))
        assert.equal(changed.status.count, round + 1)
        assert.equal((await exchange({ op: 'read', ticket: who.ticket, after: round })).snapshot.entries.length, 1)
      }
    }
    advance(2500)
  }
  t.diagnostic('Requests over 15 synthetic seconds, first-burst totals 8 previews, 8 joins, 16 reads, 8 watches. Totals ' + JSON.stringify(totals))
})

for (const op of ['preview', 'join', 'read', 'watch']) {
  test(op + ' has its own address allowance and wait', async t => {
    const { send, room, advance } = await host(t)
    const { invite, seats: [ada] } = await room(['Ada'])
    const actions = {
      preview: { op: 'preview', admission: invite.admission },
      join: { op: 'join', ticket: ada.ticket },
      read: { op: 'read', ticket: ada.ticket },
      watch: watching(ada)
    }
    let limited
    for (let i = 0; i < 300 && !limited; i++) {
      const result = await send(actions[op])
      if (result.status !== 200) limited = result
      else accepted(result)
    }
    assert.ok(limited, 'the address reaches a finite allowance')
    const seconds = refused(limited)
    for (const other of Object.keys(actions))
      if (other !== op) accepted(await send(actions[other]))
    accepted(await send(await post(ada)))
    accepted(await send(actions[op], elsewhere))
    advance(seconds * second)
    accepted(await send(actions[op]))
  })
}

test('four readers get the entire 500-message history from one address', async t => {
  const { send, room, advance } = await host(t)
  const { seats } = await room(['Ada', 'Elm', 'Rowan', 'Sky'])
  for (let i = 0; i < 500; i++) {
    advance(second)
    accepted(await send(await post(seats[i % seats.length])))
  }
  const results = await Promise.all(seats.map(({ ticket }) => send({ op: 'read', ticket })))
  for (const result of results) assert.equal(accepted(result).snapshot.entries.length, 500)
})

test('watch dates the seat without admitting anyone or extending access', async t => {
  const { send, room, advance, clock } = await host(t)
  const { invite, seats: [ada] } = await room(['Ada'])
  const before = accepted(await send({ op: 'preview', admission: invite.admission })).status
  advance(minute)
  const status = accepted(await send(watching(ada))).status
  assert.equal(status.seats.length, 1)
  assert.equal(status.seats[0].connected, clock())
  assert.equal(status.expires, before.expires)
  const preview = accepted(await send({ op: 'preview', admission: invite.admission })).status
  assert.equal(Object.hasOwn(preview.seats[0], 'connected'), false)
  advance(minute)
  const next = accepted(await send({ op: 'read', ticket: ada.ticket })).status
  assert.equal(next.seats[0].connected, clock() - minute)
  assert.equal(next.expires, before.expires)
  advance(118 * minute)
  assert.equal((await send(watching(ada))).body.reason, 'closed or expired')
})

test('a quiet sender at a shared address recovers when the burst stops', async t => {
  const { room, send, advance, clock } = await host(t)
  const { seats: [noisy] } = await room(['Noisy'])
  const { seats: [quiet] } = await room(['Quiet'])
  const low = await post(quiet)
  let seconds
  for (let i = 0; i < 30 && !seconds; i++) {
    const result = await send(await post(noisy))
    if (result.status === 429 && result.retryAfter > 1) seconds = refused(result)
  }
  assert.ok(seconds)
  const start = clock()
  refused(await send(low))
  advance(seconds * second)
  accepted(await send(low))
  assert.ok(clock() - start <= 30 * second)
  t.diagnostic('Quiet sender recovered in ' + (clock() - start) / second + ' seconds')
})

test('cleanup, normal traffic and refusals share a live store',
  { skip: isDurable && 'external SQLite writer lock and shared-file hosts' }, async t => {
  const file = fresh()
  const relay = new Relay(file)
  const hosts = [await launch(file), await launch(file)]
  t.after(() => {
    for (const { child } of hosts) child.kill()
    relay.shutdown()
  })
  const invite = invitation()
  const ada = device(invite, 'Ada')
  relay.create(invite.admission, elsewhere)
  relay.join(ada.ticket)

  const lock = new DatabaseSync(file)
  t.after(() => lock.close())
  const old = '127.0.0.3'
  const port = hosts[0].port
  const preview = { op: 'preview', admission: invite.admission }
  relay.create(invitation().admission, old)
  lock.prepare('UPDATE rooms SET created=? WHERE source=?').run(Date.now() - hour - second, old)
  const messages = await Promise.all(Array.from({ length: 5 }, () => post(ada)))
  lock.exec('BEGIN IMMEDIATE')
  const competing = Promise.all([
    ...Array.from({ length: 45 }, (_, i) => call(hosts[i % 2].port, preview)),
    ...messages.flatMap(message => hosts.map(host => call(host.port, message)))
  ])
  try {
    await new Promise(resolve => setTimeout(resolve, 100))
    relay.forget()
    assert.equal(stored(file, old), true)
  } finally { lock.exec('ROLLBACK') }
  relay.forget()
  const results = await competing
  // The racing sweep may have found another writer; the next pass must recover.
  relay.forget()
  assert.equal(stored(file, old), false)
  assert.ok(results.slice(0, -10).some(result => result.status === 429))
  const receipts = results.slice(-10).map(result => accepted(result).seq)
  assert.equal(new Set(receipts).size, 5)
  for (let i = 0; i < 10; i += 2) assert.equal(receipts[i], receipts[i + 1])
  assert.equal(accepted(await call(port, { op: 'read', ticket: ada.ticket })).snapshot.count, 5)
  accepted(await call(port, preview, elsewhere))
})

test('watch upgrades an existing store without losing its seats or history', async t => {
  const file = fresh()
  const first = new Relay(file)
  const invite = invitation()
  const ada = device(invite, 'Ada')
  first.create(invite.admission, office)
  first.join(ada.ticket)
  first.post(ada.auth, await seal(ada, 'A saved line.'))
  first.shutdown()
  const legacy = new DatabaseSync(file)
  const column = legacy.prepare("SELECT name FROM pragma_table_info('seats') WHERE name='connected'").get()
  if (column) legacy.exec('ALTER TABLE seats DROP COLUMN connected')
  legacy.close()

  const next = new Relay(file)
  t.after(() => next.shutdown())
  const { server } = await openRoom(next, 0)
  t.after(() => server.close())
  const port = server.address().port
  const { status } = accepted(await call(port, watching(ada, 1)))
  assert.equal(status.seats[0].name, 'Ada')
  assert.equal(typeof status.seats[0].connected, 'number')
  const { snapshot } = accepted(await call(port, { op: 'read', ticket: ada.ticket }))
  assert.deepEqual(await replay(ada, snapshot), ['A saved line.'])
})
