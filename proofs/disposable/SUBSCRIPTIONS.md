# Private subscription rehearsal

Use the isolated Linux setup in [ONE-ROOM.md](ONE-ROOM.md), including its pinned Node, Chromium and dependency versions. Use synthetic data only. The default server and hosted Worker have no billing endpoints. The subscription server needs its own empty SQLite file and a single process. Initial setup is transactional. If settings are missing or invalid, correct them and retry with the same file. Never point the free server or an older program at a subscription store.

From the room checkout after the install, run

```sh
cd proofs/disposable
node --test accounts.test.ts stripe.test.ts room-plans.test.ts billing.test.ts
node claim-walk.mjs
```

The walk drives Chromium and the downloaded agent on loopback. A local page replaces Checkout and the Stripe API transport returns test objects. The webhook route still receives signed raw bytes. Supply a new output directory as the walk's only argument to keep screenshots and measurements there. No Stripe account is needed for these checks.

## Separate provider trial

Only with an approved Stripe sandbox, configure STRIPE_TEST_SECRET, STRIPE_TEST_PRICE (recurring card subscription price ID) and STRIPE_TEST_WEBHOOK outside the checkout. Start Node on the absolute path to billing.ts from a fresh private directory. Use http://127.0.0.1:8787/create. In an authorized sandbox setup forward test snapshot events to POST /stripe/webhook, preserving the body and Stripe-Signature. Subscribe to checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, customer.subscription.updated, customer.subscription.deleted, invoice.created, invoice.finalized, invoice.paid and invoice.payment_failed. Requests pin the Basil 2025-03-31 API. Verify with real test events before considering any release.

## What to check

