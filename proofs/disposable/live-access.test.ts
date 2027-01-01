import assert from 'node:assert/strict'
import test from 'node:test'
import { invitation, device, seal } from './client.ts'
import { Relay } from './relay-test-store.ts'
import { dispatch } from './wire.ts'
import { Conversation, reserve } from './conversation.ts'

const source = 'shared'
function fixture() {
  let now = 0
  const relay = new Relay(':memory:', () => now)
  const invite = invitation()
  const devices = ['Ana', 'Bea', 'Cam', 'Dani'].map(name => device(invite, name))
  relay.create(invite.admission, source)
  for (const item of devices) relay.join(item.ticket)
  return { relay, invite, devices, clock: (time: number) => { now = time } }
}
const id = 'a'.repeat(32)

test('accepted posts at the address send rate leave room for all four readers', async () => {
  const { relay, devices, clock } = fixture()
  const otherInvite = invitation()
  relay.create(otherInvite.admission, source)
  const otherDevices = ['Ana', 'Bea', 'Cam', 'Dani'].map(name => device(otherInvite, name))
  for (const item of otherDevices) relay.join(item.ticket)
  try {
    for (let n = 0; n < 120; n++) {
      clock(n * 250)
      const participants = n % 2 ? otherDevices : devices
      const index = Math.floor(n / 2)
      const author = participants[index % participants.length]
      const result = relay.from(source).post(author.auth, await seal(author, 'synthetic'))
      assert.equal(result, index + 1)
      for (const item of participants) {
        assert.equal(dispatch(relay, { id, op: 'read', ticket: item.ticket, after: index }, source).snapshot?.count, index + 1)
        for (let transition = 0; transition < 3; transition++) {
          assert.equal(dispatch(relay, {
            id, op: 'watch', auth: item.auth, count: index, seats: 4, listening: [], ms: 1
          }, source).status?.count, index + 1)
        }
      }
    }
  } finally { relay.shutdown() }
})

test('a stranger is bounded without spending the member allowance', () => {
  const { relay, invite, devices, clock } = fixture()
  const stranger = device(invitation(), 'Stranger')
  const active = devices[0]
  const pairs = [
    [{ id, op: 'preview', admission: stranger.ticket.admission }, { id, op: 'preview', admission: invite.admission }, 5],
    [{ id, op: 'join', ticket: stranger.ticket }, { id, op: 'join', ticket: active.ticket }, 2],
    [{ id, op: 'read', ticket: stranger.ticket, after: 0 }, { id, op: 'read', ticket: active.ticket, after: 0 }, 20],
    [{ id, op: 'watch', auth: stranger.auth, count: 0, seats: 0, listening: [], ms: 1 },
      { id, op: 'watch', auth: active.auth, count: 0, seats: 4, listening: [], ms: 1 }, 20]
  ] as const
  try {
    for (const [pair, [bad, good, rate]] of pairs.entries()) {
      let bounded = 0
      let accepted = 0
      let firstError
      for (let sec = 0; sec < 90; sec++) {
        clock((pair * 100 + sec) * 1_000)
        for (let n = 0; n < rate; n++)
          if (dispatch(relay, bad as Parameters<typeof dispatch>[1], source).error === 'wait') bounded++
        const result = dispatch(relay, good as Parameters<typeof dispatch>[1], source)
        if (!result.error) accepted++
        else firstError ??= result.error
      }
      assert.equal(firstError, undefined, good.op + ' first try')
      assert.equal(accepted, 90)
      assert.ok(bounded > 0, bad.op + ' not bounded')
    }
  } finally { relay.shutdown() }
})

test('an access refusal delays watch and read without changing their request', async t => {
  const seat = reserve('Reader')
  const client = new Conversation('http://127.0.0.1:8765')
  const status = { count: 0, seats: [], listening: [] } as unknown as Parameters<typeof client.watch>[1]
  const seen = new Map<string, string[]>()
  t.mock.method(globalThis, 'fetch', async (_url: unknown, request: { body: string }) => {
    const packet = JSON.parse(request.body)
    const attempts = seen.get(packet.op) ?? []
    attempts.push(request.body)
    seen.set(packet.op, attempts)
    return attempts.length === 1
      ? Response.json({ error: 'wait', reason: 'access limit', retryAfter: 1 }, { status: 429 })
      : Response.json({ error: 'refused', reason: 'closed or expired' })
  })
  const began = performance.now()
  await Promise.all([
    assert.rejects(client.watch(seat, status, 100), /closed or expired/),
    assert.rejects(client.read(seat), /closed or expired/)
  ])
  assert.ok(performance.now() - began >= 950)
  assert.equal(seen.size, 2)
  for (const attempts of seen.values()) {
    assert.equal(attempts.length, 2)
    assert.equal(new Set(attempts).size, 1)
  }
})
