import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Relay } from './relay.ts'
import { subscriptionRoom } from './billing.ts'
import { openRoom } from './serve.ts'
import { fakeStripe } from './stripe-fixture.ts'
import { Conversation, reserve, invitationOf } from './conversation.ts'
import type { Creator } from './protocol.ts'

const hour = 3600000
async function setup(t: test.TestContext, file = ':memory:') {
  let time = 1800000000000
  const now = () => time
  const stripe = fakeStripe(now)
  const { relay, origin, server, checkRenewals } = await subscriptionRoom(file, 0, stripe.config,
    { freePosts: 1, claimMs: hour, restoreMs: hour }, now)
  let stopped = false
  function stop() {
    if (stopped) return
    stopped = true
    server.close()
    server.closeAllConnections()
    relay.shutdown()
  }
  t.after(stop)
  const client = new Conversation(origin)
  async function blocked(agent = false) {
    const owner = reserve('Creator', undefined, agent)
    await client.join(owner)
    const invite = invitationOf(owner)
    const guest = reserve('Guest', invite)
    await client.join(guest)
    await client.queue(owner, 'Private synthetic history')
    await client.post(owner)
    delete owner.pending
    return { owner, guest, invite, proof: owner.creator! }
  }
  const credentials = { username: 'SyntheticHost', password: randomUUID() }
  function claimClient() {
    let cookie = ''
    return async (action: string, proof: Creator, fields = {}, from = origin) => {
      const response = await fetch(origin + '/claim', {
        method: 'POST', headers: { Origin: from, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, proof, ...fields })
      })
      const next = response.headers.get('set-cookie')
      if (next) cookie = next.split(';')[0]
      return response
    }
  }
  async function webhook(event: ReturnType<typeof stripe.event>) {
    const response = await fetch(origin + '/stripe/webhook', {
      method: 'POST', headers: { 'Stripe-Signature': event.signature }, body: event.raw
    })
    return response.status
  }
  return { stripe, now, stop, checkRenewals, advance(ms: number) { time += ms }, client, blocked, send: claimClient(), claimClient, credentials, webhook, origin }
}

