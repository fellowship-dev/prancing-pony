import assert from 'node:assert/strict'
import test from 'node:test'
import { device, invitation, random } from './client.ts'
import { DatabaseSync, isDurable, Relay, workerUrl } from './relay-test-store.ts'

const onlyDurable = { skip: !isDurable && 'requires local workerd' }

test('concurrent Durable Object joins race for the final seat and the winner can retry after restart', onlyDurable, async () => {
  const file = crypto.randomUUID()
  const relay = new Relay(file, () => 0)
  const invite = invitation()
  relay.create(invite.admission, 'test')
  for (const name of ['Ada', 'Bob', 'Cat']) relay.join(device(invite, name).ticket)
  const attempts = ['Dan', 'Eve'].map(name => device(invite, name).ticket)
  const results = await Promise.all(attempts.map(async ticket => {
    const response = await fetch(workerUrl(file), {
      method: 'POST', body: JSON.stringify({ method: 'join', now: 0, args: [ticket] })
    })
    return response.json()
  }))
  assert.deepEqual(results.map(result => result.error ?? 'joined').sort(), ['full', 'joined'])
  relay.shutdown()
  const restored = new Relay(file, () => 0)
  const winner = results.findIndex(result => result.value)
  assert.equal(restored.join(attempts[winner]).seats.length, 4)
  assert.throws(() => restored.join(attempts[1 - winner]), /full/)
})

test('a thrown second creation write rolls back the first and allows a retry', onlyDurable, () => {
  const file = crypto.randomUUID()
  const relay = new Relay(file, () => 0)
  const db = new DatabaseSync(file)
  const invite = invitation()
  const bearer = random()
  db.prepare("CREATE TRIGGER midway BEFORE INSERT ON creators BEGIN SELECT RAISE(ABORT, 'midway'); END").run()
  assert.throws(() => relay.create(invite.admission, 'test', bearer), /midway/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rooms').get()?.n, 0)
  db.prepare('DROP TRIGGER midway').run()
  relay.shutdown()
  const restored = new Relay(file, () => 0)
  assert.equal(restored.create(invite.admission, 'test', bearer).bearer, bearer)
  assert.equal(restored.preview(invite.admission).remaining, 4)
})

test('concurrent Durable Object creates enforce the hourly cap across restart', onlyDurable, async () => {
  const file = crypto.randomUUID()
  const relay = new Relay(file, () => 0)
  const requests = Array.from({ length: 21 }, () => [invitation().admission, 'same source', random()] as const)
  const results = await Promise.all(requests.map(async args => {
    const response = await fetch(workerUrl(file), {
      method: 'POST', body: JSON.stringify({ method: 'create', now: 0, args })
    })
    return response.json()
  }))
  assert.equal(results.filter(result => result.value).length, 20)
  assert.equal(results.filter(result => result.details?.retryAfter === 3600).length, 1)
  relay.shutdown()
  const restored = new Relay(file, () => 0)
  assert.throws(() => restored.create(invitation().admission, 'same source'), /create limit/)
  const admitted = requests[results.findIndex(result => result.value)]
  assert.equal(restored.create(...admitted).bearer, admitted[2])
})

test('request-driven sweep clears old source records before a refused operation', onlyDurable, () => {
  const file = crypto.randomUUID()
  let now = 0
  const relay = new Relay(file, () => now)
  const db = new DatabaseSync(file)
  relay.create(invitation().admission, 'old-source')
  now = 15 * 60_000
  relay.create(invitation().admission, 'new-source')
  now = 60 * 60_000
  assert.throws(() => relay.preview(invitation().admission), /closed or expired/)
  assert.deepEqual(db.prepare('SELECT source FROM rooms ORDER BY created').all().map(row => row.source),
    ['', 'new-source'])
})
