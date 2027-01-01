import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export type StripeConfig = {
  secretKey: string
  webhookSecret: string
  priceId: string
  renewalGraceMs?: number
  /** Trusted test seam. Defaults to fetch against api.stripe.com. */
  transport?: typeof fetch
}

type StripeObject = Record<string, unknown>
type Ledger = {
  account: string
  reference: string
  price: string
  origin: string
  started: number
  session: string | null
  customer: string | null
  subscription: string | null
  paid: number
  renewal: number
  lost: number
}

const apiVersion = '2025-03-31.basil'
const terminal = new Set(['canceled', 'incomplete_expired'])
const queues = new WeakMap<DatabaseSync, Promise<unknown>>()

export class StripePaymentPending extends Error {}
export class StripeWebhookInputError extends Error {}
const malformed = () => new Error('Invalid Stripe billing data')

function object(value: unknown): StripeObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as StripeObject : {}
}

function identifier(value: unknown, prefix: string): string {
  if (typeof value !== 'string' || !value.startsWith(prefix) ||
      !/^[A-Za-z0-9_]{1,200}$/.test(value) || value === prefix) throw malformed()
  return value
}

function epoch(value: unknown): number {
  return typeof value === 'number' && value > 0 && Number.isSafeInteger(value * 1000) &&
    Number.isInteger(value) ? value * 1000 : 0
}

