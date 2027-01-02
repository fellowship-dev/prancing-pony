import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage } from 'node:http'
import { Accounts } from './accounts.ts'
import { StripeBilling, StripePaymentPending, StripeWebhookInputError, type StripeConfig } from './stripe.ts'
import { RoomPlans, type rehearsal } from './room-plans.ts'
import { Relay } from './relay.ts'
import { openRoom } from './serve.ts'
import type { ExtraRoute, PrivateHost } from './fixture.ts'

async function body(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Error('request too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Separate entry point and store. The public and default free servers have no
// account or billing routes. The checkout fixture is only imported by tests.
export async function subscriptionRoom(
  file: string, at: number | PrivateHost, config: StripeConfig,
  limits: Partial<typeof rehearsal> = {}, now = Date.now
) {
  let accounts: Accounts
  let billing: StripeBilling
  let plans: RoomPlans
  const relay = new Relay(file, now, db => {
    accounts = new Accounts(db, now)
    billing = new StripeBilling(db, config, now, account => plans.changed(account, now()))
    plans = new RoomPlans(db, account => billing.access(account), limits)
    return plans
  })
  const route: ExtraRoute = async (req, res, origin) => {
    if (req.method !== 'POST') return false
    if (req.url === '/stripe/webhook') {
      const signature = req.headers['stripe-signature']
      if (typeof signature !== 'string') throw Error('denied')
      const raw = await body(req, 256 * 1024)
      try {
        await billing.webhook(raw, signature)
        res.writeHead(204).end()
      } catch (error) {
        res.writeHead(error instanceof StripeWebhookInputError ? 400 : 503).end()
      }
      return true
    }
    if (req.url !== '/claim' && req.url !== '/account') return false
    const source = req.socket.remoteAddress
    if (!source || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
      throw Error('denied')
    const input = JSON.parse((await body(req, 4096)).toString())
    const { action, username, password } = input
    const cookie = req.headers.cookie ?? ''
    const secure = origin.startsWith('https:')
    if (req.url === '/account') {
      if (Object.keys(input).some(key => key !== 'action' && key !== 'username' && key !== 'password'))
        throw Error('denied')
      let account: string | undefined
      if (action === 'status') {
        account = accounts.current(cookie)
      } else if (action === 'login') {
        const auth = await accounts.authenticate(action, username, password, source, secure, cookie)
        account = auth.account
        res.setHeader('Set-Cookie', auth.cookie)
      } else if (action === 'logout') {
        res.setHeader('Set-Cookie', accounts.logout(cookie, secure))
      } else throw Error('denied')
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({
        signedIn: !!account,
        active: !!account && billing.access(account).active,
        rooms: account ? plans.claimedRooms(account, now()) : []
      }))
      return true
    }
    const { proof, seat } = input
    let account = accounts.current(cookie)
    let paymentPending = false
    let url: string | null = null
    if (action === 'handoff') {
      relay.handoff(proof, seat)
      res.writeHead(204).end()
      return true
    }
    if (action === 'logout') {
      res.setHeader('Set-Cookie', accounts.logout(cookie, secure))
      account = undefined
    } else if (action === 'signup' || action === 'login') {
      relay.authorize(proof)
      const auth = await accounts.authenticate(action, username, password, source, secure, cookie)
      account = auth.account
      res.setHeader('Set-Cookie', auth.cookie)
    } else if (action === 'status') {
      relay.authorize(proof)
    } else if (action === 'claim' || action === 'checkout') {
      if (!account) throw Error('denied')
      relay.authorize(proof, account, action === 'claim')
    } else throw Error('denied')
    const inactive = !!account && !billing.access(account).active
    const needsCheck = !!account && inactive && billing.hasCheckout(account)
    if (account && (action === 'checkout' && inactive || action === 'status' && needsCheck)) {
      if (!accounts.allowBilling(account, source)) {
        res.writeHead(429, { 'Retry-After': '60' }).end()
        return true
      }
      try {
        if (action === 'status') paymentPending = await billing.refresh(account)
        else url = await billing.checkout(account, origin)
      } catch (error) {
        if (!(error instanceof StripePaymentPending)) {
          res.writeHead(503).end()
          return true
        }
        paymentPending = true
      }
      if (url) relay.authorize(proof, account)
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      signedIn: !!account, active: !!account && billing.access(account).active,
      claimed: action === 'claim', paymentPending, needsCheck: action === 'login' && needsCheck, ...(url && { url })
    }))
    return true
  }
  try {
    const room = await openRoom(relay, at, route)
    let checking = false
    const checkRenewals = async () => {
      if (checking || !room.server.listening) return
      checking = true
      try {
        for (const account of plans.renewalsDue(now())) {
          if (!room.server.listening) break
          try { await billing.refresh(account) }
          catch { console.error('Renewal check failed. Access stays paused until verification.') }
        }
      } finally { checking = false }
    }
    const run = () => { void checkRenewals().catch(() => console.error('Could not check due renewals.')) }
    const timer = setInterval(run, 60_000).unref()
    room.server.once('close', () => clearInterval(timer))
    run()
    return { relay, ...room, checkRenewals }
  } catch (error) { relay.shutdown(); throw error }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.umask(0o077)
  const { origin } = await subscriptionRoom('subscription-proof.sqlite', 8787, {
    secretKey: process.env.STRIPE_TEST_SECRET ?? '',
    priceId: process.env.STRIPE_TEST_PRICE ?? '',
    webhookSecret: process.env.STRIPE_TEST_WEBHOOK ?? ''
  })
  console.log('Private subscription rehearsal at ' + origin)
}
