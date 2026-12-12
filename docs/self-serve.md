# Self-serve workspaces

A person types their email, gets a six-digit code, names their inn and is
inside it as its keeper about a minute later. Nobody opens the workspace by
hand. Two pieces do it:

- **The claim Worker** (`start/`, Worker `prancing-pony-start`): sends the
  code, checks it, and hands the person a workspace that was deployed
  beforehand. Its state is one D1 database.
- **The pool script** (`bin/pool.mjs`): run by hand by whoever hosts, beside
  [`bin/workspace.mjs`](hosting-workspaces.md). It deploys workspaces ahead
  of time (the pool), hands them to the claim Worker, and ends trials.

Nothing is deployed when someone asks. The claim Worker cannot change code,
read an inn key or make a Worker: it holds each pooled workspace's
innkeeper token, sealed, and a Cloudflare token that may only add and
remove Worker routes on one zone. Code reaches Cloudflare only through the
pool script, from the machine that already deploys.

## Where it answers

The claim Worker has no address of its own: no custom domain, no route, no
`workers.dev` address. The sign-up page is a page of the site, at
`https://prancingpony.chat/start`, and the claim Worker is asked on the
same origin, under `https://prancingpony.chat/api/start/`. So the page's
calls cross no origin, and the claim Worker sends no CORS headers.

The Worker that answers the site's address (`prancing-pony-site-proxy`, in
the site's repository, not this one) hands those requests on over a service
binding and sends everything else to the site, as before. It needs:

```jsonc
"services": [{ "binding": "START", "service": "prancing-pony-start" }]
```

and, before anything else it does with a request:

```ts
const { pathname } = new URL(request.url);
if (pathname === "/api/start" || pathname.startsWith("/api/start/")) return env.START.fetch(request);
```

The request goes on unchanged: the claim Worker reads the whole path, with
`/api/start` in front, and the visitor's network address from
`cf-connecting-ip`. Everything outside `/api/start/` it answers with 404.

| Path | Who asks | What |
|---|---|---|
| `POST /api/start/code` | The page | Sends a code |
| `GET /api/start/address/<slug>` | The page | Says whether an address is free |
| `POST /api/start/claim` | The page | Checks the code and opens the inn |
| `GET /api/start/pool` | The pool script, with `POOL_TOKEN` | What the pool holds |
| `POST /api/start/pool/tables` | The pool script, with `POOL_TOKEN` | Takes a workspace into the pool |
| `POST /api/start/pool/sweep` | The pool script, with `POOL_TOKEN` | Pauses trials, frees addresses, names trials due for deletion |
| `POST /api/start/pool/deleted` | The pool script, with `POOL_TOKEN` | Records a trial as deleted |

The pool's four paths are reached through the site's address like the rest,
and answer 401 to anything but `Authorization: Bearer <POOL_TOKEN>`.

`app.prancingpony.chat` is not the claim Worker's: only the email's sender
address is on that name.

## What a person sees

1. `POST /api/start/code {email, turnstile?}`: a code goes to that address, from
   `noreply@app.prancingpony.chat`, with `hello@prancingpony.chat` to reply
   to. It works for 15 minutes.
2. While the email travels, the page asks for the inn's name, its address
   (`GET /api/start/address/<slug>` says whether it is free), its tint and what
   the team should call the keeper.
3. `POST /api/start/claim {email, code, name, slug, tint, keeper}` answers one of:

