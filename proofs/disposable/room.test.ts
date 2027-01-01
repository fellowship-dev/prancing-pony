import { Worker } from 'node:worker_threads'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { invitation, device, seal, replay } from './client.ts'
import { Relay, isDurable, relayRows } from './relay-test-store.ts'

const path = () => join(mkdtempSync(join(tmpdir(), 'room-')), 'relay.db')
const request = 'synthetic request 72c96488'
const reply = 'synthetic answer c92d334a'

for (const first of ['agent', 'person']) {
  test(first + ' starts, late arrivals read offline history after restart', async () => {
    const db = path()
    let relay = new Relay(db)
    const invite = invitation()
    const a = device(invite, first)
    const b = device(invite, 'colleague')
    relay.create(invite.admission, 'local')
    assert.equal(relay.preview(invite.admission).remaining, 4)
    relay.join(a.ticket)
    relay.join(b.ticket)
    relay.post(a.auth, await seal(a, request))
    relay.post(b.auth, await seal(b, reply))
    relay.shutdown()
    relay = new Relay(db)
    for (const name of ['late person', 'late agent']) {
      const late = device(invite, name)
      relay.join(late.ticket)
      assert.deepEqual(await replay(late, relay.history(late.auth)), [request, reply])
    }
    assert.throws(() => relay.join(device(invite, 'fifth').ticket), /full/)
    assert.equal(relay.join(a.ticket).remaining, 0)
    relay.shutdown()
  })
}

function setup() {
  const db = path()
  let now = 0
  const relay = new Relay(db, () => now)
  const invite = invitation()
  const a = device(invite, 'Ada')
  const creator = relay.create(invite.admission, 'local')
  relay.join(a.ticket)
  return { db, creator, relay, invite, a, advance: (ms: number) => { now += ms } }
}

test('join ACK lost before client learned outcome, seat saved locally', () => {
  const { relay, invite, db } = setup()
  const late = device(invite, 'Bob')
  relay.join(late.ticket)
  relay.shutdown()
  const restarted = new Relay(db, () => 100)
  assert.equal(restarted.join(late.ticket).remaining, 2)
  assert.equal(restarted.history(late.auth).count, 0)
  restarted.shutdown()
})

test('race on separate SQLite connections, retry winner after lost ACK',
  { skip: isDurable && 'file-sharing connections; covered by the Durable Object race' }, async () => {
  const db = path()
  const invite = invitation()
  const relay = new Relay(db)
  relay.create(invite.admission, 'local')
  for (const name of ['Ada', 'Bob', 'Cat']) relay.join(device(invite, name).ticket)
  const signal = new SharedArrayBuffer(4)
  const gate = new Int32Array(signal)
  const racers = ['Dan', 'Eve'].map(name => device(invite, name))
  let ready = 0
  const outcomes = await Promise.all(racers.map(({ ticket }) =>
    new Promise<string>((resolve, reject) => {
      const worker = new Worker(new URL('./race.ts', import.meta.url), {
        workerData: { db, ticket, signal }
      })
      let outcome = ''
      worker.on('message', message => {
        if (message !== 'ready') outcome = message
        else if (++ready === 2) {
          Atomics.store(gate, 0, 1)
          Atomics.notify(gate, 0)
        }
      })
      worker.on('error', reject)
      worker.on('exit', code => code ? reject(Error('worker failed')) : resolve(outcome))
    })
  ))
  assert.deepEqual([...outcomes].sort(), ['full', 'joined'])
  const winner = racers[outcomes.indexOf('joined')]
  relay.shutdown()
  const again = new Relay(db)
  assert.equal(again.join(winner.ticket).seats.length, 4)
  assert.throws(() => again.join(racers[outcomes.indexOf('full')].ticket), /full/)
  again.shutdown()
})

test('no seat takeover or access by admission alone', async () => {
  const { relay, invite, a } = setup()
  const other = device(invite, 'ada')
  const forged = { ...a.auth, bearer: other.auth.bearer }
  const packet = await seal(a, request)
  assert.throws(() => relay.join(other.ticket), /occupied/)
  assert.throws(() => relay.join(device(invite, 'ADA').ticket), /occupied/)
  assert.throws(() => relay.join({ ...a.ticket, auth: forged }), /denied/)
  assert.throws(() => relay.join({ ...a.ticket, name: 'Ada2' }), /occupied/)
  for (const auth of [other.auth, forged]) {
    assert.throws(() => relay.history(auth), /denied/)
    assert.throws(() => relay.post(auth, packet), /denied/)
    assert.throws(() => relay.close(auth), /denied/)
  }
  const foreign = invitation()
  relay.create(foreign.admission, 'local')
  assert.throws(() => relay.join({ ...a.ticket, admission: foreign.admission }), /wrong room/)
  assert.throws(() => relay.preview({ ...invite.admission, token: foreign.admission.token }), /denied/)
  assert.throws(() => relay.history({ ...a.auth, room: foreign.admission.room }), /denied/)
  assert.equal(relay.preview(invite.admission).remaining, 3)
  relay.shutdown()
})