test('one subscriber keeps two rooms, signs back in, and receives the agent handoff without a seat swap', async t => {
  const { stripe, now, advance, client, blocked, send, credentials, webhook, origin } = await setup(t)
  const first = await blocked()
  const { proof, guest, invite } = first
  assert.equal((await send('signup', guest.device.auth, credentials)).status, 400)
  assert.equal((await send('signup', proof, credentials, 'https://foreign.invalid')).status, 400)
  assert.equal((await send('signup', proof, credentials)).status, 200)
  assert.equal((await send('claim', proof)).status, 400)
  assert.equal((await send('checkout', guest.device.auth)).status, 400)
  const responses = await Promise.all([send('checkout', proof),send('checkout', proof)])
  for (const response of responses) assert.equal(response.status, 200)
  const { request } = [...stripe.posts.values()][0]
  for (const secret of [proof.room, proof.bearer, invite.key, invite.admission.token, credentials.username,
      credentials.password, 'Private synthetic history']) assert.ok(!request.toString().includes(encodeURIComponent(secret)))
  for (const key of ['success_url','cancel_url']) assert.equal(request.get(key), origin + '/chat')
  const session = [...stripe.sessions.values()][0]
  const sub = stripe.complete(session.id, { until: now() + 28 * hour })
  const event = stripe.event('checkout.session.completed',session)
  assert.equal(await webhook({ ...event, raw: Buffer.concat([event.raw, Buffer.from(' ')]) }), 400)
  assert.equal((await send('claim', proof)).status, 400)
  stripe.faults.get = true
  assert.equal(await webhook(event), 503)
  stripe.faults.get = false
  assert.equal(await webhook(event), 204)
  assert.equal(await webhook(event), 204)
  assert.equal((await send('claim', guest.device.auth)).status, 400)
  assert.equal((await send('claim', proof)).status, 200)
  assert.equal((await send('logout', proof)).status, 200)
  const second = await blocked(true)
  const human = reserve('Human',second.invite)
  await client.join(human)
  const designated = human.device.auth
  assert.equal((await send('handoff',second.proof,{seat:designated.seat})).status, 204)
  assert.equal((await send('claim',designated)).status, 400)
  assert.equal((await send('login',designated,credentials)).status, 200)
  assert.equal((await send('claim',second.guest.device.auth)).status, 400)
  assert.equal((await send('claim',second.proof)).status, 400)
  const skip = await (await send('checkout',designated)).json()
  assert.ok(skip.active && !skip.url)
  assert.equal((await send('claim',designated)).status, 200)
  assert.equal(stripe.posts.size, 1)
  assert.equal(stripe.subscriptions.size, 1)
  async function both(state: string) {
    for (const room of [first,second]) {
      const result = await client.read(room.guest)
      assert.equal(result.messages[0].text,'Private synthetic history')
      assert.equal(result.status.plan?.state,state)
      assert.equal(result.status.readOnly,state !== 'active')
    }
  }
  advance(26 * hour)
  await both('active')
  advance(2 * hour)
  const item = sub.items.data[0]
  item.current_period_start = now()/1000
  item.current_period_end = now()/1000 + 30*3600
  sub.latest_invoice.lines.data[0].period = { start:item.current_period_start,end:item.current_period_end }
  Object.assign(sub.latest_invoice, {status:'draft', amount_paid:0, billing_reason:'subscription_cycle', attempt_count:0})
  assert.equal(await webhook(stripe.event('invoice.created',sub.latest_invoice)),204)
  advance(hour)
  await both('active')
  Object.assign(sub.latest_invoice, {status:'paid', amount_paid:123, attempt_count:1})
  assert.equal(await webhook(stripe.event('invoice.paid',sub.latest_invoice)),204)
  advance(4 * hour)
  await both('active')
  sub.status = 'past_due'
  assert.equal(await webhook(stripe.event('invoice.payment_failed',sub.latest_invoice)),204)
  await both('lapsed')
  assert.equal(await webhook({ ...event, signature:stripe.sign(event.raw) }),204)
  await both('lapsed')
  sub.status = 'active'
  assert.equal(await webhook(stripe.event('invoice.paid',sub.latest_invoice)),204)
  await both('active')
  await client.queue(human,'Human continues')
  await client.post(human)
  assert.equal((await client.read(second.guest)).messages.at(-1)?.text,'Human continues')
  sub.status = 'canceled'
  assert.equal(await webhook(stripe.event('customer.subscription.deleted',sub)),204)
  await both('lapsed')
  advance(hour)
  sub.status = 'active'
  assert.equal(await webhook(stripe.event('invoice.paid',sub.latest_invoice)),204)
  for (const room of [first,second]) await assert.rejects(client.read(room.guest), /closed or expired/)
})

test('payment after free deletion and payment after explicit close cannot reopen the old invite', async t => {
  const { stripe, advance, client, blocked, send, credentials, webhook } = await setup(t)
  const room = await blocked()
  const closed = await blocked()
  await send('signup',room.proof,credentials)
  assert.equal((await send('checkout',room.proof)).status,200)
  await client.close(closed.owner)
  advance(3*hour)
  const session = [...stripe.sessions.values()][0]
  stripe.complete(session.id)
  assert.equal(await webhook(stripe.event('checkout.session.completed', session)),204)
  for (const candidate of [room,closed]) {
    assert.equal((await send('claim',candidate.proof)).status,400)
    await assert.rejects(client.preview(candidate.invite),/closed or expired/)
  }
})

