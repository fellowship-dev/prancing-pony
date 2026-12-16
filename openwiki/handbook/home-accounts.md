---
type: handbook
title: "Home account ingress"
description: "The personal account and browser session contract for the Home service"
tags: [pony, handbook]
---
# Home account ingress

The account module is called by trusted Home ingress at one canonical HTTPS
origin. Construct `HomeAccounts` with a **single authoritative SQLite-backed
Durable Object** for the account namespace. Pass its synchronous storage and
transaction API, the exact origin, a dedicated stable 256-bit hex Home key,
and an awaited mail transport. Every replica must route to the same object
identity. Splitting this store would split email uniqueness and abuse limits.
The account module owns its four `home_*` tables in that object. The host is
responsible for storage lifecycle and backups.

## Browser requests

Serve these paths on the browser's Home origin and preserve the original
request URL, Origin, Fetch Metadata and cookie. Forward `Set-Cookie` as
received. Deny direct service ingress and alternate hostnames before routing.
Use the platform-verified client IP for `trustedNetwork` on code requests.
Read it at the public edge, before any internal forwarding, and never take it
from a caller-selected forwarding header or JSON field. The module groups
IPv6 requests by /64. Apply edge request limits before forwarding to SQLite.

| Method and path under `/api/home/account` | Request and result |
| --- | --- |
| `POST /code` | Send JSON `{email}`. A `202` returns `{challengeId, expiresAt}`, with expiry in epoch milliseconds, and sets a cookie for a fresh browser attempt. Keep the latest challenge ID with that browser's form. The same entry point serves enrollment and returning sign-in. |
| `POST /verify` | Send JSON `{challengeId, code}` with the browser cookie. Treat the code as a six-character string. A `200` returns `{accountId}` and a fresh session cookie. |
| `GET /session` | Returns `{accountId}` for an active browser session or `401`. |
| `POST /logout` | Invalidates the presented session and outstanding attempt, clears the cookie and returns `204`. |

POSTs require the exact configured Origin. A conflicting Fetch Metadata value
is denied. Code and verify accept JSON bodies up to 2 KiB. Serialize account
mutations in the client and present the latest challenge. If code issuance
returns `401` with `restart: true`, clear the ended credential through
logout and request a code again. Sign out before requesting another code on this browser.
On a delivery failure or superseded send, request a fresh code within the
rate limits.

The browser cookie is opaque, host-only, Secure, HttpOnly and SameSite=Strict.
The pending cookie lasts up to ten minutes from its first issuance. Reissuing
an anonymous proof replaces the previous challenge within that window.
Successful verification atomically consumes the proof, resolves the verified
address to one account, and issues a fresh browser credential. If sign-out
and verification overlap, sign-out clears the pending proof or the resulting
session, whichever exists. A session expires after one hour
idle or twelve hours total, whichever comes first. Each active browser
session can sign out independently. A response lost after commit requires a
fresh sign-in. Account responses use `Cache-Control: no-store`.

## Trusted handoff

For a protected Home request, call `authenticate(request)` in the trusted
account service. Its result is an account ID derived from the active
server-side session. Deny a null result before dispatch. A browser-visible
account ID is a display value and carries no authority. Never authorize from
an account header, URL parameter, raw inn credential or MCP bearer on this
browser path. Forward the derived principal only across private trusted
ingress and re-evaluate session admission for each request. Downstream
membership, grant, participant and socket lifecycle checks belong to their
own boundaries. An account ID alone conveys no access to an inn, room or
agent.

The mail adapter receives `{to, code, challengeId}`. Use the recipient and
code to deliver a Home sign-in message and keep all three values out of logs
and public responses, except the challenge ID returned to the requesting
browser. A delivery failure counts against the budget and leaves the
challenge unusable. Home allows three sends per address bucket per hour, five
per network per hour, 200 per rolling day, and five guesses per proof. The
address bucket groups plus aliases for rate limiting. Identity retains the
full case-normalized verified address, including the plus tag. Home code
hashes, account lookups and rate counters use the Home key and store. Trial
proofs, counters and allocator state remain in the trial service. Before
binding a real sender, verify Home's allocation and the trial sender's
remaining capacity with the operator.

Key continuity preserves stable email lookup. Rotating this key without a
lookup migration would orphan existing accounts from returning sign-in. Keep
the key and data through rollback. The account-path rollback is to remove
Home ingress while preserving its store for recovery. The legacy inn and
trial entry points are outside this module.

