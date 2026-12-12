---
type: handbook
title: "Self-serve workspaces"
description: "Pony handbook. Self-serve workspaces"
tags: [pony, handbook]
---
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
| `POST /api/start/check` | The page | Says whether the code is right, without spending it |
| `POST /api/start/claim` | The page | Checks the code and opens the inn |
| `GET /api/start/pool` | The pool script, with `POOL_TOKEN` | What the pool holds |
| `POST /api/start/pool/tables` | The pool script, with `POOL_TOKEN` | Takes a workspace into the pool |
| `POST /api/start/pool/sweep` | The pool script, with `POOL_TOKEN` | Pauses trials, frees addresses, names trials due for deletion |
| `POST /api/start/pool/deleted` | The pool script, with `POOL_TOKEN` | Records a trial as deleted |
| `POST /api/start/pool/keep` | The pool script, with `POOL_TOKEN` | Marks a trial kept: never paused or deleted |
| `POST /api/start/pool/unkeep` | The pool script, with `POOL_TOKEN` | Makes a kept trial a trial again |

Every `POST` wants its body as JSON with `content-type: application/json`,
and answers 415 to anything else, so a form on another site cannot ask for a
code.

The pool's six paths are reached through the site's address like the rest,
and answer 401 to anything but `Authorization: Bearer <POOL_TOKEN>`.

`app.prancingpony.chat` is not the claim Worker's: only the email's sender
address is on that name.

## What a person sees

1. `POST /api/start/code {email, turnstile}`: a code goes to that address, from
   `noreply@app.prancingpony.chat`, with `hello@prancingpony.chat` to reply
   to. It works for 15 minutes. It answers 202 with `sent`, `to` and
   `minutes`; 400 when the email is malformed; 403 when Turnstile does not
   pass; 429 past the hourly limits; 503 when email cannot go out, when the
   day's ceiling of codes is reached, or when Turnstile is not set up.
2. While the email travels, the page asks for the inn's name, its address
   (`GET /api/start/address/<slug>` says whether it is free, with a free
   `suggestion` when it is not and one was found) and what the team should
   call the keeper.
3. `POST /api/start/check {email, code}` says whether the code is right,
   before the page asks for the tint. It does not spend the code: the claim
   that follows sends the same one.

| Status | Means | Body |
|---|---|---|
| 200 | The code is right | `ok: true` |
| 400 | The email is malformed | `error` |
| 401 | The code is wrong or has run out | `error`, and `expired: true` when it ran out |
| 429 | Too many wrong tries today | `error` |

   A wrong code here and a wrong code at the claim are counted together:
   five a day for one email, at either path.
4. `POST /api/start/claim {email, code, name, slug, tint, keeper}` answers one of:

| Status | Means | Body |
|---|---|---|
| 201 | The inn is open | `slug`, `name`, `address`, `invitation` (the keeper's one-use link, `<address>/join/<code>`), `open` (the keeper's link, below), `keeper` |
| 202 | No workspace is ready: the request is kept, and the next one the pool gets opens it and emails the keeper's link. No time is promised | `queued: true`, `slug`, `message` |
| 400 | Something asked is malformed, or the inn refuses the name | `error`, and `field` when one field is at fault |
| 401 | The code is wrong or has run out | `error`, and `expired: true` when it ran out |
| 409 | The address is taken, or this email already had a trial (a new way into its inn is emailed to the address on record, not the one typed), or its inn is still being opened | `taken` and sometimes `suggestion`, or `again`, or `opening` |
| 429 | Too many wrong tries today | `error` |
| 503 | The workspace could not be set up just now: try again | `error` |

The keeper's link is `https://<slug>.<zone>/#keeper=<code>&name=<name>`:
the invitation's code, then the name the keeper gave, URL-encoded, both in
the fragment so that neither reaches a server's log. The claim's `open`,
the letter to someone who waited and the new-way-in letter all carry this
link; the letter sent when an inn opens at once carries the address only.

This link needs a reader in the inn's page: the part that takes `keeper`
and `name` from the fragment and redeems the invitation under that name
without asking again. That reader is not in this change. It lands on
`main` separately, and a workspace filled from a commit without it shows
the ordinary splash at this link: the keeper is not let in, and the
invitation stays unused. So fill the pool only from a `main` that has the
reader, and `upgrade --all` any workspace filled before it. Until then the
claim's `invitation`, `<address>/join/<code>`, is the link that works on
any commit.