test('a signed but unpaid Checkout Session never binds the room or creates a second subscription', async t => {
  const { stripe, client, blocked, send, credentials, webhook } = await setup(t)
  const room = await blocked()
  const { proof } = room
  assert.equal((await send('checkout', proof)).status, 400)
  assert.equal((await send('signup', proof, credentials)).status, 200)
  assert.equal((await send('checkout', proof)).status, 200)
  const session = [...stripe.sessions.values()][0]
  const sub = stripe.complete(session.id, { paid: false })
  const unpaid = stripe.event('checkout.session.completed', session)
  assert.equal(await webhook(unpaid), 204)
  assert.equal(await webhook(unpaid), 204)
  assert.equal(await webhook(stripe.event('invoice.payment_failed', sub.latest_invoice)), 204)
  assert.equal((await send('claim', proof)).status, 400)
  for (const action of ['status','checkout']) {
    const result = await (await send(action, proof)).json()
    assert.ok(result.paymentPending && !result.active && !result.url)
  }
  assert.equal(stripe.posts.size, 1)
  const { status, messages } = await client.read(room.guest)
  assert.equal(status.plan?.state, 'blocked')
  assert.ok(status.readOnly)
  assert.equal(messages[0].text, 'Private synthetic history')

  // Only the invoice notification arrives after a late first payment.
  session.payment_status = 'paid'
  sub.status = 'active'
  Object.assign(sub.latest_invoice, {status:'paid', amount_paid:123})
  assert.equal(await webhook(stripe.event('invoice.paid', sub.latest_invoice)), 204)
  assert.ok((await (await send('status', proof)).json()).active)
  assert.equal((await send('claim', proof)).status, 200)
  assert.equal(stripe.posts.size, 1)
})

test('checking an existing checkout reconciles a missed event without another purchase', async t => {
  const { stripe, blocked, send, credentials, client } = await setup(t)
  const room = await blocked()
  await send('signup', room.proof, credentials)
  await send('checkout', room.proof)
  stripe.complete([...stripe.sessions.keys()][0])
  assert.equal((await client.read(room.guest)).status.plan?.state, 'blocked')
  assert.ok((await (await send('status',room.proof)).json()).active)
  assert.equal((await client.read(room.guest)).status.plan?.state, 'blocked')
  assert.equal((await send('claim',room.proof)).status, 200)
  assert.equal(stripe.posts.size, 1)
})

test('an unavailable provider never turns a successful login into an authentication error', async t => {
  const { stripe, blocked, credentials, send } = await setup(t)
  const { proof } = await blocked()
  await send('signup', proof, credentials)
  await send('checkout', proof)
  await send('logout', proof)
  stripe.faults.get = true
  const before = stripe.requests.length
  const login = await send('login', proof, credentials)
  assert.equal(login.status, 200)
  const host = await login.json()
  assert.ok(host.signedIn && host.needsCheck && !host.active)
  assert.equal(stripe.requests.length, before)
  assert.equal((await send('status', proof)).status, 503)
  assert.equal((await send('claim', proof)).status, 400)
  stripe.faults.get = false
  stripe.complete([...stripe.sessions.keys()][0])
  assert.ok((await (await send('status', proof)).json()).active)
  assert.equal((await send('claim', proof)).status, 200)
  assert.equal(stripe.posts.size, 1)
})

test('a failed first start can be retried on the same file without a partial store', async () => {
  const file = join(mkdtempSync(join(tmpdir(),'setup-')), 'subscription.sqlite')
  const { config } = fakeStripe()
  await assert.rejects(subscriptionRoom(file, 0, { ...config, secretKey:'' }))
  await assert.rejects(subscriptionRoom(file, 0, config, {paidSeats:2}))
  const db = new DatabaseSync(file)
  try { assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get(), undefined) }
  finally { db.close() }
  const app = await subscriptionRoom(file, 0, config)
  try { assert.throws(() => new Relay(file), /billing store/) }
  finally { app.server.close(); app.relay.shutdown() }
})

