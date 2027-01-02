import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { StripeBilling } from './stripe.ts'
import { fakeStripe } from './stripe-fixture.ts'

const origin = 'https://pony.example'
const start = 1_798_804_800_000

function setup() {
  let timestamp = start
  const now = () => timestamp
  const advance = (ms: number) => { timestamp += ms }
  const fixture = fakeStripe(now)
  const db = new DatabaseSync(':memory:')
  const billing = new StripeBilling(db, fixture.config, now)
  const send = (event: ReturnType<typeof fixture.event>) => billing.webhook(event.raw, event.signature)
  const paid = async (account = 'alice') => {
    await billing.checkout(account, origin)
    const id = [...fixture.sessions.keys()].at(-1)!
    const sub = fixture.complete(id)
    const session = fixture.sessions.get(id)!
    await send(fixture.event('checkout.session.completed', session))
    return { sub, session }
  }
  return { now, advance, fixture, db, billing, send, paid }
}

test('concurrent checkout shares one session and sends only opaque references and clean return URLs', async () => {
  const { billing, fixture, db, now } = setup()
  const links = await Promise.all(Array.from({ length: 8 }, () => billing.checkout('alice', origin)))
  assert.equal(new Set(links).size, 1)
  assert.equal(fixture.posts.size, 1)
  const [{ request }] = [...fixture.posts.values()]
  assert.equal(request.get('client_reference_id'), request.get('subscription_data[metadata][pony_reference]'))
  assert.match(request.get('client_reference_id')!, /^[\da-f-]{36}$/)
  assert.equal(request.get('mode'), 'subscription')
  assert.equal(request.get('line_items[0][price]'), fixture.config.priceId)
  assert.equal(request.get('success_url'), origin + '/chat')
  assert.equal(request.get('cancel_url'), origin + '/chat')
  assert.equal(request.toString().includes('alice'), false)
  assert.deepEqual(billing.access('alice'), { active: false, until: 0 })
  assert.equal(await new StripeBilling(db, fixture.config, now).checkout('alice', origin), links[0])
  await assert.rejects(billing.checkout('alice', origin + '/room?invite=private'))
})

test('paid checkout, replay, account isolation, reopening the ledger and finite expiry', async () => {
  const { billing, fixture, db, now, advance, send, paid } = setup()
  const { session } = await paid()
  const event = fixture.event('checkout.session.completed', session)
  await send(event)
  await send(event)
  assert.deepEqual(billing.access('alice'), { active: true, until: start + 60_000 })
  assert.deepEqual(new StripeBilling(db, fixture.config, now).access('alice'), billing.access('alice'))
  assert.deepEqual(billing.access('bob'), { active: false, until: 0 })
  assert.equal(await billing.checkout('alice', origin), null)
  assert.equal(fixture.posts.size, 1)
  advance(60_000)
  assert.deepEqual(billing.access('alice'), { active: false, until: start + 60_000 })
})

test('renewal, failed payment, delayed delivery, restore and cancellation use current provider state', async () => {
  const { billing, fixture, send, paid, advance, now } = setup()
  const { sub } = await paid()
  const delayedSuccess = fixture.event('invoice.paid', sub.latest_invoice, { created: 1 })
  advance(60_000)
  const item = sub.items.data[0]
  item.current_period_start = now() / 1000
  item.current_period_end = (now() + 90_000) / 1000
  sub.latest_invoice.lines.data[0].period = { start: item.current_period_start, end: item.current_period_end }
  sub.status = 'past_due'
  sub.latest_invoice.status = 'open'
  sub.latest_invoice.amount_paid = 0
  const delayedFailure = fixture.event('invoice.payment_failed', sub.latest_invoice, { created: 2 })
  await send(delayedFailure)
  await billing.webhook(delayedSuccess.raw, fixture.sign(delayedSuccess.raw))
  assert.deepEqual(billing.access('alice'), { active: false, until: start + 60_000 })
  await assert.rejects(billing.checkout('alice', origin), /still exists/)
  sub.status = 'active'
  sub.latest_invoice.status = 'paid'
  sub.latest_invoice.amount_paid = 123
  await billing.webhook(delayedFailure.raw, fixture.sign(delayedFailure.raw))
  assert.deepEqual(billing.access('alice'), { active: true, until: start + 150_000 })
  sub.cancel_at = (now() + 15_000) / 1000
  await send(fixture.event('customer.subscription.updated', sub))
  assert.deepEqual(billing.access('alice'), { active: true, until: start + 75_000 })
  advance(20_000)
  sub.status = 'canceled'
  sub.ended_at = sub.cancel_at
  await send(fixture.event('customer.subscription.deleted', sub))
  assert.deepEqual(billing.access('alice'), { active: false, until: start + 75_000 })
  await billing.checkout('alice', origin)
  const replacement = fixture.complete('cs_test_2')
  assert.equal(replacement.customer, sub.customer)
  await send(fixture.event('checkout.session.completed', fixture.sessions.get('cs_test_2')!))
  await send(fixture.event('customer.subscription.deleted', sub))
  assert.equal(billing.access('alice').active, true)
})