The code is spent when the inn opens, when the request is kept, and when the
email already had a trial. After any other answer the same code is still
good until its 15 minutes are over.

The page itself (the screens, the theme step) is in the site, at `/start`,
not in this repository.

## Rules the claim Worker keeps

| Rule | Setting |
|---|---|
| Codes sent | Three an hour per email; five an hour per network address, an IPv6 address counted by its /64; and no more than `CODES_A_DAY` in a day for everyone together (200 unless set), past which the answer is 503 |
| Wrong codes | Five a day per email, counted together at `check` and `claim` |
| A person, not a script | Turnstile is checked on every code. With no `TURNSTILE_SECRET` no code is sent, unless the variable `TURNSTILE_OFF` is `true` |
| An email | Letters, digits, `.`, `_`, `'` and `-` before the `@`, and at most 254 characters |
| A name | The inn's own rule, from the same code: one line of up to 60 characters once hidden characters are taken out |
| One trial per email | The address lowercased and any `+tag` dropped. Kept as a keyed hash for good, so a deleted trial does not make room for another |
| Reserved addresses | `www`, `desk`, `app`, `api`, `mail`, `hello`, `noreply`, `admin`, `start`, `status`, `docs`, `blog`, `pilot`, `taproom`, `lexgo`, `fellowship`, `fellowship-dev`, `pony`, `support`, `help`, `login`, `billing`, `security`, `abuse`, `postmaster`, `staging` |
| Tints | `hall` (the default), `dusk`, `moss`, `plum`, `ember` |
| A trial | Paused on day 14 from the claim, and its keeper written to. Deleted no sooner than 16 days after that letter went out: day 30 when the sweep runs daily, later when it ran late or the letter failed. Its address is free again on day 60 from the claim. A trial marked kept is never paused or deleted |

Those days are for trials only: workspaces claimed from the pool. A
workspace opened by hand with `bin/workspace.mjs` is not in the claim
Worker's database, so the sweep never pauses, deletes or frees it, and the
pool script deletes nothing whose register entry is not a pool workspace.

What D1 keeps: a code only as a keyed hash, until it is spent or replaced.
A network address only as a keyed hash that changes each day, for a day.
For someone waiting: their email, the inn's name, address and tint, and
their own name, until a workspace opens for them. For an inn: the same, so
that the open, paused and new-way-in letters reach its keeper.

When a trial is deleted the email, the inn's name, the keeper's name, the
innkeeper token and the route are removed. What stays for good is the
keyed hash of the email (so one email gets one trial), the Worker's name
and `workers.dev` address, the inn's id, the files bucket's name, the tint,
the dates, and the address the inn had (which moves to `old_slug` when it
is freed).

## How a claim works

The claim Worker takes the oldest ready workspace in one D1 write, then,
with that workspace's innkeeper token:

1. `POST <workspace>/api/inn {name, tint}`: the inn keeps its name and tint
   in its Directory, so no deploy is needed.
2. `POST <workspace>/api/invites`: the keeper's invitation, one use, seven
   days, tags `moderator` and `human`.
3. Adds the Worker route `<slug>.prancingpony.chat/*` to the workspace with
   the routes token.

While those three calls run the workspace is `claiming`. What happens when
one fails depends on whose fault it is:

- The workspace's own (its inn answers 401, 403 or 404 to its innkeeper
  token): it is set aside as `failed` with the fault, and the claim tries
  the next one. After two the request waits for the next workspace.
- The request's (the inn answers 400 to the name): the workspace is `ready`
  again and the person is asked for another name.
- Neither's (the route is refused, the inn is down, a write fails): a route
  that was added is removed, the workspace is `ready` again, and the person
  is told to try again in a minute, with the same code.

The Worker finishes a claim after the page is closed (`waitUntil`). A
workspace still `claiming` ten minutes later is undone by the next `sweep`:
its route removed if one was added, the workspace `ready` again (or `failed`
when the routes could not be read), and the email free to try again.