function originOf(input: string): string {
  const url = new URL(input)
  if (url.origin !== input ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw malformed()
  return url.origin
}

/**
 * Construct once for the disposable server's SQLite connection. Pass the authenticated
 * internal account ID and a configured origin, never a room/invite or request Host.
 * Provider failures throw so the caller can retry. Map StripeWebhookInputError to 400
 * and reconciliation failures to a retryable error. Access is a synchronous local
 * read of the last verified entitlement, including any verified, bounded renewal allowance.
 */
export class StripeBilling {
  private db: DatabaseSync
  private config: StripeConfig
  private now: () => number
  private grace: number

  private changed: (account: string) => void

  constructor(db: DatabaseSync, config: StripeConfig, now: () => number = Date.now,
              changed: (account: string) => void = () => {}) {
    this.changed = changed
    if (!/^(sk|rk)_test_[A-Za-z0-9_]+$/.test(config.secretKey) ||
        !/^whsec_[A-Za-z0-9_]+$/.test(config.webhookSecret)) throw malformed()
    identifier(config.priceId, 'price_')
    this.grace = config.renewalGraceMs ?? 2 * 3600_000
    if (!Number.isSafeInteger(this.grace) || this.grace < 0 || this.grace > 86400_000) throw malformed()
    this.db = db
    this.config = { ...config }
    this.now = now
    db.exec(`
      CREATE TABLE IF NOT EXISTS stripe_ledger (
        account TEXT PRIMARY KEY NOT NULL,
        reference TEXT UNIQUE NOT NULL,
        price TEXT NOT NULL,
        origin TEXT NOT NULL,
        started INTEGER NOT NULL,
        session TEXT UNIQUE,
        customer TEXT UNIQUE,
        subscription TEXT UNIQUE,
        paid INTEGER NOT NULL DEFAULT 0,
        renewal INTEGER NOT NULL DEFAULT 0,
        lost INTEGER NOT NULL DEFAULT 0
      ) STRICT
    `)
  }

  access(account: string): {active: boolean, until: number} {
    const row = this.find('account', account)
    if (!row) return { active: false, until: 0 }
    const now = this.now()
    const until = Math.max(row.paid, row.renewal)
    if (row.price === this.config.priceId && until > now) return { active: true, until }
    return { active: false, until: row.lost || Math.min(until, now) }
  }

  hasCheckout(account: string) {
    return !!this.find('account', account)?.session
  }

  // Reconcile an existing purchase only. A browser return is never a payment.
  refresh(account: string) {
    return this.serial(async () => {
      const row = this.find('account', account)
      if (!row?.session) return false
      const { url, replaceable } = await this.reconcileSession(row, row.session)
      return !url && !replaceable && !this.access(account).active
    })
  }

  checkout(account: string, origin: string): Promise<string | null> {
    return this.serial(async () => {
      if (!account) throw malformed()
      const returnOrigin = originOf(origin)
      const price = this.config.priceId
      this.db.prepare(`
        INSERT INTO stripe_ledger (account, reference, price, origin, started)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(account) DO NOTHING
      `).run(account, randomUUID(), price, returnOrigin, this.now())
      let row = this.find('account', account)!
      if (row.price !== price || row.origin !== returnOrigin) throw malformed()
      if (row.session) {
        const { url, replaceable } = await this.reconcileSession(row, row.session)
        if (this.access(account).active) return null
        if (url) return url
        if (!replaceable) throw new StripePaymentPending('Stripe subscription still exists or payment is pending')
        this.db.prepare(`
          UPDATE stripe_ledger SET reference = ?, started = ?, session = NULL, subscription = NULL
          WHERE reference = ?
        `).run(randomUUID(), this.now(), row.reference)
        row = this.find('account', account)!
      }
      // Stripe can drop the idempotency record after 24 hours. Keep the same
      // request across retries and stop if an ambiguous creation ages out.
      if (this.now() - row.started >= 23 * 60 * 60 * 1000) {
        throw new Error('Unresolved Stripe checkout creation')
      }
      const returnUrl = row.origin + '/chat'
      const form = new URLSearchParams({
        mode: 'subscription',
        client_reference_id: row.reference,
        'subscription_data[metadata][pony_reference]': row.reference,
        'payment_method_types[0]': 'card',
        'line_items[0][price]': row.price,
        'line_items[0][quantity]': '1',
        success_url: returnUrl,
        cancel_url: returnUrl,
      })
      if (row.customer) form.set('customer', row.customer)
      const created = await this.request('/checkout/sessions', form, row.reference)
      const id = identifier(created.id, 'cs_test_')
      this.assertSession(row, created, id)
      // The POST response can be Stripe's cached original response. Re-read
      // its state even when the original POST was lost before we saved the ID.
      this.rememberSession(row, id)
      const result = await this.reconcileSession(row, id)
      if (this.access(account).active) return null
      if (result.url) return result.url
      throw new Error('Stripe checkout no longer open')
    })
  }

  async webhook(raw: Buffer, signature: string): Promise<void> {
    let event: StripeObject
    try {
      event = this.verifiedEvent(raw, signature)
    } catch {
      throw new StripeWebhookInputError('Invalid Stripe webhook signature or payload')
    }
    const payload = object(object(event.data).object)
    const type = event.type as string
    return this.serial(async () => {
      if (type.startsWith('checkout.session.')) {
        const id = identifier(payload.id, 'cs_test_')
        const row = this.find('session', id) ??
          (typeof payload.client_reference_id === 'string'
            ? this.find('reference', payload.client_reference_id) : undefined)
        if (row && (!row.session || row.session === id)) await this.reconcileSession(row, id)
        return
      }
      let subscription: unknown
      if (type.startsWith('customer.subscription.')) subscription = payload.id
      if (type.startsWith('invoice.')) {
        const parent = object(payload.parent)
        // Older snapshot endpoint versions used a top-level subscription.
        subscription = parent.type === 'subscription_details'
          ? object(parent.subscription_details).subscription : payload.subscription
      }
      if (subscription === null || subscription === undefined) return
      const id = identifier(subscription, 'sub_')
      const row = this.find('subscription', id)
      if (row && row.customer) await this.reconcileSubscription(row, id, row.customer, true)
    })
  }

  private find(column: 'account' | 'reference' | 'session' | 'subscription', value: string) {
    return this.db.prepare(`SELECT * FROM stripe_ledger WHERE ${column} = ?`).get(value) as Ledger | undefined
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = (queues.get(this.db) ?? Promise.resolve()).then(operation)
    queues.set(this.db, next.catch(() => undefined))
    return next
  }

  private verifiedEvent(raw: Buffer, signature: string): StripeObject {
    const parts = signature.split(',').map(part => part.trim())
    const times = parts.filter(part => part.startsWith('t='))
    const timestamp = times[0]?.slice(2) ?? ''
    if (times.length !== 1 || !/^\d{1,12}$/.test(timestamp) ||
        Math.abs(this.now() - Number(timestamp) * 1000) > 300_000) throw Error('Invalid Stripe signature')
    const expected = createHmac('sha256', this.config.webhookSecret).update(timestamp + '.').update(raw).digest()
    if (!parts.some(part => /^v1=[a-f0-9]{64}$/i.test(part) &&
      timingSafeEqual(expected, Buffer.from(part.slice(3), 'hex')))) throw Error('Invalid Stripe signature')
    let event: StripeObject
    try {
      event = object(JSON.parse(raw.toString('utf8')))
    } catch {
      throw malformed()
    }
    identifier(event.id, 'evt_')
    if (event.object !== 'event' || event.livemode !== false || typeof event.type !== 'string' ||
        event.account != null || event.context != null) throw malformed()
    return event
  }

  private async request(path: string, form?: URLSearchParams, key?: string): Promise<StripeObject> {
    const headers = new Headers({
      Authorization: 'Bearer ' + this.config.secretKey,
      'Stripe-Version': apiVersion,
    })
    if (key) headers.set('Idempotency-Key', key)
    try {
      const response = await (this.config.transport ?? fetch)('https://api.stripe.com/v1' + path, {
        method: form ? 'POST' : 'GET',
        headers,
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) throw malformed()
      return object(await response.json())
    } catch {
      throw new Error('Stripe request failed')
    }
  }

  private assertSession(row: Ledger, session: StripeObject, id: string) {
    if (session.id !== id || session.object !== 'checkout.session' || session.livemode !== false ||
        session.mode !== 'subscription' || session.client_reference_id !== row.reference ||
        (row.customer && row.customer !== session.customer)) {
      this.saveEntitlement(row, 0)
      throw malformed()
    }
  }

  private rememberSession(row: Ledger, id: string) {
    this.db.prepare('UPDATE stripe_ledger SET session = ? WHERE reference = ? AND session IS NULL')
      .run(id, row.reference)
  }

  private async reconcileSession(row: Ledger, id: string): Promise<{url?: string, replaceable?: boolean}> {
    const session = await this.request('/checkout/sessions/' + id)
    this.assertSession(row, session, id)
    this.rememberSession(row, id)
    if (session.status === 'expired' && session.subscription === null && !row.subscription) {
      return { replaceable: true }
    }
    if (session.status === 'open' && session.subscription === null && !row.subscription &&
        epoch(session.expires_at) > this.now() && typeof session.url === 'string') {
      const url = new URL(session.url)
      const isStripe = url.origin === 'https://checkout.stripe.com'
      const isFixture = this.config.transport && url.origin === row.origin
      if ((!isStripe && !isFixture) || url.username || url.password) throw malformed()
      return { url: url.href }
    }
    if (session.status !== 'complete' || typeof session.subscription !== 'string') {
      this.saveEntitlement(row, 0)
      return {}
    }
    const subscription = identifier(session.subscription, 'sub_')
    const customer = identifier(session.customer, 'cus_')
    if (row.subscription && row.subscription !== subscription) {
      this.saveEntitlement(row, 0)
      throw malformed()
    }
    const replaceable = await this.reconcileSubscription(row, subscription, customer, session.payment_status === 'paid')
    return { replaceable }
  }

  private async reconcileSubscription(row: Ledger, id: string, customer: string, checkoutPaid: boolean) {
    const sub = await this.request('/subscriptions/' + id + '?expand%5B%5D=latest_invoice')
    const itemList = object(sub.items)
    const items = Array.isArray(itemList.data) ? itemList.data : []
    const item = object(items[0])
    if (sub.id !== id || sub.object !== 'subscription' || sub.livemode !== false ||
        sub.customer !== customer || object(sub.metadata).pony_reference !== row.reference ||
        row.price !== this.config.priceId || items.length !== 1 || itemList.has_more !== false ||
        item.quantity !== 1 || object(item.price).id !== row.price) {
      this.saveEntitlement(row, 0)
      throw malformed()
    }
    if (checkoutPaid) {
      this.db.prepare('UPDATE stripe_ledger SET subscription = ?, customer = ? WHERE reference = ?')
        .run(id, customer, row.reference)
    }
    const start = epoch(item.current_period_start)
    const end = epoch(item.current_period_end)
    const cancelAt = epoch(sub.cancel_at)
    const cutoff = cancelAt ? Math.min(cancelAt, end) : end
    const invoice = object(sub.latest_invoice)
    const invoiceParent = object(invoice.parent)
    const invoiceLines = object(invoice.lines)
    const lines = Array.isArray(invoiceLines.data) ? invoiceLines.data : []
    const covered = lines.some(value => {
      const line = object(value)
      const parent = object(line.parent)
      const details = object(parent.subscription_item_details)
      const period = object(line.period)
      return parent.type === 'subscription_item_details' && details.proration === false &&
        typeof item.id === 'string' && details.subscription_item === item.id &&
        epoch(period.start) === start && epoch(period.end) >= end
    })
    const now = this.now()
    const running = checkoutPaid && sub.status === 'active' && sub.pause_collection === null
    // Stripe can still show the last paid item just after its cutoff. Its
    // expired boundary grants no access, but identifies the contiguous draft
    // when the new period arrives. Only preserve an already verified boundary.
    if (running && row.subscription === id && row.paid === end && end > 0 &&
        !cancelAt && end <= now && row.renewal <= now) return false
    const current = running &&
      start > 0 && cutoff > now && cutoff > start && covered &&
      invoice.object === 'invoice' && invoice.livemode === false && invoice.customer === customer &&
      invoiceParent.type === 'subscription_details' && object(invoiceParent.subscription_details).subscription === id
    // Do not acknowledge a future paid period as a successful reconciliation.
    if (current && start > now + 5000) throw malformed()
    const paid = current && invoice.status === 'paid' && typeof invoice.amount_paid === 'number' &&
      Number.isSafeInteger(invoice.amount_paid) && invoice.amount_paid > 0
    // A draft at renewal can take an hour to finalize. Only a contiguous
    // previously paid subscription qualifies. Replays never move the anchor.
    const renewing = current && row.subscription === id && row.paid === start &&
      (invoice.status === 'draft' || invoice.status === 'open') && invoice.attempt_count === 0 &&
      invoice.amount_paid === 0 && invoice.collection_method === 'charge_automatically' &&
      invoice.billing_reason === 'subscription_cycle'
    const renewal = renewing ? Math.min(cutoff, row.paid + this.grace) : 0
    this.saveEntitlement(row, paid ? cutoff : renewal > now ? row.paid : 0,
      epoch(sub.ended_at), renewal > now ? renewal : 0)
    return typeof sub.status === 'string' && terminal.has(sub.status)
  }

  private saveEntitlement(row: Ledger, paid: number, ended = 0, renewal = 0) {
    const through = Math.max(row.paid, row.renewal)
    const lost = paid ? 0 : row.lost || (through ? Math.min(through, this.now(), ended || Infinity) : 0)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = this.db.prepare('UPDATE stripe_ledger SET paid = ?, lost = ?, renewal = ? WHERE reference = ?')
        .run(paid, lost, renewal, row.reference)
      if (result.changes) this.changed(row.account)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