test('repeated status and checkout attempts share a bounded provider budget independent of login', async t => {
  const { stripe, blocked, credentials, send, advance } = await setup(t)
  const { proof } = await blocked()
  await send('signup', proof, credentials)
  await send('checkout', proof)
  const before = stripe.requests.length
  for (let i = 0; i < 20; ++i)
    await send(i % 2 ? 'status' : 'checkout', proof)
  assert.ok(stripe.requests.length - before <= 12)
  assert.equal((await send('status', proof)).status, 429)
  await send('logout', proof)
  assert.equal((await send('login', proof, credentials)).status, 200)
  advance(60_000)
  assert.equal((await send('status', proof)).status, 200)
  assert.equal(stripe.posts.size, 1)
})

test('a missed renewal is checked once for two rooms and retries never move the cleanup deadline', async t => {
  const { stripe, blocked, send, credentials, webhook, now, advance, checkRenewals, client } = await setup(t)
  const first = await blocked(), second = await blocked()
  await send('signup', first.proof, credentials)
  await send('checkout', first.proof)
  const session = [...stripe.sessions.values()][0]
  const sub = stripe.complete(session.id,{until:now()+hour})
  await webhook(stripe.event('checkout.session.completed',session))
  for (const room of [first,second]) assert.equal((await send('claim',room.proof)).status,200)
  const before = stripe.requests.length
  await checkRenewals()
  assert.equal(stripe.requests.length,before)
  advance(hour)
  const item = sub.items.data[0]
  item.current_period_start = now()/1000
  item.current_period_end = (now()+24*hour)/1000
  sub.latest_invoice.lines.data[0].period = {start:item.current_period_start,end:item.current_period_end}
  stripe.faults.get = true
  const deadline = (await client.read(first.guest)).status.plan?.deleteAt
  await Promise.all([checkRenewals(),checkRenewals()])
  assert.equal(stripe.requests.length,before+1)
  assert.equal((await client.read(second.guest)).status.plan?.deleteAt,deadline)
  stripe.faults.get = false
  await checkRenewals()
  assert.equal(stripe.requests.length,before+1)
  advance(15*60_000)
  await checkRenewals()
  assert.equal(stripe.requests.length,before+3)
  advance(hour)
  for (const room of [first,second]) {
    const {status,messages} = await client.read(room.guest)
    assert.equal(status.plan?.state,'active')
    assert.equal(messages[0].text,'Private synthetic history')
  }
  await client.close(first.owner)
  advance(24*hour)
  await checkRenewals()
  assert.equal(stripe.requests.length,before+3)
  for (const room of [first,second]) await assert.rejects(client.read(room.guest),/closed or expired/)
})

async function paidRoom(t: test.TestContext, file?: string) {
  const f = await setup(t,file)
  const room = await f.blocked()
  await f.send('signup', room.proof, f.credentials)
  await f.send('checkout', room.proof)
  const session = [...f.stripe.sessions.values()][0]
  const sub = f.stripe.complete(session.id,{until:f.now()+hour})
  await f.webhook(f.stripe.event('checkout.session.completed',session))
  assert.equal((await f.send('claim',room.proof)).status,200)
  const roll = () => {
    const item = sub.items.data[0]
    item.current_period_start = item.current_period_end
    item.current_period_end += 3600
    sub.latest_invoice.lines.data[0].period = {start:item.current_period_start,end:item.current_period_end}
  }
  return {...f,room,sub,roll,state:async () => (await f.client.read(room.guest)).status.plan}
}

test('an early check preserves the previous paid boundary without granting an extra minute', async t => {
  const f = await paidRoom(t)
  f.advance(hour)
  await f.checkRenewals()
  assert.equal((await f.state())?.state,'lapsed')
  f.roll()
  const invoice = f.sub.latest_invoice
  Object.assign(invoice,{status:'draft', amount_paid:0, attempt_count:0, billing_reason:'subscription_cycle'})
  await f.webhook(f.stripe.event('invoice.created',invoice))
  assert.equal((await f.state())?.state,'active')
})

