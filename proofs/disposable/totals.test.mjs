import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { device, invitation, seal, transfer } from './client.ts'
import { Relay, DatabaseSync } from './relay-test-store.ts'

function snapshot(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const totals = db.prepare(`
      SELECT count(*) AS created,
        count(*) FILTER (WHERE coalesce(authors, writers) >= 2) AS two_way
      FROM rooms LEFT JOIN (
        SELECT room, count(DISTINCT seat) AS writers FROM posts GROUP BY room
      ) USING (room)
    `).get()
    return JSON.stringify({
      event: 'room_totals',
      properties: { distinct_id: 'synthetic', $process_person_profile: false, ...totals }
    })
  } finally { db.close() }
}

// Every private value the relay holds, read back from the store itself.
function held(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return ['source FROM rooms', 'source FROM throttles', 'room FROM rooms', 'admission FROM rooms',
      'bearer FROM creators', 'seat FROM seats', 'bearer FROM seats', 'name FROM seats',
      'id FROM posts', 'body FROM posts'
    ].map(column => {
      const values = db.prepare('SELECT DISTINCT ' + column).all().map(row => Object.values(row)[0])
      assert.ok(values.some(Boolean), column + ' has no example to look for')
      return values.filter(Boolean)
    }).flat()
  } finally { db.close() }
}

function clean(body, values) {
  assert.equal(values.filter(value => body.includes(value)).length, 0, 'private value in outgoing body')
}

test('totals match known rooms under limits and carry nothing private', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'totals-')), 'synthetic.sqlite')
  const relay = new Relay(file)
  t.after(() => relay.shutdown())
  const office = '192.0.2.10'
  const sender = relay.from(office)
  const known = Array.from({ length: 20 }, invitation)
  const bearers = known.map(invite => relay.create(invite.admission, office).bearer)
  relay.create(known[0].admission, office, bearers[0])
  relay.preview(known[1].admission)
  assert.throws(() => relay.create(invitation().admission, office), { status: 429 })
  const secrets = known.flatMap(invite => [invite.key, invite.admission.token, transfer(invite)]).concat(bearers)
  for (const invite of known.slice(0, 3)) for (const name of ['Ash-Example', 'Elm-Example']) {
    const seat = device(invite, name)
    relay.join(seat.ticket)
    const envelope = await seal(seat, 'marker for ' + name)
    sender.post(seat.auth, envelope)
    sender.post(seat.auth, envelope)
    secrets.push(seat.auth.bearer, 'marker for ' + name)
  }
  const body = snapshot(file)
  const { created, two_way } = JSON.parse(body).properties
  assert.deepEqual([created, two_way], [20, 3])
  const values = held(file).concat(secrets)
  clean(body, values)
  // The check itself must notice each of these values, wherever it sits.
  for (const value of values) for (const properties of [{ created: value }, { [value]: 1 }, { more: [{ value }] }])
    assert.throws(() => clean(JSON.stringify({ event: 'room_totals', properties }), values), /private value/)
  t.diagnostic(JSON.stringify({ created, two_way, privateValuesChecked: values.length }))
})

