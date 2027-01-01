// Test process only. IPC keeps the synthetic account password out of argv,
// URLs, logs and the browser's HTTP responses. No live provider requests.
import { DatabaseSync } from 'node:sqlite'
import { Accounts } from './accounts.ts'
import { subscriptionRoom } from './billing.ts'
import { StripeBilling } from './stripe.ts'
import { fakeStripe } from './stripe-fixture.ts'

if (!process.send) throw Error('Start from the web walk')
process.umask(0o077)
process.once('message', async ({ file, time, seed }) => {
  const now = () => time
  const stripe = fakeStripe(now)
  const { server, relay, origin } = await subscriptionRoom(file, 8787, stripe.config, { freePosts: 3 }, now)
  if (seed) {
    const db = new DatabaseSync(file)
    try {
      const accounts = new Accounts(db, now)
      const { account, cookie } = await accounts.authenticate('signup', 'River', seed, 'fixture', false)
      accounts.logout(cookie.split(';')[0], false)
      const billing = new StripeBilling(db, stripe.config, now)
      await billing.checkout(account, origin)
      const session = [...stripe.sessions.values()][0]
      stripe.complete(session.id, { until: time + 72 * 3600000 })
      const event = stripe.event('checkout.session.completed', session)
      await billing.webhook(event.raw, event.signature)
      if (!billing.access(account).active) throw Error('Missing test entitlement')
    } finally { db.close() }
  }
  process.once('disconnect', () => {
    server.close(() => { relay.shutdown() })
    server.closeAllConnections()
  })
  process.send({ origin })
})