A request that waits is served, oldest first, each time the pool takes a
new workspace and on each `sweep`. It leaves the queue only once its letter
has gone out: if the workspace was set up and the letter failed, the next
fill or sweep makes a fresh keeper's link for that inn and sends it. One
that cannot be served does not stop the others; it keeps its place, and the
answer to the fill or sweep names it and why under `not_served` (its
address, never its email), which the script prints. A request the inn
refuses for its name stays there until someone writes to the person and
removes the row by hand in D1. Someone waiting may ask again with the same
address, and once their email claims an inn directly their place in the
queue is gone.

If a route was made and Cloudflare's answer was lost, the claim removes the
route by its pattern, and only when it points at that workspace's own
Worker: a route of the same address that belongs to another Worker is never
touched. The write that records a claim takes effect only while the
workspace is still `claiming` for that email, so a claim that finishes after
the sweep took its workspace back is refused and changes nothing.

## For a self-hoster

You need a Cloudflare zone of your own, Workers Paid (Email Sending to any
address needs it), and the zone onboarded to Email Sending for the sending
address.

1. Copy `start/wrangler.jsonc` and change `START_PAGE` (where your sign-up
   page is), `ZONE`, `MAIL_FROM` and `MAIL_REPLY_TO` to yours, and set
   `WORKERS_SUBDOMAIN` to your account's `workers.dev` subdomain (the
   `<name>` in `<worker>.<name>.workers.dev`): the pool takes a workspace
   only at `https://<its Worker>.<WORKERS_SUBDOMAIN>.workers.dev`, so the
   pool's token cannot point an address at a Worker elsewhere.
