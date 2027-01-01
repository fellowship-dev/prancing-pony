import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { device, invitation, replay, seal } from './client.ts'
import { Relay } from './relay.ts'
import { RoomPlans } from './room-plans.ts'

const hour = 3600000

function fixture(t: test.TestContext, freePosts = 1, paidPosts = 700) {
  const dbFile = join(mkdtempSync(join(tmpdir(), 'claim-')), 'plans.db')
  let now = 1000
  let until = 0
  let plans: RoomPlans
  const open = () => new Relay(dbFile, () => now, db =>
    plans = new RoomPlans(db, account => ({ active: (account === 'owner' || account === 'subscriber') && until > now, until }),
      { freePosts, paidPosts, paidSeats: 5, claimMs: hour, restoreMs: hour }))
  let relay = open()
  t.after(() => relay.shutdown())
  const link = invitation()
  const creator = relay.create(link.admission, 'loopback')
  const a = device(link, 'Creator')
  const b = device(link, 'Reader')
  relay.join({ ...a.ticket, agent: true })
  relay.join(b.ticket)
  return {
    a, b, creator, link, dbFile,
    get relay() { return relay },
    advance(ms: number) { now += ms },
    restart() { relay.shutdown(); relay = open() },
    plan(ms: number) { until = now + ms; plans.changed('owner', now) }
  }
}

test('original creator or explicit human handoff only, never invite, login or another seat', async t => {
  const f = fixture(t)
  const { a, b, creator, relay, link } = f
  assert.throws(() => relay.authorize(creator))
  relay.post(a.auth, await seal(a, 'before'))
  const next = await seal(b, 'reply')
  assert.throws(() => relay.post(b.auth, next), /writing paused/)
  relay.authorize(creator)
  assert.throws(() => relay.authorize(creator, 'owner', true))
  f.plan(6 * hour)
  assert.throws(() => relay.authorize({room: creator.room, bearer: link.admission.token}, 'owner', true))
  assert.throws(() => relay.authorize(b.auth, 'owner', true))
  assert.throws(() => relay.handoff(b.auth, b.auth.seat))
  assert.throws(() => relay.handoff(creator, a.auth.seat))
  relay.handoff(creator, b.auth.seat)
  const other = device(link, 'Other')
  relay.join(other.ticket)
  assert.throws(() => relay.handoff(creator, other.auth.seat))
  assert.throws(() => relay.authorize(creator, 'owner', true))
  assert.throws(() => relay.authorize({ ...other.auth, seat: b.auth.seat }, 'owner', true))
  assert.throws(() => relay.authorize(b.auth, 'other', true))
  relay.authorize(b.auth, 'owner', true)
  relay.authorize(b.auth, 'owner', true)
  assert.equal(relay.post(b.auth, next), 2)
  assert.deepEqual(await replay(a, relay.history(a.auth)), ['before','reply'])
})

test('clock blocks then renews past both original deadlines, lapses, restores and erases without resurrection', async t => {
  const f = fixture(t, 3)
  const { a, b, creator, link } = f
  f.relay.post(a.auth, await seal(a, 'Friday'))
  f.advance(2 * hour)
  assert.equal(f.relay.inspect(b.auth).plan?.state, 'blocked')
  f.plan(30 * hour)
  f.relay.authorize(creator, 'owner', true)
  f.advance(27 * hour)
  f.plan(30 * hour)
  f.advance(4 * hour)
  f.restart()
  assert.equal(f.relay.inspect(a.auth).plan?.state, 'active')
  const late = device(link, 'ReaderTwo')
  f.relay.join(late.ticket)
  assert.deepEqual(await replay(late, f.relay.history(late.auth)), ['Friday'])
  f.plan(0)
  const next = await seal(b, 'Monday')
  assert.throws(() => f.relay.post(b.auth, next), /writing paused/)
  assert.equal(f.relay.inspect(a.auth).plan?.state, 'lapsed')
  f.advance(500)
  f.plan(hour)
  assert.equal(f.relay.post(b.auth, next), 2)
  f.advance(2 * hour)
  f.plan(30 * hour)
  assert.throws(() => f.relay.inspect(a.auth), /closed or expired/)
  f.restart()
  const db = new DatabaseSync(f.dbFile)
  try {
    for (const table of ['plans','posts','creators','seats'])
      assert.equal(db.prepare('SELECT 1 FROM ' + table).get(), undefined)
  } finally { db.close() }
  assert.throws(() => f.relay.create(link.admission, 'another'), /closed or expired/)
})

test('exact free deletion deadline wins over late activation, before the sweep', t => {
  const f = fixture(t)
  f.advance(3 * hour)
  f.plan(hour)
  assert.throws(() => f.relay.authorize(f.creator, 'owner', true), /closed or expired/)
  assert.throws(() => f.relay.preview(f.link.admission))
})