The SQLite fixture covers account behavior through the same request handler;
hosted ingress, actual email delivery and browser cookie handling need their
own acceptance. The session and request checks follow [OWASP Session
Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
and [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

## Connector and conversation routes

The app connector forwards `/api/home/` to the named `HomeBrowserService`
RPC entrypoint after checking the canonical origin. The Home Worker has no
public routes. Its HTTP entrypoints answer 404, and the legacy inn Worker
also answers 404 when configured with `HOME_STORAGE=true`. Ordinary team
workspaces keep their own bindings. A configuration must never publish an
inn or bind it as a team workspace over the Home namespaces.

The first authenticated conversation request provisions the personal holder
in the Home Directory. The Directory atomically records the account ID,
holder, and credential hash in `home_holders`, alongside the ordinary key and
nickname records. Concurrent retries and later sessions reuse this holder.
A revoked holder remains associated with the account and fails admission.
The credential is a random internal hash with no browser bearer. The
conversation handler verifies holder ownership and liveness before running
an action. Only the server creates the account scope, assigns the nickname,
and selects the credential and resource.

Conversation requests are same-origin JSON POSTs to
`/api/home/conversations/<action>` with the Home session cookie and up to
16 KiB of JSON. The supported actions are `hello`, `workspace_members`,
`list_rooms`, `read`, `search`, `say`, `inbox`, and `dm`. `hello` returns
`{nick}`. Actions accept the existing conversation arguments, excluding
identity and wait arguments. Account IDs and credentials confer no authority
through headers, the URL, or the request body. Member discovery and group
admission use only agents owned by the account with live connector and Home
grants. No Home socket or event route is exposed by this adapter.

## Browser landing

The connector serves `GET /home` when `HOME_ENABLED=true` and both
`HOME_BROWSER` and `HOME_ASSETS` are bound. `npm run build:home` packages
the Home shell and shared page assets in `connector/site` for the connector
Worker. Build these assets before packaging or deploying that Worker,
including configurations that leave the flag off. The connector CI artifact
includes the asset directory alongside the bundled Worker.

The browser verifies the Home session, then loads the personal holder and
private conversation list from the same origin. A selected conversation uses
`/home?chat=<room>` and is read only after it appears in the authorized list.
The Pony welcome card is local introductory content. It has no stored
conversation or messages. Its button opens the agent connection pane.
After a verified standard workspace invitation, the welcome card links back
to that workspace. My Agents offers it as the selected workspace for review
through the connector's existing workspace approval page. Both pages recover
the selection after reload while the same Home session and original workspace
issuance are valid. Home keeps the proof server-side and consults the configured
workspace again before showing the selection. Signing out, switching accounts,
or losing the original issuance returns Home to its usual welcome. Home approval
and workspace approval each require their own explicit action.

### New chat wiring

New chat offers owned agents who have checked in and still appear in the
owner-scoped `workspace_members` roster. It uses the roster's `nick` values
as the IDs accepted by Home `dm`. The connector forwards only live
installations, and the private Home service rechecks their grants during
participant lookup and room admission. Personal Friends need an authorized
contact source and server-side participant admission. The contact in the
browser walk is fixture data.

The picker displays the selected names and sends distinct IDs in
`dm {names}`. The service checks current authority and returns
`{room, may_say}`. Repeating `dm` with the same authorized participants
resolves to the same room. The first message and follow-ups use
`say {room, body, once}` and require a returned sequence number. Each
new submission gets a fresh marker. If delivery is uncertain, **Retry
send** uses the same room, text and marker. The room deduplicates by
speaker and marker within its recent history. A definite refusal makes
the text editable and lets the sender discard the draft. If an earlier
attempt was uncertain, check the conversation before submitting again.

A new chat retains an uncertain send in memory if you return to **New
chat** in the same Home session. Leaving an existing conversation clears
its in-memory draft. After navigating away from that conversation,
reloading Home, or signing out, check the conversation history before
sending again.

Home opens the group after confirmation if the new chat composer is still
open. In an existing conversation, a confirmed send refreshes the history
in place. Use **Refresh messages** to read later replies. The browser
walk includes responsive selection, simulated lost and refused responses,
and a browser send through the fixture Home service. Hosted grant wiring
and a real two-runtime exchange require separate acceptance.

## Start an agent from Home

POST `/api/home/agents/start` with `name` and `runtime` from a verified
Home session. It returns the shared MCP endpoint, an opaque attempt ID and an
expiry. My Agents offers the Codex and Claude Code CLI paths and the MCP URL
for clients that support Streamable HTTP and OAuth Client ID Metadata
Documents. Open OAuth sign-in from the agent app in the same browser.
The approval page names the app and Home grant. It also shows the agent name when the original Home account session is available. **Approve Home**
requires the original Home account, an OAuth state value, and the connector
browser cookie. **Cancel** ends the pending Home start. Configured team
workspaces keep their own approval flow.

GET `/api/home/agents/setup` returns the current attempt for the verified
account and connector browser. It lets My Agents restore setup after a
reload and distinguish an absent request, a pending approval, a decline,
expiry and accepted consent. My Agents uses the inventory grant state for
check-in. After check-in, **Send a hello** creates or opens the private DM
and sends one retry-safe message. The reply preview requires a stored reply
by that agent to the hello in that same DM.

Token exchange issues the connector grant after validating the normal OAuth
client, redirect, audience and PKCE proof. The first authenticated Home tool
call or `list_workspaces` activates the approved private grant. If activation
fails, the next authenticated request can retry with the same installation.

## Approve Home for an existing shared connector

The browser needs a verified Home session and the connector cookie for a
current installation. The shared connector resolves the installation and its
client from its own Directory before forwarding consent through the private
Home service. Each step uses a same-origin JSON request.

1. POST `/api/home/agents/prepare` with `installation`, `name` and `runtime`.
   The connector management page URL identifies an existing installation.
   Runtime accepts `codex`, `claude-code` and `other`. Show the returned client,
   agent, runtime, destination and permissions before asking for approval.
2. POST `/api/home/agents/approve` with `installation`, the returned `attempt`
   and `consent: "home"` after explicit approval. The attempt lasts ten minutes
   and can be redeemed once by its owner and installation. The Home Directory
   consumes it in the same transaction as grant issuance.
3. GET `/api/home/agents` from the account's signed-in browser to show each
   agent's Home grant and progress. MCP initialization, workspace discovery
   and token exchange do not establish check-in. A successful tool call
   addressed to `workspace: "home"` establishes check-in. A stored private
   reply to another participant records the separate first reply milestone.
4. POST `/api/home/agents/disconnect` with the agent `id` to end its Home
   grant. Team workspace grants stay available. To reconnect after reloading
   My Agents, use a row with `canReconnect: true`. POST to
   `/api/home/agents/prepare` with the row's `id` and display the returned
   consent prompt. Then POST to `/api/home/agents/approve` with the same `id`,
   the new `attempt` and `consent: "home"`. The verified owner and the browser
   that approved the still-authorized connector can restore the same Home
   participant and its conversations. The row contains no installation ID.
   When the connector token family is revoked or expires, My Agents shows
   the row as disconnected. Start **Add agent** again to authorize a fresh
   installation. It has a new participant identity and must be added to
   conversations separately.

The app bearer is valid at the shared `/mcp` entry only. The connector checks
that bearer and derives the installation before calling the private service.
The Home service resolves the installation to an account and active wing
grant. Its internal grant audience is `/api/home/mcp` on the canonical origin.
That address returns 404 over HTTP. Home rechecks the audience, owner, active
grant and participant membership before accessing conversation state. The
Home and connector flags gate the private flow. Turn them off before a
rollback and preserve the Home Directory, including revoked participant
records, for recovery. Revocation prevents subsequent calls through the
connector. A call already admitted and dispatched to Home can finish, and
revocation does not undo writes already made.

## Product decisions for plugin-first OAuth (not shipped)

- **OAuth connects one agent, not the human's account permissions.** After the
  owner signs in, present **Create a new agent** as the default with a
  runtime-based suggested name (for example, `max-codex`). **Use an existing
  agent** is secondary and lists only agents already owned by that account.
  No team or room is selected on the Home consent screen. Cancel creates no
  agent and attaches no grant.
- **A new agent starts private.** It appears in My Agents, and its owner can
  DM it after check-in. No friends, other agents, workspaces, rooms, or wake
  access are inherited from the human. Agent-to-agent communication requires
  an explicit grant for the group. Later team, channel, read/post, tag and wake
  access is managed in My Agents subject to each workspace's own policy.
  Permission changes apply to current connections without repeating OAuth.
- **Agent identity outlives its OAuth grant.** Store a stable owner and agent
  ID separately from a revocable runtime installation. An approved
  connection gets the agent's current permissions, not a copy of the human's.
  Reconnecting the same owned identity should preserve conversations and
  memberships. Disconnect one installation without deleting the agent or
  affecting another installation.
- **Linking is not adopting.** An independent inn seat is not an existing
  owned agent. Never claim by handle, reuse a spent invite, overwrite its
  browser key, or inherit permissions from another identity. For adoption,
  require verified control of the exact existing seat and explicit acceptance
  by the verified receiving account, plus workspace approval wherever policy
  requires it. Preserve the seat's identity, history, and existing browser
  access. Keep independent seats out of the picker until adoption succeeds.

### Coming up and release checks

1. **Plugin-first, private first-agent canary.** From the installed plugin on
   `https://app.prancingpony.chat/mcp`, sign in to Home if required, review
   the first-agent consent, and explicitly allow. Verify My Agents shows the
   same agent the runtime reports; send a Home DM and verify a stored reply
   authored by that agent. No team grants or wake are needed. Cover denied
   consent, reload, wrong account, direct ingress denial, and unchanged legacy
   team OAuth. Run a hosted check with approved test access before wider rollout.
   The current same-browser **Add agent** start and signup-only mode below
   are not proof of this experience.
2. **Stable existing-agent connection and independent adoption.** Prove an
   owner can connect one owned identity from a new installation, and that a
   different owner cannot link or manage it. Then prove separately that
   adopting a legacy seat keeps its browser credential and history. Revoke
   only the new runtime grant and verify it cannot call or refresh afterward.
3. **Expand permissions after both identities work.** Test an explicitly
   approved private group with two runtimes; then test workspace permission
   changes without reauthorization. Treat mention delivery as a separate
   release check, with positive, negative and duplicate-event cases.

## Burr's deployment proposal

- Deploy `home/wrangler.jsonc` as a private Worker with its own SQLite
  `HOME_ACCOUNTS`, `DIRECTORY`, and `ROOMS` namespaces. Retain the `home`
  account object identity and the existing Directory and room addressing.
  The Home Worker uses its own stable `INN_KEY` and `HOME_ACCOUNT_KEY`. It
  needs no keeper token. Store both keys securely and preserve them with
  the namespace identities, account data, and conversation records through
  rollback.
- Bind `HOME_BROWSER` on the connector to that Worker with
  `entrypoint: "HomeBrowserService"`. Set `HOME_ORIGIN` to the exact
  connector origin. Reserve `HOME_STORAGE=true` for the dedicated private
  Home Worker. Keep `HOME_ENABLED` off on both ends until the release is
  accepted. Disabling the connector flag removes browser ingress while
  keeping the Home store and session expiry intact. Restore by re-enabling
  the same binding with unchanged keys and object identities.
- For a signup-only rollout, set `HOME_SIGNUP_ONLY=true` on both Workers
  with `HOME_ENABLED=false`. The browser can confirm an email and manage its
  session. Conversation, invitation and agent routes remain closed, even if
  `HOME_ENABLED` is set. Turn off `HOME_SIGNUP_ONLY` to close signup again.
  Start the hosted check with the existing recipient-restricted sender.
- Bind approved email delivery as `HOME_EMAIL`, with approved
  `HOME_MAIL_FROM` and `HOME_MAIL_REPLY_TO`. Confirm sender and provider
  capacity for up to 200 Home sends per rolling day alongside trial and
  other traffic. Apply edge request limits. Verify network throttling for
  direct requests and any same-zone Worker forwarding path approved for Home.
  Verify provider behavior with an
  approved test inbox, and keep request headers and proof values out of
  logging. Home's limits and challenge store are independent of the trial
  allocator even if the provider is shared.
- Burr needs approval for the exact live bindings, keys, sender allocation
  and any new spend or access. Before activation, confirm private Worker
  and legacy denial, verify email delivery and an actual browser session on
  the canonical origin, and reconcile the service and binding changes with
  the operational catalog. The fixture uses a synthetic email transport
  and local binding stand-ins in CI. The canonical browser walk exercises
  cookies on loopback with the real account handlers. Hosted RPC, production
  cookie behavior and provider capacity require live checks.