2. `npx wrangler d1 create prancing-pony-start`, put its id in
   `database_id` and `ZONE_ID` (the zone's id, not a secret) in `vars`,
   then `npx wrangler d1 migrations apply prancing-pony-start --remote -c start/wrangler.jsonc`.
   In this repository `database_id`, `ZONE_ID` and `WORKERS_SUBDOMAIN` are
   empty on purpose. The hosted Pony's values are not here: whoever deploys
   it keeps a copy of the file with them filled in, outside the repository,
   and deploys with `-c` pointing at that copy.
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
| `TURNSTILE_SECRET` | The Turnstile widget's secret: `POST /api/start/code` wants the widget's answer as `turnstile`. Without it no code is sent, unless you set the variable `TURNSTILE_OFF` to `true`, which lets any script ask for codes |

   `npx wrangler secret put CODE_KEY -c start/wrangler.jsonc`, and so on.
6. `npx wrangler deploy -c start/wrangler.jsonc`. Wrangler says the Worker
   has no address: that is meant.
7. Make `/api/start/*` on your site's address reach it. If a Worker of
   yours already answers that address, give it the service binding shown
   under [Where it answers](#where-it-answers). If none does, add
   `"routes": [{ "pattern": "<your site>/api/start/*", "zone_name": "<your zone>" }]`
   to your copy of `start/wrangler.jsonc` instead.
8. Before the first fill, check that the checkout is a `main` that has the
   inn page's keeper reader (see the keeper's link under
   [What a person sees](#what-a-person-sees)): `pool fill` deploys the
   checkout, and the keeper's link only lets the keeper in on a workspace
   that has it.
9. `pool fill 3`, then `pool status`.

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
node bin/pool.mjs keep acme
node bin/pool.mjs unkeep acme
```

The script asks the claim Worker at `PONY_START_ADDRESS` followed by
`/pool`, `/pool/tables`, `/pool/sweep`, `/pool/deleted`, `/pool/keep` or
`/pool/unkeep`,
through the
site's address like any visitor, with `PONY_POOL_TOKEN` as its bearer token.

It uses `bin/workspace.mjs` for everything that script already does: the
pinned wrangler, the keys folder, the register, `--dry-run` with
`<hidden>` in place of every secret.

### `status`

Asks the claim Worker for every workspace it holds: Worker, state
(`ready`, `claiming` while a claim is setting it up, `claimed`, `paused`,
`deleted`, `failed`), address, when it was filled, claimed, paused, written
to and kept, and a fault. It names any workspace in the register that the claim Worker has not been
given yet. No email and no token is ever in the answer.

When fewer than three workspaces are ready, or anyone is waiting, the last
line is `LOW: <n> ready, <n> queued` and the script leaves with 1; otherwise
it leaves with 0 and prints no such line.

### `fill <n>`

For each of `n` new workspaces, named `table-<8 hex>`:

1. Makes the R2 bucket `pony-<slug>-files` with `wrangler r2 bucket
   create`. Pictures are on for every workspace.
2. Opens the workspace through `bin/workspace.mjs` with the neutral name
   "The Prancing Pony", plan `pool`, that bucket bound as `FILES`, and no
   keeper's invitation: the claim makes that. Workers AI is not bound:
   speech is an experimental setting, off by default.
3. Opens three public rooms as the innkeeper (`POST <workspace>/api/rooms`),
   lobby ("Where everyone comes in."), taproom ("Anything goes.") and
   workbench ("Where jobs are pinned up and talked through."), then makes
   lobby the main room (`POST <workspace>/api/main-room`); a room that
   already exists is left as it is.
4. Hands its address, inn id, bucket and innkeeper token to the claim
   Worker (`POST /api/start/pool/tables`). The claim Worker seals the token with
   `POOL_KEY` before it is stored. If someone is waiting, that workspace
   opens for them at once.
5. Marks it `ready` in the register.

The inn key never leaves `PONY_WORKSPACES_DIR`. A workspace that failed to
open is opened again on the next `fill`, with its keys, and one the claim
Worker did not take is handed over again: `pool fill 0` does only those.

### `sweep`

Asks the claim Worker (`POST /api/start/pool/sweep`) to:

- pause each trial on day 14: `POST <workspace>/api/inn {paused: true}`,
  and write to its keeper: everything stays readable, nothing new can be
  said, reply to keep talking, and the day it would be deleted. The time
  the letter went out is kept. A letter that does not go out is a fault in
  the answer and is sent again by the next sweep;
- undo a claim left unfinished for ten minutes (see
  [How a claim works](#how-a-claim-works));
- serve whoever is waiting: a ready workspace for each, and the letter
  again for anyone whose letter did not go out;
- free the address of each trial deleted at least 60 days after its claim.

It answers with the trials due for deletion: paused, with a paused letter
that went out at least 16 days ago, and not kept. That is day 30 when the
sweep runs daily. A trial whose letter never went out is never deleted. The
script deletes each in turn: `wrangler delete` of the Worker, every file in
its bucket through Cloudflare's API and then the bucket, its keys file, its
register entry marked `deleted`; then `POST /api/start/pool/deleted`, where
the claim Worker removes the route and forgets the innkeeper token, the
email, the inn's name and the keeper's name. The claim Worker refuses that
call for a trial that is not due.

The script deletes the Worker and the bucket its own register names. A
trial the register does not hold with the plan `pool`, or holds with
another files bucket than the claim Worker names, is refused and nothing of
it is deleted. A trial that is refused, or whose deletion stops part way,
does not stop the ones after it: the script says which, goes on, and ends
with 1. The next `sweep` goes on from the step that stopped. With
`--dry-run` the claim Worker changes nothing and the script prints what it
would run.

Run `sweep` daily. Deleting a trial erases its rooms for good: that is the
rule as agreed, applied by whoever runs the script.

### `keep <address>`

The paused letter says "To keep talking, reply to this email". The reply
reaches `MAIL_REPLY_TO`, and whoever reads it runs `pool keep <address>`
(the inn's address without the zone, `acme` for `acme.prancingpony.chat`)
once the person is to stay. It asks the claim Worker
(`POST /api/start/pool/keep {slug}`), which marks the trial kept: the sweep
never pauses or deletes it again. If it was paused, the claim Worker sets
`paused: false` on its inn, so it can talk again at once. It answers 404
when no open or paused trial has that address.

### `unkeep <address>`

Undoes `keep` (`POST /api/start/pool/unkeep {slug}`): the trial is a trial
again. The next sweep pauses it if its 14 days are over, writes to its
keeper, and it is deleted no sooner than 16 days after that letter. It
answers 404 when no kept trial has that address.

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

## What is not built

- An agent asking for its person, `POST /api/start` with the email and the
  inn's name: that path answers 404.
- A word to the operator, unasked, when fewer than three workspaces are
  ready: `pool status` ends with `LOW` and leaves with 1 when it is run,
  so a cron can watch it, and nothing runs it by itself.
- A second letter before deletion. The paused letter is the one warning.
