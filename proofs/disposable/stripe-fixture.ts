import { createHmac, randomUUID } from 'node:crypto'
import type { StripeConfig } from './stripe.ts'

export type FakeSession = {
  id: string
  object: 'checkout.session'
  livemode: false
  mode: string | null
  client_reference_id: string | null
  status: 'open' | 'complete' | 'expired'
  payment_status: 'paid' | 'unpaid'
  subscription: string | null
  customer: string | null
  expires_at: number
  url: string | null
}

type FakeSubscription = ReturnType<typeof makeSubscription>

function makeSubscription(session: FakeSession, price: string, start: number, end: number) {
  const id = 'sub_' + session.id.slice('cs_test_'.length)
  const customer = session.customer ?? 'cus_' + session.id.slice('cs_test_'.length)
  const item = 'si_' + session.id.slice('cs_test_'.length)
  return {
    id, object: 'subscription', livemode: false, customer, status: 'active',
    metadata: { pony_reference: session.client_reference_id },
    pause_collection: null, cancel_at: null as number | null, ended_at: null as number | null,
    items: { has_more: false, data: [{
      id: item, quantity: 1, price: { id: price }, current_period_start: start, current_period_end: end,
    }] },
    latest_invoice: {
      id: 'in_' + session.id.slice('cs_test_'.length), object: 'invoice', livemode: false, customer,
      attempt_count: 1, billing_reason: 'subscription_create', collection_method: 'charge_automatically',
      status: 'paid', amount_paid: 123, parent: { type: 'subscription_details', subscription_details: { subscription: id } },
      lines: { data: [{
        parent: { type: 'subscription_item_details', subscription_item_details: { subscription_item: item, proration: false } },
        period: { start, end },
      }] },
    },
  }
}

/**
 * In-memory Stripe HTTP fixture. Pass config and the same clock to StripeBilling.
 * Give checkoutUrl a browser-only local page if needed. Extract the session ID from
 * its URL, call complete(), then POST a signed event() body with Stripe-Signature.
 * Mutate the returned subscription or session to model current provider state.
 */
export function fakeStripe(
  now: () => number = Date.now,
  checkoutUrl: (id: string, returnUrl: string) => string = id => 'https://checkout.stripe.com/c/pay/' + id,
) {
  const sessions = new Map<string, FakeSession>()
  const subscriptions = new Map<string, FakeSubscription>()
  const posts = new Map<string, { request: URLSearchParams, response: FakeSession }>()
  const requests: string[] = []
  const faults = { get: false, loseCreateResponse: false }
  const config: StripeConfig = {
    secretKey: 'sk_test_fixture',
    webhookSecret: 'whsec_fixture',
    priceId: 'price_fixture',
    transport: async (input, init) => {
      const url = new URL(String(input))
      if (url.origin !== 'https://api.stripe.com') throw Error('Unexpected Stripe fixture target')
      const path = url.pathname
      requests.push(path)
      if (path === '/v1/checkout/sessions' && init?.method === 'POST' && init.body instanceof URLSearchParams) {
        const key = new Headers(init.headers).get('Idempotency-Key')
        if (!key) return new Response(null, { status: 400 })
        const request = init.body
        const previous = posts.get(key)
        if (previous) {
          return previous.request.toString() === request.toString()
            ? Response.json(previous.response) : new Response(null, { status: 409 })
        }
        const id = 'cs_test_' + (posts.size + 1)
        const session: FakeSession = {
          id, object: 'checkout.session', livemode: false, mode: request.get('mode'),
          client_reference_id: request.get('client_reference_id'), status: 'open',
          payment_status: 'unpaid', customer: request.get('customer'), subscription: null,
          expires_at: Math.floor(now() / 1000) + 86_400,
          url: checkoutUrl(id, request.get('success_url') ?? ''),
        }
        sessions.set(id, session)
        posts.set(key, { request: new URLSearchParams(request), response: { ...session } })
        if (faults.loseCreateResponse) throw Error('Synthetic lost response')
        return Response.json(session)
      }
      if (faults.get) return new Response(null, { status: 503 })
      const id = path.split('/').at(-1) ?? ''
      const value = sessions.get(id) ?? subscriptions.get(id)
      return value ? Response.json(value) : new Response(null, { status: 404 })
    },
  }

  function complete(id: string, options: { paid?: boolean, until?: number } = {}) {
    const session = sessions.get(id)
    if (!session || session.status !== 'open') throw Error('Missing or closed synthetic session')
    const start = Math.floor(now() / 1000)
    const sub = makeSubscription(session, config.priceId, start, Math.floor((options.until ?? now() + 60_000) / 1000))
    if (options.paid === false) {
      sub.status = 'incomplete'
      sub.latest_invoice.status = 'open'
      sub.latest_invoice.amount_paid = 0
    }
    subscriptions.set(sub.id, sub)
    Object.assign(session, {
      status: 'complete', payment_status: options.paid === false ? 'unpaid' : 'paid',
      customer: sub.customer, subscription: sub.id, url: null,
    })
    return sub
  }

  function sign(raw: Buffer, timestamp = Math.floor(now() / 1000)) {
    const digest = createHmac('sha256', config.webhookSecret).update(timestamp + '.').update(raw).digest('hex')
    return 't=' + timestamp + ',v1=' + digest
  }

  function event(type: string, object: unknown, options: { created?: number, livemode?: boolean } = {}) {
    const raw = Buffer.from(JSON.stringify({
      object: 'event', id: 'evt_' + randomUUID().replaceAll('-', ''),
      created: options.created ?? Math.floor(now() / 1000), livemode: options.livemode ?? false,
      type, data: { object },
    }))
    return { raw, signature: sign(raw) }
  }

  return { config, sessions, subscriptions, posts, requests, faults, complete, sign, event }
}