test('a full room adds seats once, preserves every seat, serves post 501 and enforces throttles', async t => {
  const f = fixture(t, 500)
  const { relay, a, creator, link } = f
  for (const name of ['Third','Fourth']) relay.join(device(link,name).ticket)
  const late = device(link, 'Fifth')
  assert.throws(() => relay.join(late.ticket), /full/)
  f.plan(hour)
  relay.authorize(creator, 'owner', true)
  for (let i = 0; i < 501; ++i) {
    f.advance(1000)
    relay.post(a.auth, await seal(a, 'line ' + i))
  }
  assert.equal(relay.join(late.ticket).remaining, 0)
  assert.throws(() => relay.join(device(link, 'Sixth').ticket), /full/)
  assert.throws(() => relay.join({...late.ticket, name:'Replacement'}), /seat occupied/)
  assert.equal((await replay(late, relay.history(late.auth)))[500], 'line 500')
  for (let i = 0; i < 7; ++i) relay.post(a.auth, await seal(a, 'burst'))
  const extra = await seal(a,'extra')
  assert.throws(() => relay.post(a.auth, extra), /rate limited/)
})

test('a second paid account cannot replace the host even with the creator proof', async t => {
  const f = fixture(t)
  f.relay.post(f.a.auth, await seal(f.a,'kept'))
  f.plan(hour)
  f.relay.authorize(f.creator, 'owner', true)
  assert.throws(() => f.relay.authorize(f.creator, 'subscriber', true), /denied/)
  f.plan(0)
  assert.equal(f.relay.inspect(f.b.auth).plan?.state, 'lapsed')
})

test('a mistaken server start leaves either kind of store usable by its owner', t => {
  const f = fixture(t)
  assert.throws(() => new Relay(f.dbFile), /billing store/)
  f.restart()
  assert.equal(f.relay.inspect(f.b.auth).plan?.state, 'free')

  const file = join(mkdtempSync(join(tmpdir(), 'free-')), 'free.db')
  const free = new Relay(file)
  const link = invitation()
  free.create(link.admission, 'loopback')
  free.shutdown()
  const enable = (db: DatabaseSync) => new RoomPlans(db, () => ({active:false, until:0}))
  assert.throws(() => new Relay(file, Date.now, enable), /separate private store/)
  const db = new DatabaseSync(file)
  try { assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='plans'").get(), undefined) }
  finally { db.close() }
  const reopened = new Relay(file)
  try { reopened.preview(link.admission) } finally { reopened.shutdown() }
})

test('closing a claimed room purges it on restart before the paid period ends', async t => {
  const f = fixture(t)
  f.relay.post(f.a.auth, await seal(f.a,'short lived'))
  f.plan(hour)
  f.relay.authorize(f.creator, 'owner', true)
  f.relay.close(f.creator)
  f.restart()
  assert.throws(() => f.relay.inspect(f.b.auth))
  const db = new DatabaseSync(f.dbFile)
  try {
    for (const table of ['plans','posts','creators','seats'])
      assert.equal(db.prepare('SELECT 1 FROM ' + table).get(), undefined)
  } finally { db.close() }
})

test('the paid ceiling applies to new posts without dropping earlier history or a duplicate receipt', async t => {
  const f = fixture(t, 1, 2)
  const { relay, a, b, creator } = f
  relay.post(a.auth, await seal(a,'free'))
  f.plan(hour)
  relay.authorize(creator, 'owner', true)
  const last = await seal(b,'paid')
  assert.equal(relay.post(b.auth,last),2)
  assert.equal(relay.post(b.auth,last),2)
  const state = relay.inspect(a.auth)
  assert.equal(state.plan?.state,'active')
  assert.equal(state.readOnly,true)
  const extra = await seal(a,'too many')
  assert.throws(() => relay.post(a.auth,extra), /read only/)
  assert.deepEqual(await replay(b,relay.history(b.auth)),['free','paid'])
})

test('renewals are batched by host, skip closed rooms and repeat at the next paid cutoff', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE rooms(room TEXT PRIMARY KEY, admission TEXT, closed INTEGER)')
  let until = hour
  const plans = new RoomPlans(db, () => ({active:true, until}))
  for (let i=0; i<=10; i++) {
    const room = 'room' + i
    db.prepare("INSERT INTO rooms VALUES(?, 'open', ?)").run(room, Number(i === 0))
    plans.open(room, hour)
    plans.check(room, 1, 'account' + Math.min(i,9), true)
  }
  assert.deepEqual(plans.renewalsDue(hour-1),[])
  const hosts: string[] = []
  for (const count of [4,4,1,0]) {
    const batch = plans.renewalsDue(hour)
    assert.equal(batch.length,count)
    hosts.push(...batch)
  }
  assert.equal(new Set(hosts).size,9)
  assert.ok(!hosts.includes('account0'))
  until = 2*hour
  for (const host of hosts) plans.changed(host,hour)
  assert.deepEqual(plans.renewalsDue(until-1),[])
  assert.equal(plans.renewalsDue(until).length,4)
})

test('multiple failures never push out the original restoration deadline', t => {
  const f = fixture(t)
  f.advance(2*hour)
  f.plan(4*hour)
  f.relay.authorize(f.creator,'owner',true)
  f.plan(0)
  const deadline = f.relay.inspect(f.b.auth).plan?.deleteAt
  f.advance(30*60_000)
  f.plan(0)
  assert.equal(f.relay.inspect(f.b.auth).plan?.deleteAt,deadline)
  f.advance(30*60_000)
  assert.throws(() => f.relay.inspect(f.b.auth), /closed or expired/)
})