test('reject changed body, wrong key, cross-room copy, gaps, duplicates and reordered rows', async () => {
  const { relay, invite, a } = setup()
  const b = device(invite, 'Bob')
  relay.join(b.ticket)
  const first = await seal(a, request)
  relay.post(a.auth, first)
  const second = await seal(b, reply)
  relay.post(b.auth, second)
  const history = relay.history(a.auth)
  const [one, two] = history.entries
  const changed = { ...one, body: (one.body.startsWith('A') ? 'B' : 'A') + one.body.slice(1) }
  assert.throws(() => relay.post(a.auth, changed), /conflict/)
  assert.throws(() => relay.post(b.auth, first), /conflict/)
  for (const entries of [[one], [two], [two, one], [one, { ...one, seq: 2 }],
    [changed, two], [{ ...one, seat: b.auth.seat }, two]]) {
    await assert.rejects(replay(a, { ...history, entries }))
  }
  const foreign = device({ ...invitation(), key: a.key }, 'Ada')
  await assert.rejects(replay(foreign, history))
  await assert.rejects(replay(foreign, { ...history, room: foreign.auth.room }))
  await assert.rejects(replay({ ...a, key: invitation().key }, history))
  const next = await seal(a, 'newer')
  const reading = replay(a, history)
  relay.post(a.auth, next)
  assert.deepEqual(await reading, [request, reply])
  assert.deepEqual(await replay(a, relay.history(a.auth)), [request, reply, 'newer'])
  relay.shutdown()
})

test('500 distinct posts, idempotent retry, new reader, no post 501', async () => {
  const { relay, invite, a, advance } = setup()
  const texts = []
  for (let i = 1; i <= 500; i++) {
    if (i > 10) advance(500)
    texts.push('item ' + i)
    const packet = await seal(a, texts.at(-1)!)
    assert.equal(relay.post(a.auth, packet), i)
    if ([399, 400, 500].includes(i)) {
      const status = relay.preview(invite.admission)
      assert.equal(status.warning, i >= 400)
      assert.equal(status.readOnly, i === 500)
      assert.equal(relay.post(a.auth, packet), i)
    }
  }
  const late = device(invite, 'late')
  relay.join(late.ticket)
  const extra = await seal(late, reply)
  assert.throws(() => relay.post(late.auth, extra), /read only/)
  assert.deepEqual(await replay(late, relay.history(late.auth)), texts)
  assert.throws(() => relay.close(late.auth), /denied/)
  assert.equal(relay.history(a.auth).count, 500)
  relay.shutdown()
})

test('room burst, exact refill, shared budget, payload byte and hourly source limits', async () => {
  const { relay, invite, a, advance } = setup()
  const b = device(invite, 'Bob')
  relay.join(b.ticket)
  await assert.rejects(seal(a, 'ü'.repeat(4097)), /size/)
  const exact = await seal(a, 'ü'.repeat(4096))
  assert.throws(() => relay.post(a.auth, { ...exact, body: exact.body + 'AAAA' }), /size/)
  relay.post(a.auth, exact)
  for (let i = 1; i < 10; i++) relay.post(a.auth, await seal(a, request))
  const packet = await seal(b, reply)
  advance(499)
  assert.throws(() => relay.post(b.auth, packet), { status: 429, retryAfter: 1 })
  advance(1)
  assert.equal(relay.post(b.auth, packet), 11)
  for (let i = 1; i < 20; i++) relay.create(invitation().admission, 'local')
  assert.throws(() => relay.create(invitation().admission, 'local'), /create limit/)
  relay.create(invitation().admission, 'other')
  advance(3_600_000)
  relay.create(invitation().admission, 'local')
  relay.shutdown()
})

for (const boundary of ['close', 'idle', 'absolute']) {
  test(boundary + ' stops joins, retries, reads and writes at deadline', async () => {
    const { relay, invite, a, creator, advance } = setup()
    const packet = await seal(a, request)
    relay.post(a.auth, packet)
    const hour = 3_600_000
    if (boundary === 'absolute') {
      for (let i = 1; i <= 23; i++) {
        advance(hour)
        relay.post(a.auth, await seal(a, reply))
      }
    }
    if (boundary === 'close') relay.close(creator)
    else {
      advance((boundary === 'idle' ? 2 : 1) * hour - 1)
      relay.history(a.auth)
      relay.join(a.ticket)
      relay.post(a.auth, packet)
      advance(1)
    }
    const fresh = await seal(a, reply)
    for (const action of [
      () => relay.preview(invite.admission), () => relay.join(a.ticket),
      () => relay.join(device(invite, 'late').ticket), () => relay.history(a.auth),
      () => relay.post(a.auth, packet), () => relay.post(a.auth, fresh)
    ]) assert.throws(action, /closed or expired/)
    relay.shutdown()
  })
}