test('a failed draft renewal still rechecks a recovered payment without its event', async t => {
  const f = await paidRoom(t)
  f.advance(hour)
  f.roll()
  const invoice = f.sub.latest_invoice
  Object.assign(invoice,{status:'draft', amount_paid:0, attempt_count:0, billing_reason:'subscription_cycle'})
  await f.webhook(f.stripe.event('invoice.created',invoice))
  assert.equal((await f.state())?.state,'active')
  f.advance(60_000)
  Object.assign(invoice,{status:'open', attempt_count:1})
  f.sub.status = 'past_due'
  await f.webhook(f.stripe.event('invoice.payment_failed',invoice))
  const paused = await f.state()
  assert.equal(paused?.state,'lapsed')
  Object.assign(invoice,{status:'paid', amount_paid:123})
  f.sub.status = 'active'
  f.advance(15*60_000 - 1)
  await f.checkRenewals()
  assert.equal((await f.state())?.deleteAt,paused?.deleteAt)
  f.advance(1)
  await f.checkRenewals()
  assert.equal((await f.state())?.state,'active')
})

test('the one-minute timer and subsequent cold start both recover without a webhook', async t => {
  t.mock.timers.enable({apis:['setInterval']})
  const file = join(mkdtempSync(join(tmpdir(),'recover-')),'claims.sqlite')
  const f = await paidRoom(t,file)
  const initial = f.stripe.requests.length
  f.advance(hour)
  f.roll()
  t.mock.timers.tick(59_999)
  await new Promise<void>(done => setImmediate(done))
  assert.equal(f.stripe.requests.length,initial)
  t.mock.timers.tick(1)
  await new Promise<void>(done => setImmediate(done))
  assert.equal((await f.state())?.state,'active')
  assert.equal(f.stripe.requests.length,initial+2)
  f.stop()
  f.advance(hour)
  f.roll()
  const app = await subscriptionRoom(file,0,f.stripe.config,{freePosts:1,restoreMs:hour},f.now)
  t.after(() => { app.server.close(); app.server.closeAllConnections(); app.relay.shutdown() })
  await new Promise<void>(done => setImmediate(done))
  const restored = await new Conversation(app.origin).read(f.room.guest)
  assert.equal(restored.status.plan?.state,'active')
  assert.equal(restored.messages[0].text,'Private synthetic history')
  assert.equal(f.stripe.requests.length,initial+4)
})

test('overlapping renewal passes cannot double the four-host budget', async t => {
  const f = await setup(t)
  for (let i=0; i<5; i++) {
    const {proof} = await f.blocked()
    const signup = await f.send('signup',proof,{...f.credentials,username:'Overlap'+i})
    assert.equal(signup.status,200)
    assert.equal((await f.send('checkout',proof)).status,200)
    const session = [...f.stripe.sessions.values()].at(-1)!
    f.stripe.complete(session.id,{until:f.now()+hour})
    await f.webhook(f.stripe.event('checkout.session.completed',session))
    assert.equal((await f.send('claim',proof)).status,200)
  }
  f.advance(hour)
  const before = f.stripe.requests.length
  await Promise.all([f.checkRenewals(),f.checkRenewals()])
  assert.equal(f.stripe.requests.length,before+8)
  await f.checkRenewals()
  assert.equal(f.stripe.requests.length,before+10)
})


function accountPost(origin: string, data: unknown, cookie = '') {
  return fetch(origin + '/account', {
    method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  })
}

const signedOut = { signedIn: false, active: false, rooms: [] }

