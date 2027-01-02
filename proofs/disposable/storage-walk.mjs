import { device, invitation, replay, seal } from './client.ts'
import { Lookup, message } from './lookup.ts'
import { capacity, encode, maxBytes, maxPosts } from './protocol.ts'
import { check, parity } from './storage-stores.mjs'

export const canary = 'synthetic-body-private-'
const names = ['A', 'B', 'C', 'D', 'E']

export async function fixture(count, size, monopoly = false) {
  const invite = invitation()
  const devices = names.map(name => device(invite, name))
  const chain = size ? null : [new Lookup('A'), new Lookup('B')]
  let input = 'INV-204'
  const posts = []
  for (let i = 0; i <= count; i++) {
    const sender = monopoly ? 0 : i % 2
    let text = (canary + i).padEnd(size || 64, '.')
    if (chain && i < count) {
      const task = { step: i + 1, input }
      input = chain[sender].answer(task)
      text = message(task, input)
    }
    const endpoint = devices[sender]
    posts.push({ text, auth: endpoint.auth, envelope: await seal(endpoint, text) })
  }
  const secrets = [invite.key, invite.admission.token, ...devices.map(d => d.auth.bearer), canary]
  if (chain) secrets.push(input)
  return { invite, devices, posts, count, size, secrets }
}

export function rejects(fn, reason) {
  try { fn() } catch (error) {
    check(error.message === reason, 'wrong rejection')
    return
  }
  throw Error('accepted ' + reason)
}

export async function verify(reader, snapshot, posts) {
  check(snapshot.count === posts.length, 'wrong accepted count')
  const lines = await replay(reader, snapshot)
  for (const [i, { text, auth, envelope }] of posts.entries()) {
    const entry = snapshot.entries[i]
    check(lines[i] === text && entry.seat === auth.seat && entry.id === envelope.id, 'wrong post')
  }
}

const send = (relay, post) => relay.post(post.auth, post.envelope)
const admission = ({ invite }) => invite.admission
const status = (store, f) => store.commit('status', relay => relay.preview(admission(f)))
const refusal = (s, phase, run, reason) =>
  s.commit(phase, relay => rejects(() => run(relay), reason), { reject: true })

async function start(s, f) {
  await s.open('cold')
  const creator = await s.commit('create', r => r.create(admission(f), 'synthetic'))
  f.secrets.push(creator.bearer)
  for (const endpoint of f.devices.slice(0, 2)) await s.commit('join', r => r.join(endpoint.ticket))
  return creator
}

// Lost replies can only be retried by ID. Compare all public status fields,
// including expiry, at a later logical time.
async function retry(s, f, n) {
  const before = await status(s, f)
  s.now += 100
  const seq = await s.commit('retry', r => send(r, f.posts[n - 1]), { reject: true })
  check(seq === n, 'wrong retry sequence')
  parity(await status(s, f), before)
}

async function read(s, f, d, count) {
  const snapshot = await s.commit('history', r => r.history(d.auth))
  await verify(d, snapshot, f.posts.slice(0, count))
  return snapshot.count
}

async function late(s, f) {
  const [a, , c, d, e] = f.devices
  const joins = []
  const join = reader => s.commit('lateJoin', r => r.join(reader.ticket))
  const collect = async (reader, begin) => {
    const received = await read(s, f, reader, f.count)
    joins.push({ received, ms: performance.now() - begin })
  }
  const firstStart = performance.now()
  await join(c)
  await collect(c, firstStart)

  // Both arrive before the single writer starts draining. The second request
  // runs only after the first has committed, just like all other room traffic.
  let tail = Promise.resolve()
  const submit = action => tail = tail.then(action)
  const secondStart = performance.now()
  await Promise.all([
    submit(() => join(d)),
    submit(() => refusal(s, 'full', r => r.join(e.ticket), 'full'))
  ])
  await collect(d, secondStart)
  const state = await s.commit('reconnect', r => r.join(a.ticket), { reject: true })
  check(state.seats.length === capacity && !state.remaining && state.count === f.count, 'seat count')
  const impostor = { ...a.ticket, auth: { ...a.auth, bearer: e.auth.bearer } }
  await refusal(s, 'impostor', r => r.join(impostor), 'denied')
  return joins
}

export async function walk(s, f, width, restart) {
  const { count, posts } = f
  await start(s, f)
  const occupancy = {}
  let durable = 0, retries = 0
  for (let first = 0; first < count; first += width) {
    // Independent batches arrive together. No timer is used to fill one.
    if (first) s.now += width * 500
    const batch = posts.slice(first, Math.min(first + width, count))
    const last = first + batch.length
    const final = last === count
    const result = await s.commit(first ? 'warmPost' : 'firstPost',
      r => batch.map(p => send(r, p)), { fault: final ? 'lost' : undefined })
    if (final) {
      check(result === undefined, 'unexpected acknowledgment')
      await restart()
    } else parity(result, batch.map((_, i) => first + i + 1))
    occupancy[batch.length] = (occupancy[batch.length] ?? 0) + 1
    if (!(last % 10) || final) {
      await retry(s, f, last)
      retries++
    }
    durable = last
  }
  const conflict = { ...posts[0].envelope, body: posts[1].envelope.body }
  await refusal(s, 'conflict', r => r.post(posts[0].auth, conflict), 'conflict')
  if (count === maxPosts) await refusal(s, 'limit', r => send(r, posts[count]), 'read only')
  if (f.size === maxBytes) {
    const oversize = { ...posts[count].envelope, body: encode(new Uint8Array(maxBytes + 17)) }
    await refusal(s, 'oversize', r => r.post(posts[0].auth, oversize), 'message size')
  }
  return { durable, retries, occupancy, batchWaitMs: 0, joins: await late(s, f) }
}

export async function controls(s, f, scenario, restart) {
  const creator = await start(s, f)
  const [a, b] = f.devices
  const post = i => s.commit('warmPost', r => send(r, f.posts[i]))
  await post(0)
  if (scenario === 'partial') {
    await s.commit('partial', r => send(r, f.posts[1]), { fault: 'partial' })
    await restart()
    check(s.log.metrics.torn === 1, 'missing torn frame')
    await read(s, f, b, 1)
    check(await post(1) === 2 && await post(2) === 3, 'bad resumed order')
    await s.open('again')
    await read(s, f, b, 3)
    return
  }
  if (scenario === 'credit') {
    for (let i = 1; i < 10; i++) await post(i)
    await restart()
    await refusal(s, 'rate', r => send(r, f.posts[10]), 'rate limited')
    s.now += 400
    await retry(s, f, 10)
    await refusal(s, 'reserved', r => send(r, f.posts[10]), 'rate limited')
    check(await s.commit('peer', r => r.post(b.auth, f.peer)) === 11, 'peer blocked')
    return
  }
  if (scenario === 'day') {
    for (let h = 1; h < 24; h++) {
      s.now += 3_600_000
      await post(h)
    }
    s.now += 3_600_000
  } else if (scenario === 'close') {
    await refusal(s, 'denied', r => r.close(a.auth), 'denied')
    await s.commit('close', r => r.close(creator))
  } else {
    s.now += 7_199_800
    await retry(s, f, 1)
    s.now += 100
  }
  await restart()
  await refusal(s, 'expired', r => r.history(b.auth), 'closed or expired')
  await refusal(s, 'expired', r => send(r, f.posts[1]), 'closed or expired')
}