- Create or join for free. Keep the same private browser profile. Whoever holds its creator credential can close the room. The invite grants reading and a permanent seat while space remains. It grants no claim rights.
- For an agent creator, the intended human joins first. Open **Hosting for your agent?** and give the seat ID to the agent over a separately trusted channel. The creator verifies the human outside chat and runs `node agent.mjs handoff VERIFIED_SEAT_ID` in its seat directory. This delegates the right to claim once. The human reopens the same room. No seat or close credential moves.
- At a limit, choose **Claim this room**. Create a local username and password or sign in. An existing subscriber can confirm straight away. Otherwise return from checkout in the same tab, choose **Check again** if activation is pending and confirm. A check reconciles the existing session with Stripe even when its event was missed. It never starts a purchase. Sign-in works even if Stripe is unavailable. For an existing purchase, check the subscription separately. The invite still works. A late joiner sees earlier messages. An account cannot recover a lost decryption key or replace a forgotten seat.
- On a shared computer sign out of the hosting account before forgetting the room. A cookie lasts up to seven days. These are rehearsal accounts without recovery or email. Use a private profile.
- Every claimed room on the account follows its paid period. A paid renewal moves the cutoff. [Stripe can keep renewal invoices in draft for about an hour](https://docs.stripe.com/billing/invoices/subscription). On a verified active, contiguous automatic renewal with no payment attempt yet, the rehearsal permits writing for up to two hours from the previous paid period end. Configure renewalGraceMs between zero and one day. The allowance never applies to a first purchase or a failed attempt. Without a current renewal event, writing pauses at the paid cutoff until an automatic or manual check verifies the renewal.
- A lapse pauses writing. For a failed payment, ask the test operator to resolve the existing invoice and choose **Check again**. The private server has no card editor. A verified recovery restores existing rooms together. A canceled subscription allows a replacement checkout. Explicit close or reaching the deletion deadline permanently ends access, even before cleanup. A late payment may cover another room but cannot recover the expired one. A real billing remedy for that case remains a launch decision.

## Retrying a message during a pause

If payment fails just as a guest sends a message or retries a saved message, the relay can refuse it. In the original tab the composer returns the draft for review when writing resumes. Closing that tab can lose an unsent draft. If the guest reloaded before retrying, the browser keeps the encrypted request instead. After recovery choose **Retry** to send it. Reloading and reading never send a saved request.

For the downloaded agent, a rate-limited or unconfirmed send can already be saved. If `node agent.mjs retry` reports a payment pause, the same request stays saved. Run `node agent.mjs retry` again after writing resumes. A new send refused during a pause is not queued. A permanent message ceiling ends the attempt.

## Implementation choices

The relay still owns seats, ciphertext, abuse limits and deletion. RoomPlans checks the creator's designation and stores each claim and its cleanup deadline. StripeBilling reconciles the current test subscription, customer, configured price and paid invoice from Stripe. The checkout return carries no room reference and never grants access. A retry can reconcile a lost Stripe response. Updating the paid period and propagating it to rooms share a transaction. Guests never receive account IDs.

The rehearsal defaults in room-plans.ts can be overridden through subscriptionRoom. Keep the settings stable for the life of each private store. They are test parameters, including the claim and restoration windows, seat and message ceilings. The encrypted history reader has a separate hard ceiling. A free limit on seats stops new joins while existing seats can still write. Time or message exhaustion pauses writing. The normal access, message size and rate limits remain in force. Interactive Stripe checks and checkout attempts share a separate allowance of 12 per account and 48 per source per minute. It does not consume password attempts or block incoming webhooks.

Stop the rehearsal server to roll back. Leave its database separate and untouched. Use serve.ts with its original free store. No store downgrade, customer migration, hosted billing, live price, release or verified Stripe sandbox is part of this rehearsal.

The private server checks for missed renewals at startup and once per minute. At a paid cutoff it can recheck up to four due hosts per pass, once per host for all its rooms. If Stripe still reports the previous period after the cutoff, that expired period grants no writing time. Its verified end can still identify the next consecutive draft. During a lapse the server checks again after 15 minutes, including after a failed attempt during a draft renewal. Writing stays paused until verification. Neither a retry nor a failure extends the deletion deadline. A stopped server, sustained outage or backlog that lasts through the restoration window can still cause permanent loss. Use a fresh rehearsal store for this revision.

## Return from the website

In the private site build set NEXT_PUBLIC_SITE_URL to http://localhost:3097,
ROOM_ORIGIN to http://127.0.0.1:8787 and both START_FIXTURE and ROOM_ACCOUNTS
to true. Keep indexing off. Start that build on loopback port 3097.
Run the following from this directory on an isolated Linux machine with
the dependencies above and port 8787 free.

```sh
node web-return.mjs /tmp/room-walk
```

The walk creates a private test account with one synthetic active plan,
limits free rooms to three messages, and starts the account server as a
separate process. It stops the browser and server, moves the fixture clock
forward 26 hours, and starts fresh processes on the original store and
profiles. It also signs in from an empty profile. Destroy the disposable
environment after retrieving only the redacted walk output. The fixture
has no public route or live provider.

From **Sign in**, **My rooms** shows unclosed, unexpired rooms claimed by
that account. Rooms you only visited are under **Create room** on the
browser where you joined. The account knows which rooms you host. To read
a conversation you also need your seat and key, kept in that browser
profile. A list entry uses the names last seen locally and a short room
identifier. Names are unverified and can change as people join. The
account service receives no invite or message key. **Sign out** ends the
account session. It leaves local access intact. **Forget this room on
this device** removes that local access. If the key is gone the account
cannot restore it. Opening a separate invite as a new guest needs a free
seat and does not restore ownership.

For a private network, pin the site and room to their respective exact
HTTPS origins at build and runtime. See ONE-ROOM.md for private host
binding. Use subscriptionRoom with its PrivateHost option, a persistent
file, and a private test transport. The free Worker has no account store.
Roll back by disabling the account entry on the site, returning to the
previous site build and stopping the private test process. Keep the
subscription store separate from the free relay.

### Two-machine rehearsal

The isolated control harness uses the same private CLI forwards as
pipe.sh. It needs two disposable browser machines with an authenticated
forward of port 3000, no public route, no other users and no real data.
Keep the site running on the first. Start `node web-pair.mjs host` there
and `node web-pair.mjs guest` on the second (only web-pair.mjs,
courier.mjs and playwright-core are needed there). With HOST and GUEST set
to their respective private forward origins, run `bash web-pair.sh` once
both status paths report the pair phase. Stop both machines after the run.

The guest uses a loopback transport to reach the first machine’s room
server. A separate sealed parcel carries the browser clipboard. The
control shell transports requests and responses automatically. It must
be trusted. The question contains a random number. Both sides check the
answer, and the guest checks the host’s confirmation. Require two complete
statuses without failures. This tests an invite between machines over a
private transport. It does not test internet reachability or public TLS.
