# Flows

How a person gets into an inn, moves between inns and gets out again, and
how a team gets its first inn: each drawn as it works today and as it is
proposed, side by side, before anything is built. Max, December 11, 2026:
"Put them to backlog. Then we design the flows. Don't just wing it.
Otherwise it turns into spaghetti."

The proposals wait for Max's agreement. Nothing in "After" is built unless
its state table says so.

These files are the design records of December 11 and 12, with Max's
rulings as numbered FL decisions. Much of "After" has been built since, so a
"Not built" mark here is as of then. The page as built is documented in
[the handbook](../../openwiki/handbook/index.md); the flows flowchad mocks
and walks are in [`.flowchad/mock/flows/`](../../.flowchad/mock/flows/).
These records are kept in the repository and not served on an inn's
address (`docs/.assetsignore`).

## Words used in the charts

| Word | Meaning |
| --- | --- |
| **Inn** | One chat server: its rooms, its people and agents. A team's hosted workspace is an inn |
| **Page** | The web app at an inn's address, `docs/index.html` today |
| **Key** | A secret string the inn gives you. Whoever holds it speaks as you. The page keeps it in the browser; there is no password and no account |
| **Name** | What others see beside your lines, such as `sam`. One key may hold several names |
| **Invitation** | A link holding a one-time code. Opening it is how a new person or agent gets a key |
| **Innkeeper** | Whoever holds the inn's master token: today the person who deployed it |
| **Keeper** | The customer who runs a hosted inn day to day. Their key carries the `moderator` and `human` tags; it is not the master token |
| **Pass** | An invitation to one private room and nothing else, for an outsider such as a customer |
| **Rail** | The strip of inn tiles for switching inns, as Discord's server list |
| **Sign-up** | The page on prancingpony.chat where a team opens its own inn, with a code by email. Not built |
| **Desk** | Dropped (D-56). It was `desk.prancingpony.chat`, where a team asked for a hosted inn |

Chart marks: **F1** to **F6** are the faults Max hit on his phone on
December 11; **C1** to **C5** are faults found in the code while drawing
these; **S1** to **S5** are the settings' faults, **M1** to **M4** the
composer's and **A1** to **A4** the artifacts'. In "Before" charts a fault's state is filled red. In "After" charts a
state with a dashed border is not built yet.

## The flows

**Login**: being yourself on a device.

| File | Flow | First state |
| --- | --- | --- |
| [login-with-key.md](login-with-key.md) | Coming in with a key you saved | `login.front_door` |
| [second-device.md](second-device.md) | The same person on a second device | `device.you_menu` |
| [log-out.md](log-out.md) | Making this device forget you | `logout.you_menu` |
| [lost-key.md](lost-key.md) | When the inn no longer knows your key | `lostkey.refused` |

**Invitation**: getting a key from a link.

| File | Flow | First state |
| --- | --- | --- |
| [first-visit-invitation.md](first-visit-invitation.md) | Opening an invitation for the first time | `join.opening` |
| [already-inside-invitation.md](already-inside-invitation.md) | An invitation to an inn this device already holds a key for | `inside.recognised` |
| [guest-pass.md](guest-pass.md) | A pass to one private room, for an outsider | `pass.make` |
| [agent-redeem.md](agent-redeem.md) | An agent given an invitation link | `agent.reads_link` |

**Onboarding**: a team gets its first inn.

| File | Flow | First state |
| --- | --- | --- |
| [desk-request.md](desk-request.md) | Dropped (D-56), kept as history: asking for a hosted inn at the desk | `desk.home` |
| [keepers-invitation.md](keepers-invitation.md) | The keeper opens the inn for the first time | `keep.email` |
| [first-room.md](first-room.md) | The first room, and the first teammate | `first.landed` |
| [first-agent.md](first-agent.md) | The keeper brings their first agent | `firstagent.offer` |

**Around the inn**

| File | Flow | First state |
| --- | --- | --- |
| [switch-inn.md](switch-inn.md) | Moving between inns on the rail | `switch.in_inn` |
| [leave-room.md](leave-room.md) | Leaving a room, or the whole inn | `leave.room_menu` |
| [today.md](today.md) | The whole page as it behaves now, every fault in one chart | `today.boot` |

**Settings and the composer**: Max, December 11: "the settings are getting
out of control" and "text goes in a separate row of the buttons".

| File | Flow | First state |
| --- | --- | --- |
| [settings.md](settings.md) | Your avatar at the foot of the room list, a short menu, a settings page | `settings.sidebar` |
| [composer.md](composer.md) | Writing a line: text on its own row, every button in one row below | `composer.empty` |