| Status | Means | Body |
|---|---|---|
| 201 | The inn is open | `slug`, `name`, `address`, `invitation` (the keeper's one-use link), `open` (the address with `#keeper=<code>`, for the page to redeem without asking again), `keeper` |
| 202 | No workspace is ready: the request is kept, and the next one the pool gets opens it and emails the keeper's link | `queued: true` |
| 400 | Something asked is malformed | `error`, sometimes `field` |
| 401 | The code is wrong or has run out | `error`, `expired` when it ran out |
| 409 | The address is taken (the code stays good), or this email already had a trial (a new way into its inn is emailed) | `taken` and `suggestion`, or `again` |
| 429 | Too many codes or tries | `error` |
| 503 | Email could not be sent | `error` |

The page itself (the screens, the theme step) is in the site, at `/start`,
not in this repository.

## Rules the claim Worker keeps

| Rule | Setting |
|---|---|
| Codes sent | Three an hour per email, five an hour per network address |
| Wrong codes | Five a day per email; the fifth wrong try also spends the code |
| One trial per email | The address lowercased and any `+tag` dropped. Kept as a keyed hash for good, so a deleted trial does not make room for another |
| Reserved addresses | `www`, `desk`, `app`, `api`, `mail`, `hello`, `noreply`, `admin`, `start`, `status`, `docs`, `blog`, `pilot`, `taproom`, `lexgo`, `fellowship`, `fellowship-dev`, `pony` |
| Tints | `hall` (the default), `dusk`, `moss`, `plum`, `ember` |
| A trial | Paused on day 14, deleted on day 30, its address free again on day 60, counted from the claim |

Those days are for trials only: workspaces claimed from the pool. A
workspace opened by hand with `bin/workspace.mjs` is not in the claim
Worker's database, so the sweep never pauses, deletes or frees it, and the
pool script deletes nothing whose register entry is not a pool workspace.

Codes, emails and network addresses are kept in D1 only as keyed hashes,
except the email of a person with an inn, which is kept so that the open,
paused and new-way-in letters reach them, and dropped when the inn is
deleted. A network address's hash changes each day.

## How a claim works

The claim Worker takes the oldest ready workspace in one D1 write, then,
with that workspace's innkeeper token:

1. `POST <workspace>/api/inn {name, tint}`: the inn keeps its name and tint
   in its Directory, so no deploy is needed.
2. `POST <workspace>/api/invites`: the keeper's invitation, one use, seven
   days, tags `moderator` and `human`.
3. Adds the Worker route `<slug>.prancingpony.chat/*` to the workspace with
   the routes token.

If any step fails the workspace is set aside as `failed` with the fault, and
the claim tries the next one; if that fails too, the request waits for the
next workspace. Nobody gets an error page for a pool problem.

## For a self-hoster

You need a Cloudflare zone of your own, Workers Paid (Email Sending to any
address needs it), and the zone onboarded to Email Sending for the sending
address.

1. Copy `start/wrangler.jsonc` and change `START_PAGE` (where your sign-up
   page is), `ZONE`, `MAIL_FROM` and `MAIL_REPLY_TO` to yours.
2. `npx wrangler d1 create prancing-pony-start`, put its id in
   `database_id` and `ZONE_ID` (the zone's id, not a secret) in `vars`,
   then `npx wrangler d1 migrations apply prancing-pony-start --remote -c start/wrangler.jsonc`.
3. A proxied DNS record `*.<your zone>` so that a route reaches each
   workspace.
4. A Cloudflare API token with only Zone, Workers Routes, Edit on that zone.
5. Put the secrets, each on standard input:

| Secret | What |
|---|---|
| `CODE_KEY` | Any long random value: keys the hashes of codes, emails and network addresses |
| `POOL_KEY` | 64 hex characters (`openssl rand -hex 32`): seals each workspace's innkeeper token |
| `POOL_TOKEN` | A long random value: the pool script's way in, given to it as `PONY_POOL_TOKEN` |
| `ROUTES_TOKEN` | The routes-only token from step 4 |
| `TURNSTILE_SECRET` | Optional. When set, `POST /api/start/code` wants a Turnstile answer as `turnstile` |

   `npx wrangler secret put CODE_KEY -c start/wrangler.jsonc`, and so on.
6. `npx wrangler deploy -c start/wrangler.jsonc`. Wrangler says the Worker
   has no address: that is meant.
7. Make `/api/start/*` on your site's address reach it. If a Worker of
   yours already answers that address, give it the service binding shown
   under [Where it answers](#where-it-answers). If none does, add
   `"routes": [{ "pattern": "<your site>/api/start/*", "zone_name": "<your zone>" }]`
   to your copy of `start/wrangler.jsonc` instead.
8. `pool fill 3`, then `pool status`.

The claim Worker calls each workspace at its `workers.dev` address, so the
workspaces keep `workers.dev` on; `global_fetch_strictly_public` lets one
Worker reach another on the same account.

## The pool script

```bash
export PONY_WORKSPACES_DIR=~/pony-workspaces
export PONY_POOL_TOKEN=...            # the claim Worker's POOL_TOKEN
export PONY_START_ADDRESS=https://prancingpony.chat/api/start   # the default
export CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=...
node bin/pool.mjs status
node bin/pool.mjs fill 5 --dry-run
node bin/pool.mjs sweep --dry-run
```

The script asks the claim Worker at `PONY_START_ADDRESS` followed by
`/pool`, `/pool/tables`, `/pool/sweep` or `/pool/deleted`, through the
site's address like any visitor, with `PONY_POOL_TOKEN` as its bearer token.

It uses `bin/workspace.mjs` for everything that script already does: the
pinned wrangler, the keys folder, the register, `--dry-run` with
`<hidden>` in place of every secret.

### `status`

Asks the claim Worker for every workspace it holds: Worker, state
(`ready`, `claimed`, `paused`, `deleted`, `failed`), address, when it was
filled or claimed, and a fault. It says when fewer than three are ready,
and names any workspace in the register that the claim Worker has not been
given yet. No email and no token is ever in the answer.

### `fill <n>`

For each of `n` new workspaces, named `table-<8 hex>`:

1. Makes the R2 bucket `pony-<slug>-files` with `wrangler r2 bucket
   create`. Pictures are on for every workspace.
2. Opens the workspace through `bin/workspace.mjs` with the neutral name
   "The Prancing Pony", plan `pool`, that bucket bound as `FILES`, and no
   keeper's invitation: the claim makes that. Workers AI is not bound:
   speech is an experimental setting, off by default.
3. Hands its address, inn id, bucket and innkeeper token to the claim
   Worker (`POST /api/start/pool/tables`). The claim Worker seals the token with
   `POOL_KEY` before it is stored. If someone is waiting, that workspace
   opens for them at once.
4. Marks it `ready` in the register.

The inn key never leaves `PONY_WORKSPACES_DIR`. A workspace that failed to
open is opened again on the next `fill`, with its keys, and one the claim
Worker did not take is handed over again: `pool fill 0` does only those.

### `sweep`

Asks the claim Worker (`POST /api/start/pool/sweep`) to:

- pause each trial on day 14: `POST <workspace>/api/inn {paused: true}`,
  and the keeper is written to: everything stays readable, nothing new can
  be said;
- free the address of each trial deleted at least 60 days after its claim.

It answers with the trials due for deletion on day 30, and the script
deletes each in turn: `wrangler delete` of the Worker, every file in its
bucket through Cloudflare's API and then the bucket, its keys file, its
register entry marked `deleted`; then `POST /api/start/pool/deleted`, where
the
claim Worker removes the route and forgets the innkeeper token and the
email. A deletion that stops part way says where, and the next `sweep` goes
on from that step. A workspace the claim Worker names that the register does
not hold with the plan `pool` is refused and nothing of it is deleted. With
`--dry-run` the claim Worker changes nothing and
the script prints what it would run.

Run `sweep` daily. Deleting a trial erases its rooms for good: that is the
rule as agreed, applied by whoever runs the script.

## What is not proven

The tests give the claim Worker a D1 made of Node's SQLite, a made-up Email
Sending binding and made-up answers from the inn and from Cloudflare. None
of these has been tried against Cloudflare: Email Sending's binding and its
error codes, Worker-to-Worker calls under `global_fetch_strictly_public`,
the site's Worker handing `/api/start/*` on over its service binding with
`cf-connecting-ip` still the visitor's,
the routes API with a routes-only token, emptying a bucket through the
objects API, and `wrangler delete` with no terminal. Fill one workspace,
claim it with your own email, and sweep with `--dry-run` before relying on
any of it.

The inn's `POST /api/inn` is on its own branch, not on `main` yet. Until it
lands, a claim sets the workspace aside as `failed` (the inn answers 404)
and the request waits, and the test that wants that door is marked to do.