test('aggregate PostHog-shaped snapshots count rooms once, even after restart', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'totals-')), 'synthetic.sqlite')
  let relay = new Relay(file)
  t.after(() => relay.shutdown())

  // The receiver has its own exact wire contract. No parsed or rejected values in errors.
  let expected
  let latest
  const host = '127.0.0.1'
  const server = createServer(async (req, res) => {
    const parts = []
    for await (const part of req) parts.push(part)
    const body = Buffer.concat(parts)
    const [created, twoWay] = expected
    const canonical = Buffer.from('{"event":"room_totals","properties":{"distinct_id":"synthetic",' +
      '"$process_person_profile":false,"created":' + created + ',"two_way":' + twoWay + '}}')
    const allowed = ['Host', host + ':' + port, 'Content-Type', 'application/json',
      'Content-Length', String(canonical.length), 'Connection', 'close']
    if (req.method !== 'POST' || req.url !== '/capture/' || req.rawTrailers.length ||
      JSON.stringify(req.rawHeaders) !== JSON.stringify(allowed) || !body.equals(canonical)) {
      res.writeHead(400).end()
      return
    }
    const properties = JSON.parse(body).properties
    latest = [properties.created, properties.two_way]
    res.writeHead(204).end()
  })
  server.listen(0, host)
  await once(server, 'listening')
  t.after(() => server.close())
  const { port } = server.address()

  async function send(body, path = '/capture/', extra = {}) {
    const req = request({
      host, port, method: 'POST', path, agent: false,
      headers: {
        Host: host + ':' + port, 'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body), Connection: 'close', ...extra
      }
    })
    req.end(body)
    const [response] = await once(req, 'response')
    response.resume()
    return response.statusCode
  }

  let checks = 0
  async function check(created, twoWay) {
    expected = [created, twoWay]
    assert.equal(await send(snapshot(file)), 204)
    assert.deepEqual(latest, expected)
    checks++
  }

  function create() {
    const invite = invitation()
    const creator = relay.create(invite.admission, 'synthetic')
    return { invite, creator, a: device(invite, 'Ash'), b: device(invite, 'Elm') }
  }
  await check(0, 0)
  const empty = create()
  relay.create(empty.invite.admission, 'synthetic', empty.creator.bearer)
  await check(1, 0)
  assert.equal(relay.preview(empty.invite.admission).remaining, 4)
  await check(1, 0)

  const one = create()
  relay.join(one.a.ticket)
  const first = await seal(one.a, 'one')
  assert.equal(relay.post(one.a.auth, first), 1)
  assert.equal(relay.post(one.a.auth, first), 1)
  relay.post(one.a.auth, await seal(one.a, 'two'))
  relay.join(one.b.ticket)
  await check(2, 0)

  const other = create()
  relay.join(other.a.ticket)
  relay.join(other.b.ticket)
  relay.post(other.b.auth, await seal(other.b, 'three'))
  await check(3, 0)
  const reply = await seal(other.a, 'four')
  relay.post(other.a.auth, reply)
  await check(3, 1)
  relay.post(other.a.auth, reply)
  relay.post(other.b.auth, await seal(other.b, 'five'))
  const third = device(other.invite, 'Fir')
  relay.join(third.ticket)
  relay.post(third.auth, await seal(third, 'six'))
  await check(3, 1)
  relay.close(other.creator)
  await check(3, 1)
  relay.shutdown()
  relay = new Relay(file)
  // The restart emptied the closed room. It still counts.
  const db = new DatabaseSync(file, { readOnly: true })
  assert.equal(db.prepare('SELECT count(*) AS n FROM posts WHERE room=?').get(other.creator.room).n, 0)
  db.close()
  await check(3, 1)
  await check(3, 1)
  relay.post(one.b.auth, await seal(one.b, 'seven'))
  await check(3, 2)

  const valid = snapshot(file)
  const event = JSON.parse(valid)
  const invalid = [
    { created: 4 }, { two_way: 3 }, { two_way: '2' }, { name: 'example' },
    { room: 'example' }, { key: 'example' }, { text: 'example' },
    { url: 'example' }, { distinct_id: 'different' }, { $process_person_profile: true }
  ]
  for (const change of invalid) {
    const properties = { ...event.properties, ...change }
    assert.equal(await send(JSON.stringify({ ...event, properties })), 400)
  }
  assert.equal(await send(valid.replace('room_totals', 'room_detail')), 400)
  assert.equal(await send(valid.replace('{', '{"extra":1,')), 400)
  assert.equal(await send(valid.replace('"created":3', '"created":4,"created":3')), 400)
  assert.equal(await send(valid, '/other/'), 400)
  assert.equal(await send(valid, '/capture/?room=example'), 400)
  assert.equal(await send(valid, '/capture/', { 'X-Room': 'example' }), 400)
  assert.equal(await send(valid, '/capture/', { 'Content-Type': 'application/text' }), 400)
  assert.deepEqual(latest, [3, 2])
  t.diagnostic(JSON.stringify({ checks, created: latest[0], two_way: latest[1] }))
})
