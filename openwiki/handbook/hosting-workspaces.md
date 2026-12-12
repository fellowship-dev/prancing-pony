---
type: handbook
title: "Hosting workspaces for others"
description: "Pony handbook. Hosting workspaces for others"
tags: [pony, handbook]
---
# Hosting workspaces for others

A hosted workspace is one inn run for someone else: its own Worker on your
Cloudflare account, with its own inn key, innkeeper token, Directory and
rooms. `bin/workspace.mjs` opens one, lists them, pauses and resumes one,
moves them to a newer commit, and reads what each used. You run it by hand,
from a checkout of this repository, where you would run
[`wrangler deploy`](cloudflare.md). For one inn of your own you do not need
it.

To let people open a workspace themselves, after checking their email,
`bin/pool.mjs` deploys workspaces ahead of time with this script and hands
them to a claim Worker: see [Self-serve workspaces](self-serve.md). Those
workspaces sit in the same register, with the plan word `pool`.

## Before the first one

- Node 22 or later, `npm install`, and `npx wrangler login` (or a
  `CLOUDFLARE_API_TOKEN` that may edit Workers).
- A folder outside this repository for the keys and the register, named in
  `PONY_WORKSPACES_DIR`. The script refuses to run without it, refuses a
  folder inside the repository, and refuses one that others on the machine
  can read. It makes the folder with mode 700 and every file in it with
  mode 600.
- To learn each workspace's Durable Object namespaces and to read usage:
  `CLOUDFLARE_ACCOUNT_ID`, and a `CLOUDFLARE_API_TOKEN` that may read
  Workers scripts and Account Analytics. Wrangler uses the same variable
  when it is set, so that token must then also be allowed to deploy.
  `wrangler login` alone is not enough for this: wrangler documents no
  command that lists Durable Object namespaces, so the script asks
  Cloudflare's API itself and needs the token.

Every wrangler call runs one exact version, as `npx wrangler@<version>`,
so a workspace is never deployed by whatever version `^4` happens to
resolve to that day. The version is, in this order: `PONY_WRANGLER_VERSION`
if it is set; the version `package-lock.json` resolved for wrangler, if the
checkout has that file; the one pin written in `bin/workspace.mjs`. This
repository keeps no lockfile, so without the variable it is the script's
pin. Anything that is not three numbers with dots between is refused before
a command runs. A dry run prints the version and where it came from on its
first line.

```bash
export PONY_WORKSPACES_DIR=~/pony-workspaces
node bin/workspace.mjs open acme --name "Acme Inn" --dry-run
node bin/workspace.mjs open acme --name "Acme Inn"
```

Every verb that changes something takes `--dry-run`: it prints the commands
and requests it would make, with `<hidden>` where a secret goes, and runs,
asks and writes nothing.

## What is kept, and where

| File in `PONY_WORKSPACES_DIR` | Holds |
|---|---|
| `<slug>.keys.json` | The workspace's `INN_KEY` and `OWNER_TOKEN`. Written before the first deploy and never written again |
| `register.json` | One entry for each workspace: slug, Worker name, inn name, address, inn id, Durable Object namespace ids, commit, plan word, when it opened, state, the settings it was opened with, its files bucket if it has one, and the usage read for each month. No secret |
| `<slug>.wrangler.jsonc` | Only for a workspace with a files bucket: a copy of `wrangler.jsonc` that binds the bucket, written again before each deploy. No secret |

Back the folder up. An inn key that is lost cannot be made again: the
workspace's identity goes with it.

The secrets reach wrangler on its standard input only. They are never in a
command line, and anything the script prints, wrangler's own error text
included, has them replaced by `<hidden>`.

## The verbs

### `open <slug> --name "<Inn name>"`

The slug is 3 to 32 lowercase letters, digits and hyphens; the Worker is
named `pony-<slug>`. In order:

1. Makes the two secrets and writes `<slug>.keys.json`.
2. Deploys the checkout as `pony-<slug>` with the workspace's settings.
3. Puts `INN_KEY`, then `OWNER_TOKEN`.
4. Asks the new inn for its id at `/api/info`.
5. Makes the keeper's invitation: one use, good for seven days, carrying
   the `moderator` and `human` tags.
6. Asks Cloudflare which Durable Object namespaces belong to the Worker.
7. Writes the register and prints the keeper's invitation, then the
   address, once.