test('account sessions use the claim cookie and require a same-origin JSON POST', async t => {
  const f = await setup(t)
  const { origin, stripe, credentials } = f
  const status = { action: 'status' }
  const empty = await accountPost(origin, status)
  assert.equal(empty.status, 200)
  assert.equal(empty.headers.get('cache-control'), 'no-store')
  assert.match(empty.headers.get('content-type')!, /^application\/json/)
  assert.deepEqual(await empty.json(), signedOut)

  const { proof } = await f.blocked()
  const signup = await f.send('signup', proof, credentials)
  assert.equal(signup.status, 200)
  const oldCookie = signup.headers.get('set-cookie')!.split(';')[0]
  const withoutProof = await fetch(origin + '/claim', {
    method: 'POST', headers: { Origin: origin, Cookie: oldCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(status)
  })
  assert.equal(withoutProof.status, 400)
  assert.equal((await f.send('checkout', proof)).status, 200)
  stripe.faults.get = true
  const requests = stripe.requests.length

  const login = { action: 'login', ...credentials }
  const invalidHeaders: HeadersInit[] = [
    { 'Content-Type': 'application/json' },
    { Origin: 'https://foreign.invalid', 'Content-Type': 'application/json' },
    { Origin: origin, 'Content-Type': 'text/plain' }
  ]
  for (const headers of invalidHeaders) {
    const denied = await fetch(origin + '/account', { method: 'POST', headers, body: JSON.stringify(login) })
    assert.equal(denied.status, 400)
    assert.equal(denied.headers.get('cache-control'), 'no-store')
    assert.ok(!denied.headers.has('set-cookie'), 'invalid request issued a cookie')
  }
  const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(origin + '/account', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Host: 'foreign.invalid' }
    }, response => {
      response.resume()
      resolve(response.statusCode)
    })
    req.on('error', reject)
    req.end(JSON.stringify(status))
  })
  assert.equal(wrongHost, 400)
  const foreignLogout = await fetch(origin + '/account', {
    method: 'POST', headers: { Origin: 'https://foreign.invalid', Cookie: oldCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'logout' })
  })
  assert.equal(foreignLogout.status, 400)
  assert.equal((await fetch(origin + '/account')).status, 400)
  assert.equal((await fetch(origin + '/account', { method: 'OPTIONS', headers: { Origin: origin } })).status, 400)
  const malformed = await fetch(origin + '/account', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{'
  })
  assert.equal(malformed.status, 400)
  for (const payload of [null, [], { action: 'signup', username: 'UnusedHost', password: randomUUID() },
    { ...login, password: 'x'.repeat(5000) }]) {
    const response = await accountPost(origin, payload)
    assert.equal(response.status, 400)
    assert.ok(!response.headers.has('set-cookie'), 'invalid payload issued a cookie')
  }

  const failed = await accountPost(origin, { ...login, password: randomUUID() }, oldCookie)
  assert.equal(failed.status, 400)
  assert.ok(!failed.headers.has('set-cookie'), 'failed login issued a cookie')
  const unclaimed = { signedIn: true, active: false, rooms: [] }
  assert.deepEqual(await (await accountPost(origin, status, oldCookie)).json(), unclaimed)

  const loggedIn = await accountPost(origin, login, oldCookie)
  assert.equal(loggedIn.status, 200)
  assert.equal(loggedIn.headers.get('cache-control'), 'no-store')
  const setCookie = loggedIn.headers.get('set-cookie')!
  const accountCookie = /^pony_account=[a-f0-9]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=604800$/
  assert.ok(accountCookie.test(setCookie), 'login did not issue a protected account cookie')
  const cookie = setCookie.split(';')[0]
  assert.ok(cookie !== oldCookie, 'login did not rotate the session')
  assert.deepEqual(await loggedIn.json(), unclaimed)
  assert.deepEqual(await (await accountPost(origin, status, oldCookie)).json(), signedOut)

  const loggedOut = await accountPost(origin, { action: 'logout' }, cookie)
  assert.ok(loggedOut.headers.get('set-cookie') === 'pony_account=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    'logout did not clear the account cookie')
  assert.deepEqual(await loggedOut.json(), signedOut)
  assert.deepEqual(await (await accountPost(origin, status, cookie)).json(), signedOut)
  assert.equal(stripe.requests.length, requests)
})