test('scan relay traffic, failure text and stored records', async () => {
  const db = path()
  const invite = invitation()
  const a = device(invite, 'Ada')
  const packet = await seal(a, request)
  const relay = new Relay(db)
  const conflict = device(invite, 'Ada')
  const inputs = [invite.admission, a.ticket, a.auth, packet, conflict.ticket]
  const creator = relay.create(invite.admission, 'local')
  const outputs: unknown[] = [relay.join(a.ticket), relay.post(a.auth, packet),
    relay.preview(invite.admission), relay.history(a.auth)]
  try {
    relay.join(conflict.ticket)
  } catch (error) {
    outputs.push((error as Error).stack)
  }
  assert.equal(outputs.length, 5)
  relay.shutdown()
  const absent = (bytes: Buffer, secrets: string[]) => {
    for (const secret of secrets) {
      if (bytes.includes(secret) || bytes.includes(Buffer.from(secret, 'base64url')))
        throw Error('sentinel found')
    }
  }
  absent(Buffer.from(packet.body, 'base64url'), [request, invite.key])
  absent(Buffer.from(JSON.stringify(inputs)), [request, invite.key])
  const secrets = [request, creator.bearer, invite.key, invite.admission.token, a.auth.bearer, conflict.auth.bearer]
  absent(Buffer.from(JSON.stringify(outputs)), secrets)
  if (isDurable) absent(Buffer.from(JSON.stringify(relayRows(db))), secrets)
  else for (const file of readdirSync(dirname(db))) {
    absent(readFileSync(join(dirname(db), file)), secrets)
  }
})

for (const cadence of ['every refill', 'retry after restart']) {
  test('pause a monopolist for a second sender at ' + cadence, async () => {
    const { relay, db, invite, a } = setup()
    const b = device(invite, 'Bob')
    relay.join(b.ticket)
    for (let i = 0; i < 10; i++) relay.post(a.auth, await seal(a, request))
    const pending = await seal(b, reply)
    const limited = { status: 429, retryAfter: 1 }
    assert.throws(() => relay.post(b.auth, pending), limited)
    relay.shutdown()
    let now = 0
    const resumed = new Relay(db, () => now)
    let denied = 0
    for (let i = 1; i <= 490; i++) {
      now += 500
      try {
        resumed.post(a.auth, await seal(a, request))
      } catch (error) {
        assert.match(String(error), /rate limited/)
      }
      if (cadence === 'retry after restart' && i % 2) continue
      try {
        resumed.post(b.auth, pending)
        break
      } catch (error) {
        assert.match(String(error), i === 490 ? /read only/ : /rate limited/)
        denied++
      }
    }
    assert.equal(denied, 0)
    assert.equal(resumed.post(b.auth, pending), 11)
    assert.equal((await replay(b, resumed.history(b.auth))).at(-1), reply)
    resumed.shutdown()
  })
}

test('inactive peers do not stall a sender indefinitely', async () => {
  const { relay, invite, a, advance } = setup()
  relay.join(device(invite, 'quiet').ticket)
  for (let i = 0; i < 10; i++) relay.post(a.auth, await seal(a, request))
  const packet = await seal(a, reply)
  advance(500)
  assert.throws(() => relay.post(a.auth, packet), { status: 429, retryAfter: 1 })
  advance(1000)
  assert.equal(relay.post(a.auth, packet), 11)
  relay.shutdown()
})

test('only the separate creator capability closes a room, including after restart', () => {
  const db = path()
  const invite = invitation()
  let relay = new Relay(db)
  const creator = relay.create(invite.admission, 'local')
  assert.equal(relay.preview(invite.admission).remaining, 4)
  const other = relay.create(invitation().admission, 'local')
  const member = device(invite, 'Fern')
  relay.join(member.ticket)
  relay.shutdown()
  relay = new Relay(db)
  for (const bearer of [member.auth.bearer, invite.admission.token, invite.key, other.bearer]) {
    assert.throws(() => relay.close({ room: creator.room, bearer }), /denied/)
  }
  relay.history(member.auth)
  relay.close(creator)
  assert.throws(() => relay.history(member.auth), /closed/)
  relay.shutdown()
})