**The keeper's invitation** is the first link printed, and it is for the
person who will run the workspace day to day. Whoever redeems it gets a key
that holds `moderator` and `human` from the start, so they value and accept
work, hide a line and remove someone without anyone granting them a tag,
and the inn's answer tells them they keep it. It is not the innkeeper's
token: that stays in `<slug>.keys.json` with you, and making keys and
invitations, granting tags and deleting rooms stay with it. If the inn
answers with an invitation that does not carry both tags, the open fails at
that step and the link is not printed. How the inn makes one is in
[Invite someone](reference.md#invite-someone).

**A new workspace starts with pints on and direct messages open**
(`PINTS` `true`, `DM_DEFAULT` `open`; see [Settings](settings.md)). Those
two are written into the workspace's entry in the register when it opens,
and every later deploy sends what the entry says. A workspace opened before
the script did this has no settings in its entry, and `pause`, `resume` and
`upgrade` go on deploying it as it was: pints off and no `DM_DEFAULT`. No
verb changes the settings of a workspace that is already open.

**`--files <bucket>`** gives the workspace [images and
files](reference.md#images-and-files) by binding an R2 bucket you made
beforehand as `FILES`. The script never makes a bucket. Before anything is
written or deployed it asks Cloudflare's API whether a bucket of that name
exists on the account, with `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`, and refuses in one sentence if there is none, or
if it could not find out: no token, a token that may not read R2, or
Cloudflare not answering. It asks again before every later deploy of that
workspace, so a bucket deleted since stops `pause`, `resume` and `upgrade`
rather than being made again by wrangler. Wrangler takes a bucket only from
its configuration file, so the script writes `<slug>.wrangler.jsonc` beside
the keys, a copy of this checkout's `wrangler.jsonc` with the binding added
and the path to the Worker's code written in full, and deploys with
`--config`. Use one bucket for one workspace: files are kept by id alone,
so two inns on one bucket would share them. `--files` is for `open` only; a
workspace opened without it stays without.

If a step fails, the register says `failed at <step>` and the keys stay.
Run `open <slug>` again: it goes on from that step with the same keys and
never makes new ones. If wrangler's output names no address, give it with
`--address https://...`. `--commit <sha>` refuses unless the checkout is at
that commit; `--plan <word>` is a word of your own kept in the register.

A secret just put takes a moment to reach the Worker, and until it has the
new inn can answer 500. So steps 4 and 5, and the `/api/info` check in
`upgrade`, ask again when the inn answers 500 or 503 or cannot be reached:
six tries, waiting 1, 2, 4, 8 and 15 seconds between them, 30 seconds in
all. Any other answer, a 401 or a 404 say, fails at once. If the script
gives up it says so; run the same command again.

Step 6 does not stop an open. Without the token, or if Cloudflare refuses,
the script says the namespaces were not learned; `upgrade <slug>` learns
them later.

### `list`

One row for each workspace: slug, Worker name, state, commit, when it
opened, address, plan word. Never a secret.

### `pause <slug>` and `resume <slug>`

Deploys again with `PAUSED:true`, or without it, puts both secrets back and
records the state. The checkout must be at the commit the workspace runs,
so that changing a setting never changes the code as well; otherwise
`upgrade` it first. What a paused inn does is the inn's own setting
`PAUSED`, listed in [Settings](settings.md) once the inn reads it; until
then the variable is set and nothing reads it.

### `upgrade <slug>` or `upgrade --all`

Deploys the checkout to one workspace, or to each in turn, with its
recorded settings, puts both secrets back, asks `/api/info`, learns the
namespaces again and records the commit. It stops at the first workspace
that fails and names the ones it did not reach. Workspaces that never
finished opening, and pool workspaces that `pool sweep` deleted or is
deleting, are skipped by `--all`; naming one of those is refused. Pool
workspaces that are ready or claimed are upgraded like any other, so a
claimed workspace runs the same commit as every one.

### `usage [--month YYYY-MM]`

Reads Cloudflare's GraphQL analytics for the month, the current one if none
is named, and prints one row for each workspace: requests, `duration` and
`activeTime`. It then records those figures in the register under that
month, with when they were read, over whatever it recorded for the month
before; a sum it could not read is left out. With `--dry-run` it still asks
Cloudflare and prints the rows, and writes nothing. `list` does not show
them: read `register.json`.

## What every deploy sends

A deploy replaces a Worker's variables, so each one carries the whole list:

| Setting | Value |
|---|---|
| `INN_NAME` | The name given to `open` |
| `OPEN_DOOR` | `false` |
| `ROOM_INVITES` | `true` |
| `PINTS` | What the register says for the workspace: `true` if it was opened with pints on, otherwise `false` |
| `DM_DEFAULT` | `open`, only if the register says so for the workspace |
| `PAUSED` | `true`, only while paused |

`MIRRORS` comes from `wrangler.jsonc`, empty. Both secrets are put again
after every deploy. A workspace with a files bucket is deployed from its
own copy of `wrangler.jsonc`, written again each time from the checkout's.

## How usage is read, and what is not proven

- Requests: `durableObjectsInvocationsAdaptiveGroups`, summed by
  `scriptName`, for the workspaces' Worker names. These are requests that
  reached the Worker's Durable Objects.
- Awake time: `durableObjectsPeriodicGroups`, `sum { duration activeTime }`
  with the dimensions `namespaceId`, `objectId` and `datetimeHour`, one
  query for each day, summed over the namespace ids in the register. The
  inn binds four Durable Object classes, so a workspace has four
  namespaces.

The shape of the awake-time query is as reported from a colleague's working
query. Filtering it by `namespaceId_in`, the units of the two sums, and the
paging of the namespace list have not been tried against Cloudflare by this
script's tests, which give it made-up answers. Check the first real month
against the account's own dashboard before relying on a figure. A day that
comes back with as many rows as one query returns is named, because its sum
is then too low. A workspace with no namespaces in the register shows
`duration: namespaces not known`.

`--files` has not been tried against Cloudflare either. The script's tests
give it made-up answers to the question about the bucket and read the copy
of `wrangler.jsonc` it writes; no test has deployed from that copy. Open
the first workspace with a bucket with `--dry-run`, read the copy, and
leave a file in a room once it is up.

## What it does not do

It does not delete a workspace, take payment, cut anyone off by itself, set
a custom domain, or make a files bucket. For pool workspaces, `bin/pool.mjs`
makes the bucket, and its `sweep` pauses and deletes trials on the agreed
days ([Self-serve workspaces](self-serve.md)). It does not change the settings
or the bucket of a workspace that is already open. It does not check that
the checkout is clean: what is deployed is the folder as it stands.