test('account room discovery survives restart, isolates hosts, and omits closed and expired rooms', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'account-rooms-')), 'claims.sqlite')
  const f = await setup(t, file)
  const first = await f.blocked()
  const second = await f.blocked()
  const third = await f.blocked()
  const otherCredentials = { username: 'OtherHost', password: randomUUID() }

  async function activate(send: typeof f.send, proof: Creator, credentials: typeof f.credentials) {
    const signup = await send('signup', proof, credentials)
    assert.equal(signup.status, 200)
    assert.equal((await send('checkout', proof)).status, 200)
    const session = [...f.stripe.sessions.values()].at(-1)!
    f.stripe.complete(session.id, { until: f.now() + 28 * hour })
    assert.equal(await f.webhook(f.stripe.event('checkout.session.completed', session)), 204)
    assert.equal((await send('claim', proof)).status, 200)
    return signup.headers.get('set-cookie')!.split(';')[0]
  }

  const cookie = await activate(f.send, first.proof, f.credentials)
  assert.equal((await f.send('claim', second.proof)).status, 200)
  f.advance(1)
  await f.client.queue(second.owner, 'Second private post')
  await f.client.post(second.owner)
  const otherClaim = f.claimClient()
  const otherCookie = await activate(otherClaim, third.proof, otherCredentials)
  const claimStatus = await (await otherClaim('status', third.proof)).json()
  assert.equal(Object.hasOwn(claimStatus, 'rooms'), false)

  f.stop()
  f.advance(26 * hour)
  const { server, relay, origin } = await subscriptionRoom(file, 0, f.stripe.config,
    { freePosts: 1, claimMs: hour, restoreMs: hour }, f.now)
  t.after(() => { server.close(); server.closeAllConnections(); relay.shutdown() })
  const requests = f.stripe.requests.length

  const status = { action: 'status' }
  const expected = [
    { room: second.proof.room, count: 2, active: true },
    { room: first.proof.room, count: 1, active: true }
  ]
  const persisted = await accountPost(origin, status, cookie)
  assert.equal(persisted.status, 200)
  assert.deepEqual(await persisted.json(), { signedIn: true, active: true, rooms: expected })
  const returned = await accountPost(origin, { action: 'login', ...f.credentials })
  assert.equal(returned.status, 200)
  assert.deepEqual(await returned.json(), { signedIn: true, active: true, rooms: expected })
  const other = await accountPost(origin, { action: 'login', ...otherCredentials }, otherCookie)
  assert.equal(other.status, 200)
  assert.deepEqual(await other.json(), {
    signedIn: true, active: true, rooms: [{ room: third.proof.room, count: 1, active: true }]
  })
  const otherSession = other.headers.get('set-cookie')!.split(';')[0]
  assert.equal((await accountPost(origin, { ...status, room: first.proof.room }, otherSession)).status, 400)
  assert.equal((await accountPost(origin, { ...status, account: f.credentials.username }, otherSession)).status, 400)
  assert.deepEqual(await (await accountPost(origin, status)).json(), signedOut)

  const client = new Conversation(origin)
  await client.close(first.owner)
  assert.deepEqual(await (await accountPost(origin, status, cookie)).json(),
    { signedIn: true, active: true, rooms: [expected[0]] })
  f.advance(2 * hour)
  assert.deepEqual(await (await accountPost(origin, status, cookie)).json(),
    { signedIn: true, active: false, rooms: [{ ...expected[0], active: false }] })
  f.advance(hour)
  assert.deepEqual(await (await accountPost(origin, status, cookie)).json(),
    { signedIn: true, active: false, rooms: [] })
  assert.equal(f.stripe.requests.length, requests)
})

test('the free server has no account endpoint', async t => {
  const relay = new Relay(':memory:')
  const { server, origin } = await openRoom(relay, 0)
  t.after(() => { server.close(); server.closeAllConnections(); relay.shutdown() })
  assert.equal((await accountPost(origin, { action: 'status' })).status, 400)
})