test('failed or unpaid checkout gives no access and blocks replacement until resolved', async () => {
  const { billing, fixture, send } = setup()
  const original = await billing.checkout('alice', origin)
  assert.equal(await billing.checkout('alice', origin), original)
  const sub = fixture.complete('cs_test_1', { paid: false })
  const session = fixture.sessions.get('cs_test_1')!
  await send(fixture.event('checkout.session.async_payment_failed', session))
  assert.deepEqual(billing.access('alice'), { active: false, until: 0 })
  await assert.rejects(billing.checkout('alice', origin), /still exists/)
  sub.status = 'incomplete_expired'
  assert.notEqual(await billing.checkout('alice', origin), original)
  await send(fixture.event('checkout.session.completed', session))
  assert.deepEqual(billing.access('alice'), { active: false, until: 0 })
})

test('confirmed expiration permits one replacement under concurrent retry', async () => {
  const { billing, fixture } = setup()
  const first = await billing.checkout('alice', origin)
  fixture.sessions.get('cs_test_1')!.status = 'expired'
  const [left, right] = await Promise.all([billing.checkout('alice', origin), billing.checkout('alice', origin)])
  assert.equal(left, right)
  assert.notEqual(left, first)
  assert.equal(fixture.posts.size, 2)
})

test('lost POST response recovers the same current session and aborted GET is retryable', async () => {
  const { billing, fixture, send } = setup()
  fixture.faults.loseCreateResponse = true
  await assert.rejects(billing.checkout('alice', origin), /request failed/)
  fixture.complete('cs_test_1')
  fixture.faults.get = true
  const event = fixture.event('checkout.session.completed', fixture.sessions.get('cs_test_1')!)
  await assert.rejects(send(event), /request failed/)
  assert.deepEqual(billing.access('alice'), { active: false, until: 0 })
  fixture.faults.get = false
  assert.equal(await billing.checkout('alice', origin), null)
  await send(event)
  assert.equal(fixture.posts.size, 1)
})

test('a signed checkout event can recover a session after the POST response was lost', async () => {
  const { billing, fixture, send } = setup()
  fixture.faults.loseCreateResponse = true
  await assert.rejects(billing.checkout('alice', origin))
  fixture.complete('cs_test_1')
  await send(fixture.event('checkout.session.completed', fixture.sessions.get('cs_test_1')!))
  assert.equal(billing.access('alice').active, true)
  assert.equal(fixture.posts.size, 1)
})

test('aged ambiguous POST fails closed instead of issuing another checkout', async () => {
  const { billing, fixture, advance } = setup()
  fixture.faults.loseCreateResponse = true
  await assert.rejects(billing.checkout('alice', origin))
  advance(24 * 60 * 60 * 1000)
  await assert.rejects(billing.checkout('alice', origin), /Unresolved/)
  assert.equal(fixture.posts.size, 1)
})

test('rejects live mode, wrong signature, raw-body change, stale and future signatures without fetching', async () => {
  const { db, billing, fixture, send, now } = setup()
  assert.throws(() => new StripeBilling(db, { ...fixture.config, secretKey: 'sk_live_fixture' }))
  await billing.checkout('alice', origin)
  fixture.complete('cs_test_1')
  const session = fixture.sessions.get('cs_test_1')!
  const event = fixture.event('checkout.session.completed', session)
  const count = fixture.requests.length
  await assert.rejects(billing.webhook(event.raw, 'bad'), /signature/)
  await assert.rejects(billing.webhook(Buffer.concat([event.raw, Buffer.from(' ')]), event.signature), /signature/)
  for (const offset of [-301, 301]) {
    await assert.rejects(billing.webhook(event.raw, fixture.sign(event.raw, now() / 1000 + offset)), /signature/)
  }
  await assert.rejects(send(fixture.event('checkout.session.completed', session, { livemode: true })))
  assert.equal(fixture.requests.length, count)
  assert.deepEqual(billing.access('alice'), { active: false, until: 0 })
})

test('customer, price and account reference mismatches revoke a previously verified entitlement', async () => {
  for (const mismatch of ['customer', 'price', 'reference']) {
    const { billing, fixture, send, paid, advance, now } = setup()
    const { sub } = await paid()
    advance(1000)
    if (mismatch === 'customer') sub.customer = 'cus_other'
    if (mismatch === 'price') sub.items.data[0].price.id = 'price_other'
    if (mismatch === 'reference') sub.metadata.pony_reference = 'other'
    await assert.rejects(send(fixture.event('customer.subscription.updated', sub)))
    assert.deepEqual(billing.access('alice'), { active: false, until: now() })
  }
})

