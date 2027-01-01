import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { reserveStage } from './stage-budget.ts'
import { Relay } from './relay.ts'
import { device, invitation, seal } from './client.ts'

const db = new DatabaseSync(':memory:')
const store = {
  sql: { exec(query, ...params) {
    const rows = db.prepare(query).all(...params)
    return { toArray: () => rows }
  } },
  transactionSync(run) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = run(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
}
const hour = 3600000
for (const [op, perSource, total, width] of [['create', 4, 12, hour], ['post', 20, 60, 60000], ['read', 180, 600, 60000]]) {
  const now = width - 900
  for (let i = 0; i < total; i++) {
    assert.equal(reserveStage(store, 's' + Math.floor(i / perSource), op, now), 0)
    if (i === perSource - 1) assert.equal(reserveStage(store, 's0', op, now), 1)
  }
  assert.equal(reserveStage(store, 'fresh', op, now), 1)
  assert.equal(reserveStage(store, 's0', op, width), 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM stage_limits WHERE until_ms<=?').get(width).n, 0)
  db.exec('DELETE FROM stage_limits')
}
db.exec('UPDATE stage_total SET used=999999')
assert.equal(reserveStage(store, 'a', 'create', hour), 0)
assert.equal(reserveStage(store, 'a', 'create', hour * 2), 3600)
assert.equal(reserveStage(store, 'a', 'read', hour * 2), 0)
db.close()

for (const active of [false, true]) {
  let now = hour
  const relay = new Relay(':memory:', () => now)
  const invite = invitation(), user = device(invite, 'River')
  try {
    relay.create(invite.admission, 'source')
    relay.join(user.ticket)
    const end = now + (active ? 24 : 2) * hour
    do {
      relay.post(user.auth, await seal(user, 'expiry check'))
      if (!active) break
      now += hour
    } while (now < end)
    now = end - 1
    assert.ok(relay.inspect(user.auth))
    now++
    assert.throws(() => relay.inspect(user.auth), /closed or expired/)
    relay.forget()
    for (const table of ['creators','posts','seats','throttles'])
      assert.equal(relay.db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0)
    assert.throws(() => relay.create(invite.admission, 'source'), /closed or expired/)
  } finally { relay.shutdown() }
}
console.log('Quota recovery, lifetime ceiling, idle and absolute expiry, cleanup and spent-ID protection passed')