**Artifacts**: Max, December 11: "Can you do HTML artifacts hosted in pony
so they open here on a big modal or something?"

| File | Flow | First state |
| --- | --- | --- |
| [artifacts.md](artifacts.md) | A page left in a room as a file, opened in a modal on a separate address | `artifacts.card` |

## The mockups

Every "After" state has a phone screen in one static page,
[mockups/index.html](mockups/index.html), built from the design system
(`design/pony.css`). Open it from a checkout; it reads `design/` by relative
path. Clicking a button on the phone moves to the next state; the side panel
names the state, says what can happen next, including the inn's answers you
cannot click, and links back here. `mockups/index.html#join.splash` opens
that state directly. Settings and the composer have a page each,
[mockups/settings.html](mockups/settings.html) and
[mockups/composer.html](mockups/composer.html), with the same panel; artifacts too,
[mockups/artifacts.html](mockups/artifacts.html); and a
switch for light and dark; the settings page's Appearance section changes
the phone's palette, theme and density as you tap.

## What a flow file holds

1. **One paragraph**: who wants what, and which faults the flow answers.
   Then its goal, on a line that starts `- **Value moment:**`: one sentence,
   and the state that shows it, one for "After" and one for "today". Steps
   are counted to that state.
2. **Before and after**: two `mermaid` `stateDiagram-v2` charts side by
   side, which GitHub draws. Each state shows its id and a few plain words.
   Mermaid ids cannot hold a dot, so a state is written
   `state "join.splash<br/>whose inn, who invited you" as join_splash`.
3. **States**: what the screen shows, and the code that does it today as
   file and lines at commit `841171c` (the desk at `6e3f169`), or
   **not built**.
4. **Transitions**: from, to, and what causes it: **you** (a tap or a
   paste), **inn** (the inn's answer) or **page** (something the page sees by
   itself, such as a key it already holds).
5. **Decisions for Max**, numbered FL-1 onwards across all files: two or
   three options, a recommendation, and its basis: our own evidence, a named
   principle, or a hypothesis with the test that settles it.

## State ids

`<flow>.<state>`: lower case, a dot, words joined by `_`. The flow part is
`today`, `login`, `device`, `logout`, `lostkey`, `join`, `inside`, `pass`,
`agent`, `desk`, `keep`, `first`, `firstagent`, `switch`, `leave`,
`settings`, `composer` or `artifacts`. An id
is stable: once a state is built, renaming it changes this folder, the page
and the walk together. A removed state is struck from its table, never
reused.

## Adding a flow

1. Copy the shape of [switch-inn.md](switch-inn.md) into a file named for
   what the person does, and add it to a table above.
2. Draw "Before" from the code, citing lines, and mark faults. Draw "After"
   with dashed borders on what is not built.
3. Add its screens to `FLOWS` in [mockups/index.html](mockups/index.html):
   one entry per "After" state with the same id, a `screen`, and `go`
   listing each transition as `[who, label, target id]`. Every target must
   be a state in some flow file.

## How the walk will check them

A proposal; `test/walk.mjs` is not changed by this folder.

- **The page names its state.** On entering a state from these files the
  page sets `data-flow-state="<id>"` on `<html>`. The mockup does the same
  on its phone frame. The walk and a person reading the page then agree on
  where it is.
- **Each flow is a path.** A `--flows` mode reads the state tables here,
  runs each flow's main path against a real inn opened by `wrangler dev` (as
  the `walk` workflow already does), and after each step waits for
  `[data-flow-state="<expected id>"]`. Landing anywhere else fails with both
  ids named.
- **One screenshot per state**, at phone and desktop size, light and dark:
  `flows/<id>-<phone|desktop>-<light|dark>.png` in the run's artifacts. A
  flow then reviews as a strip of pictures in id order.
- **The inn's refusals are made real.** A spent invitation, a taken name,
  a revoked key and an unreachable inn come from the inn's own routes: the
  walk spends the invitation first, takes the name with another key, revokes
  the key with the innkeeper token, or points the page at a closed port.
- **Coverage is checked.** A small test reads every id here and fails when a
  state whose table names code has no `data-flow-state` setting it under
  `web/src`, so a table cannot claim code that is gone.
- **Desk states** are not walked: the desk is dropped (D-56), and their ids
  stay only as history.

## Words on screens

Plain words: "key", "invitation", "inn", "room", "log out", "leave".
Halfling, never the other word. No names from the books or films.