test('active without positive payment or coverage for the current period grants no access', async () => {
  for (const mismatch of ['amount', 'period', 'invoice customer', 'invoice subscription']) {
    const { billing, fixture, send } = setup()
    await billing.checkout('alice', origin)
    const sub = fixture.complete('cs_test_1')
    if (mismatch === 'amount') sub.latest_invoice.amount_paid = 0
    if (mismatch === 'period') sub.latest_invoice.lines.data[0].period.end--
    if (mismatch === 'invoice customer') sub.latest_invoice.customer = 'cus_other'
    if (mismatch === 'invoice subscription') sub.latest_invoice.parent.subscription_details.subscription = 'sub_other'
    await send(fixture.event('checkout.session.completed', fixture.sessions.get('cs_test_1')!))
    assert.deepEqual(billing.access('alice'), { active: false, until: 0 })
  }
})

test('an in-progress renewal bridges only the previous paid period and never slides on replay', async () => {
  const { billing, fixture, send, paid, advance, now } = setup()
  const { sub } = await paid()
  advance(60_000)
  const anchor = now()
  const item = sub.items.data[0]
  item.current_period_start = anchor/1000
  item.current_period_end = anchor/1000 + 86400
  const invoice = sub.latest_invoice
  invoice.lines.data[0].period = {start:item.current_period_start, end:item.current_period_end}
  Object.assign(invoice, {status:'draft', amount_paid:0, billing_reason:'subscription_cycle', attempt_count:0})
  await send(fixture.event('invoice.created', invoice))
  const cutoff = anchor + 2*3600_000
  assert.deepEqual(billing.access('alice'), {active:true, until:cutoff})
  advance(3600_000)
  invoice.status = 'open'
  await send(fixture.event('invoice.finalized', invoice))
  assert.deepEqual(billing.access('alice'), {active:true, until:cutoff})
  advance(3600_000)
  await send(fixture.event('invoice.created', invoice))
  assert.deepEqual(billing.access('alice'), {active:false, until:cutoff})
})

test('no renewal allowance on first purchase, a failed attempt, cancellation or a gap', async () => {
  for (const condition of ['first', 'failed', 'cancel', 'gap', 'manual', 'wrong invoice']) {
    const { billing, fixture, send, paid, advance, now } = setup()
    const { sub, session } = condition === 'first' ? await (async () => {
      await billing.checkout('alice', origin)
      return { sub:fixture.complete('cs_test_1'), session:fixture.sessions.get('cs_test_1')! }
    })() : await paid()
    if (condition !== 'first') advance(60_000)
    const item = sub.items.data[0]
    item.current_period_start = now()/1000 - Number(condition === 'gap')
    item.current_period_end = now()/1000 + 86400
    const invoice = sub.latest_invoice
    invoice.lines.data[0].period = {start:item.current_period_start, end:item.current_period_end}
    Object.assign(invoice, {status:'open', amount_paid:0, billing_reason:'subscription_cycle', attempt_count:Number(condition === 'failed')})
    if (condition === 'cancel') sub.status = 'canceled'
    if (condition === 'manual') invoice.collection_method = 'send_invoice'
    if (condition === 'wrong invoice') invoice.billing_reason = 'subscription_update'
    await send(fixture.event('checkout.session.completed', session))
    assert.equal(billing.access('alice').active, false, condition)
  }
})

test('a verified payment a few seconds ahead is accepted, a future period is retryable', async () => {
  const { billing, fixture, send, advance } = setup()
  await billing.checkout('alice', origin)
  advance(10_000)
  fixture.complete('cs_test_1')
  const event = fixture.event('checkout.session.completed', fixture.sessions.get('cs_test_1'))
  advance(-10_000)
  await assert.rejects(send(event))
  assert.equal(billing.access('alice').active, false)
  advance(8_000)
  await send(event)
  assert.equal(billing.access('alice').active, true)
})

test('an active subscription needs both a paid session and a paid invoice', async () => {
  for (const missing of ['session', 'invoice']) {
    const { billing, fixture, send } = setup()
    await billing.checkout('alice', origin)
    const sub = fixture.complete('cs_test_1')
    const session = fixture.sessions.get('cs_test_1')!
    // Isolate each status from all the other positive payment signals.
    if (missing === 'session') session.payment_status = 'unpaid'
    else sub.latest_invoice.status = 'open'
    await send(fixture.event('checkout.session.completed', session))
    await send(fixture.event('invoice.paid', sub.latest_invoice))
    assert.equal(billing.access('alice').active, false, missing)
    assert.equal(await billing.refresh('alice'), true, missing)
    assert.equal(billing.access('alice').active, false, missing)
    assert.equal(fixture.posts.size, 1)
  }
})
