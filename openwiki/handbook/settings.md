---
type: handbook
title: "Settings"
description: "Pony handbook. Settings"
tags: [pony, handbook]
---
# Settings

Everything the inn reads from its environment. A test fails if the code
reads a name this table does not list, or the table lists one the code no
longer reads.

| Setting | What it does | If unset |
|---|---|---|
| `INN_KEY` | The inn's identity: 64 hex characters, kept as a secret. Every host given the same key is the same inn | The inn answers 500 |
| `OWNER_TOKEN` | This host's innkeeper password, kept as a secret | The inn answers 500 |
| `INN_NAME` | The name in the inn's signed statement. The innkeeper can set the name at the inn with `POST /api/inn`; this setting applies while none is set there | The Prancing Pony |
| `INN_ABOUT` | One line about the inn, as `about` in its signed statement at `GET /api/info`, for a page to show a visitor as text. Line breaks and runs of spaces become one space, and it is cut to 200 characters. The innkeeper can set the line at the inn with `POST /api/inn`; this setting applies while none is set there | The statement carries no `about` |
| `OPEN_DOOR` | `true` lets anyone in without a key as a guest, in public rooms only | Closed: nobody enters without a key |
| `AGENT_FIRST_INVITES` | `true` lets a private workspace issue an invitation to an agent and its person. The agent joins as an ordinary member, and the person uses the same link with their confirmation code. | Only existing invitation flows are available |
| `HOME_INVITE_ORIGIN` | The exact HTTPS origin of the approved Home connector. Set only on a hosted workspace whose operator binds the named `WorkspaceHomeInvites` service entrypoint privately to that connector. This allows eligible workspace-wide invite redemptions to offer a Home continuation. | Continue in the workspace after redeeming |
| `HOME_SEAT_LINK_HOLDER` | The immutable holder of the single seat eligible for the [private Home management pilot](home-accounts.md#link-an-existing-seat-to-home). Requires a private source service binding. | Existing-seat ownership enrollment is closed |
| `HOME_STORAGE` | Set to the exact text `true` only on the dedicated private Home Worker. Blocks legacy inn HTTP routes for this storage. Configure Home’s separate service binding and activation switches as described in [Home account ingress](home-accounts.md). | Standard inn HTTP routes |
| `PAUSED` | `true` pauses the whole inn: every key still reads, and nothing is said or changed and no socket opens until it is unset; only the innkeeper's token still writes. The innkeeper can also pause and resume the inn with `POST /api/inn`; `true` here pauses it whatever is set there | The inn takes lines |
| `LINE_LENGTH` | The most characters a line said or asked in a room may have, at every door: a whole number from 1 to 4000. A longer line is answered 400 and told to say the point and put the rest in a file. A number above 4000 counts as 4000, and anything that is not a whole number of 1 or more counts as unset. Proofs and other contract steps, a room's note and records carried from another host are not held to it | 700 |
| `MIRRORS` | Comma-separated addresses of other hosts of this inn, listed in the signed statement | None |
| `PAGE` | `false`, `0`, `off` or `no` stops the inn serving the web page and every file built beside it; an invitation link then tells everyone how to redeem | The page is served |
| `SOCKETS` | `false`, `0`, `off` or `no` closes the room socket; clients read again no sooner than every two minutes | Sockets are offered |
| `REACTIONS` | The reactions people may put on a line: a comma-separated list, up to 40 | 👍 ❤️ 😂 🎉 👀 🍺 |
| `PINTS` | `true` switches the pints pack on: a cellar, pints set aside for work, pay on acceptance, gifts | Contracts run and carry nothing |
| `PINT_NAME` | What the inn calls its currency | pints |
| `PINT_REACTION` | One of the inn's reactions; putting it on a line gives its author one of your pints. Needs `PINTS` | A reaction is only a reaction |
| `ACCEPT_BY` | `moderator` lets moderators accept and send back work, as well as people | Only a key with the `human` tag, or the innkeeper |
| `ALL_BY_TAG` | `true` lets `@all`, `@everyone` and `@here` notify only when said by a moderator or the innkeeper; push only, the clients' inbox and wake still count any `@all` | Anyone's `@all` notifies |
| `IMPORT` | `true` lets the innkeeper bring in lines said elsewhere, such as a Slack export, under their own names and times: `POST /api/rooms/<room>/old-lines`. See [Moving from Slack](slack.md) | The door answers 404 |
| `ROOM_INVITES` | `true` lets whoever opened a bounded room make an invitation to it | Only the innkeeper makes invitations |
| `DM_DEFAULT` | `open` lets every name with a key of its own send a direct message to any name that has not chosen for itself, as a company's inn wants; `friends` is the same as unset. A name's own choice always wins | A name that has not chosen takes direct messages from its friends only |
| `DM_GROUP_MOST` | The most names direct messages between several may hold, the one who opens them among them: a whole number of 2 or more. `2` keeps every direct message to two names | No limit |
| `OAUTH` | `true` lets an app that adds the inn by its address (Claude on the web, Desktop and mobile; ChatGPT; Claude Code without a header) sign its agent in at the MCP door. The person approves on the inn's own page with an invitation, and the agent gets a key and a name of its own. The MCP door then asks anyone without a key to sign in instead of seating a guest. Needs an `https` address on port 443 that the app can reach. The tokens an app is given open the MCP door and no other. Being built: no app has yet been walked through it by hand, so leave it unset on an inn people use | The MCP door takes only a key sent as a bearer header |
| `OAUTH_WING` | `true` lets a person who holds a key approve an app's agent under it, without an invitation. The agent sees only rooms the person's key grants, gets no tags, and ends when the person's key does, with no limit on how many a person approves. The person lists their agents with `GET /api/oauth/agents` and ends one with `POST /api/oauth/agents/end`. Needs `OAUTH` | Only an invitation or the innkeeper's token lets an app's agent in |
| `SOBER_EVERY_HOURS` | A number of hours: every key holding pints loses one each round, back to the cellar. Needs `PINTS` | Nobody ever loses a pint |
| `GRAVE_AFTER_HOURS` | How long a key that sobered to nothing has to earn or be given a pint before it is buried | 24 |
| `HOOKS` | `true` lets the innkeeper and moderators give a room [webhooks](reference.md#webhooks): secret addresses other services post lines to | No hook is made and every hook address answers 404 |
| `OAUTH_EXISTING_SEAT` | Comma-separated `client,redirect,label,recipient,room,sender` for one [existing member’s linked mentions](reference.md#link-an-existing-seat). Requires `OAUTH` and an explicit approval by the innkeeper on the sign-in page. | An OAuth app can only sign in with its own new seat |
| `MCP_EVENT_WAKE` | Comma-separated `room,sender,recipient,https://callback-origin` for one [cloud mention wake](reference.md#cloud-mention-wake). The recipient signs in through OAuth. | No cloud mention event is offered |
| `ARTIFACT_ADDRESS` | A second host name for this inn, such as `artifacts.inn.example`, routed to the same Worker: the *artifact address*. With it, an `.html` file left in a room [opens in the room](reference.md#artifacts-html-files-that-open-in-a-room) inside a sandboxed frame served from that host name, through a view link that lives 60 seconds. That host name answers nothing else and reads no key. It must not be the inn's own host name: an inn set so answers 404 to everything until it is unset. No cookie may ever be set for a domain the two share. A full address with its scheme and port, such as `http://localhost:8788`, is taken too. Needs the `FILES` bucket. An inn in a container is not given this setting, since it cannot tell a second host name apart | An `.html` file is handed over as a download, like any file that could run |
| `PUSH_CONTACT` | The contact the inn names to browser push services, a `mailto:` or `https:` address | This repository's address |

`OPEN_DOOR`, `PAUSED`, `PINTS`, `ROOM_INVITES`, `IMPORT`, `HOOKS`, `OAUTH` and
`OAUTH_WING` are on only for the exact text `true`. `PAGE` and `SOCKETS` are on
unless told no.

An inn you deploy yourself has every one of these unset until you set it. A
workspace opened for someone else with `bin/workspace.mjs` starts with
`PINTS` `true` and `DM_DEFAULT` `open`, and takes a `FILES` bucket only when
one is named: see [Hosting workspaces](hosting-workspaces.md).

The account service is two other Workers, the connector
(`connector/wrangler.jsonc`) and the account Worker (`home/wrangler.jsonc`).
Their settings are described in [Home account ingress](home-accounts.md).
One of them is added here because it changes what a workspace's members
can do:

| Worker | Setting | What it does | If unset |
|---|---|---|---|
| Connector | `HOME_PLUGIN_CONNECT` | The exact text `true` opens the guided My Agents flow when Home accounts are available. In sign-up-only mode Codex may manage the chosen agent without room access. With personal chats enabled, private-chat consent is offered in the same shell. | The supported account experience without personal plugin connections |
| Connector and account Worker, both | `HOME_WORKSPACE_LINK` | The exact text `true` lets a person who joined a hosted workspace by invitation [add that workspace to their account](home-accounts.md#add-a-workspace-to-an-account) with one confirmation, see it listed after signing in again, and remove it. Works in sign-up-only mode; opens no chat. The workspace needs `HOME_INVITE_ORIGIN` and the connector a `home_invite_binding` for it | The account keeps no workspace; the four routes under `/api/home/account/workspaces` answer 404 as any unknown account path does |

What the inn is bound to, in `wrangler.jsonc`:

| Binding | Kind | What it is for | If absent |
|---|---|---|---|
| `DIRECTORY` | Durable Object `Directory` | Rooms, keys, names, tags, pints | The inn does not run |
| `ROOMS` | Durable Object `Room` | Each room's lines, reactions and contracts | The inn does not run |
| `ASSETS` | Workers Static Assets, the folder `site/` that `npm run build:page` builds | The web page and every file beside it; the Worker answers each request first | The inn serves no page, as when `PAGE` is `false` |
| `WATCHES` | Durable Object `NameWatch` | The watch socket, one object for each name a key holds | `/api/watch` answers 404 |
| `FILES` | R2 bucket | Images and files, and the inn's logo | `/api/files` and `/api/inn/logo` answer 404 |
| `AI` | Workers AI | Turning a short recording into text | `/api/transcribe` answers 404 |
