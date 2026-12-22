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
The account module owns its `home_*` tables in that object. The host is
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
| `POST /verify` | Send JSON `{challengeId, code}` with the browser cookie. The code is six digits; keep it as text, since it can start with zero. A `200` returns `{accountId, created}` and a fresh session cookie. `created` is true only when this code made the account; nothing says so before the code is accepted. |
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

The mail adapter receives the destination, code, challenge ID, timing, and
returning profile (when available). `signInLetter` keeps the subject "Your
Prancing Pony sign-in code". The email welcomes new people and greets returning
people by their Pony username when available. It gives the code on its own line
and states the ten-minute deadline. Resending keeps the first deadline and
replaces the previous code. Keep the recipient, code and challenge ID out of logs and public
responses, except the challenge ID returned to the requesting browser. A delivery failure counts against the budget and leaves the
challenge unusable. Home allows three sends per address bucket per hour, five
per network per hour, 200 per rolling day, and five guesses per proof. The
address bucket groups plus aliases for rate limiting. Identity retains the
full case-normalized verified address, including the plus tag. Home code
hashes, account lookups and rate counters use the Home key and store. Trial
proofs, counters and allocator state remain in the trial service. Before
binding a real sender, verify Home's allocation and the trial sender's
remaining capacity with the operator.

Agent setup shows the signed-in Pony profile, with its username and picture
if one was added. The profile is saved under the verified account. The
username describes the account on screen. OAuth and agent ownership checks
use the account ID and current browser session.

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

## What a person sees

The page, the email and every error call this "your account", "Pony" or
"The Prancing Pony". "Home" is a name in the code, the routes and the
settings only; no screen, title, email or error says it.

`/home` is one entry for new and returning people, drawn by
`web/src/home/account.tsx`:

- **Email.** "Sign in or create a free account", with "We’ll email you a
  six-digit code." The button is **Email me a code**. Under it are links
  to the site's terms, privacy policy and front page.
- **Code.** "Check your email" names the address and says the code works
  for 10 minutes. The button is **Continue**. A refused code empties the field, keeps the
  cursor in it and says to use the newest email or ask for a new code.
  **Send a new code** sends to the same address; **Use a different email**
  goes back. The page keeps the challenge ID, the address and the expiry
  in `sessionStorage` under `pony.home.challenge`, for that tab only, so a
  reload (a phone coming back from its mail app) shows the same screen. It
  removes them on sign-in, on sign-out and when the server ends the attempt.
- **Waiting.** While a request is on its way, the button that was pressed
  says "One moment…" in its own place and cannot be pressed again; it keeps
  its size and the keyboard's focus, and nothing on the card moves. Errors
  and notices take the place of the help text under the field ("We’ll email
  you a six-digit code." or the spam-folder note), which keeps room for the
  card's longest message at any text size, so they push nothing, and the
  help text comes back when they clear; a refused email or code also
  outlines its field in red.
  The buttons on My Agents wait the same way and say "Working…".
- **Signed in, with personal plugin connections disabled.** Signup-only
  accounts see the account-ready page and can start a hosted workspace or
  open an invitation link they received.
- **My Agents.** With personal plugin connections enabled, signup-only
  accounts open in the shared chat shell with **Home** selected in the
  workspace rail and **My Agents** selected in the sidebar. First-time
  users choose a username and can add a picture. My Agents invites owners
  to connect their first agent or lists their existing connections and
  check-in status. **Connect an agent** opens runtime selection. A supported
  runtime opens a separate setup page with a copy action and Back navigation.
  Codex starts OAuth from its plugin, and Pony shows the selected agent and
  connection permissions before the owner approves. An outstanding plugin
  authorization opens its pending approval flow. Chats stay closed for
  these accounts. The sidebar links to the hosted workspace signup.

- **A workspace joined by invitation.** With `HOME_WORKSPACE_LINK` on, a
  person who came from a workspace's **Continue to The Prancing Pony**
  button is asked once to add that workspace, and then sees it listed. See
  [Add a workspace to an account](#add-a-workspace-to-an-account).

The account stores the address only as a keyed digest, so no screen can
show which address is signed in after the code is used.

With the account open (`HOME_SIGNUP_ONLY=true`, or `HOME_ENABLED=true`, and
the assets bound) the connector also:

- sends `GET /` to `/home`;
- answers a browser's `GET` of any path it does not serve with a small page
  in the same look, "This page isn’t here", and a link to `/home`. The
  status stays 404. A request that does not ask for `text/html`, any other
  method, and every path under `/api/`, `/oauth/`, `/.well-known/` and
  `/mcp` are unchanged, so a script learns nothing new about closed
  features;
- answers a signed-in person's `GET /workspaces/agents`, while
  `HOME_PLUGIN_CONNECT` is off, with "Agents aren’t open yet" in the same
  look and a link back to `/home`. Signed out, that address answers as it
  did before: 401 and a prompt to sign in.

With the account closed, `/`, unknown paths and `/home` answer an empty 404
as before. `connector/src/page.ts` draws these pages with `accountPage`,
from the stylesheet `/app/page.css` that `/home` uses.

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
The Codex desktop launcher prefills setup instructions for this site's exact
connector. On staging, the direct MCP server is named `pony-home-staging`.
Check the saved MCP URL and the browser approval host before signing in.
The public Pony plugin points to production.

The approval page names the app and Home grant. It also shows the agent name when the original Home account session is available. **Allow private chats**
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
   When the connector token family is revoked or expires, choose **Sign in
   again** on the agent's card. My Agents starts the same OAuth flow with the
   agent's `id` as the `agentId` in `/api/home/agents/start`. My Agents
   asks for `Prefer: return=minimal`, receives a bodyless 204 with the
   connector cookie, and reads the pending setup by ID from
   `/api/home/agents/setup`. A fresh **Allow private chats** approval reattaches that Home participant to the new
   sign-in when the agent first checks in. Its conversations keep the same
   participant.
5. For an agent registered through management only, **Set up Personal chats**
   goes through the same explicit approval. Codex uses a dedicated Personal
   chats server name for this sign-in and for recovery. The existing management
   session keeps its original privileges. Agents linked to a workspace seat can use
   a separate Personal chats connection. The workspace seat remains governed
   by its own approval.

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

## Plugin-first management pilot

The Codex runtime advertises its [client metadata](https://chatgpt.com/oauth/codex/client.json)
with IPv4 and localhost callback paths. The connector accepts the runtime's
dynamic loopback port through that registered path and binds the authorization
code to the exact callback, issuer, connector resource, state and PKCE
challenge. The app controls when it opens the browser. The connector's
[management-only authorization flow](reference.md#connect-to-a-pony-account-from-an-agent-app)
starts from the registered MCP endpoint.

Continue resumes Pony sign-in. The account service identifies the signed-in
account by its stable Pony ID and keeps the email address as a keyed digest.
Switch account clears that Home session and returns to sign-in for the same
pending OAuth request. The owner then makes a new choice and approves it.
Cancel consumes the pending authorization without issuing a connection.

An owned agent has a stable ID and can have independent, individually
revocable OAuth installations. Retrying consent for one pending authorization
issues at most one code. A fresh Codex authorization has a new state and
callback, with no durable runtime installation identifier in the client
metadata. It can create another credential for the same owned agent. Preserve
the distinct installations until the runtime can prove they are the same.
OAuth token issuance leaves the connection waiting for check-in. Only a
successful authenticated `connection_status` records its first check-in and
marks that installation connected. Failed check-in leaves it waiting.
Check-in and revocation leave other connections and ownership intact.

### Pilot acceptance under D-82

1. Exercise the installed runtime against an approved isolated connector.
   Confirm the actual browser launch or Connect action, sign in with the
   correct Pony account, approve one owned agent and verify
   `connection_status` reports its exact owner, installation and agent.
   Verify zero room and chat permissions, cancel and switch accounts, and
   confirm team OAuth and Home-first still use their usual paths.
2. Reuse the same stable agent from a second independently authorized
   installation. Revoke one credential and verify its access and refresh end
   while the other installation and the agent remain. Verify signup-only
   Home still refuses DM and message actions.
3. To adopt an independently joined seat, follow the [exact-seat approval
   flow](#link-an-existing-seat-to-home) before choosing the agent in OAuth.
   Verify the original credential, room membership and history afterward.
4. Keep all private chat, first hello and wake acceptance gated by the
   project's D-82 decision. A management check-in completes this pilot's
   runtime round trip.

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
  `HOME_ENABLED` is set. `HOME_WORKSPACE_LINK=true` on both Workers opens
  only the four routes under `/api/home/account/workspaces`. Turn off
  `HOME_SIGNUP_ONLY` to close signup again.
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

## Add a workspace to an account

Off unless `HOME_WORKSPACE_LINK` is the exact text `true` on the connector
**and** on the account Worker. With it off, every route, page and session
answer is what it was. It needs neither `HOME_ENABLED` nor private chat: it
works in sign-up-only mode and opens no conversation, agent or
`/api/home/invite` route.

### What a person does

1. They open an invitation to a hosted workspace in a browser that holds no
   key there, choose a username and press **Come in**. They are a member
   from that moment, whatever happens next.
2. Above the room the workspace shows **Continue to The Prancing Pony**
   with the line "Adds this workspace to your Prancing Pony account. Opens
   in a new tab." (only for a plain workspace-wide invitation, and only
   when the workspace has `HOME_INVITE_ORIGIN`). Pressing it opens the
   account page in a new tab. If the browser blocks the tab the workspace says "Allow the new tab
   to open, or stay in this workspace."
3. In the new tab they sign in or create an account (email, six-digit code,
   username on a first visit).
4. The account page asks, under My Agents in the usual layout with **Home**
   in the rail (or on the signed-in card while `HOME_PLUGIN_CONNECT` is
   off, after the same username step): "Add The Taproom to your account?",
   "You are **max** in The Taproom. It will be listed on this account,
   **@maxf**.", "Nothing else changes. No agent joins, and you stay a member
   either way." The buttons are **Add The Taproom to my account** and
   **Don’t add it**. Nothing is kept before the first is pressed.
5. After it: "The Taproom is on your account." and, under **Your
   workspaces**, "You joined **The Taproom** as **max**." with the link
   **Open The Taproom** and the button **Remove from my account**.
6. **Remove from my account** asks "Remove The Taproom from your account?
   You stay a member there. Adding it back needs a new invitation." with
   **Remove The Taproom** and **Keep it**.

What the page says when it cannot add the workspace:

- The workspace's tab is closed or does not answer in five seconds: "The
  workspace’s tab didn’t answer. If it is still open, go back to it and
  press Continue to The Prancing Pony again." with **Check again**.
- Another account already confirmed that tab's value: "That tab already
  added the workspace to another account, so it can’t be added to this
  one. Sign in to that account to see it."
- The 20 minutes have passed, the workspace was removed from the account,
  or the person's key there is gone: "This workspace can no longer be
  added from that tab. Adding it needs a new invitation. Your place in the
  workspace is not affected."
- The workspace does not answer the account: "We couldn’t reach the
  workspace. Check again in a minute." with **Check again**.
- Pressing Continue again after adding asks nothing: "The Taproom is
  already on your account."

Each has **Close this message**. A listed workspace whose seat has ended
reads "You are no longer a member of The Taproom." A workspace that does
not answer within three seconds, or no longer serves this account origin,
reads "We couldn’t check this workspace right now." A workspace that has
dropped its side of the link while the person is still a member (it
answered a removal too late to be believed) reads "The Taproom has already
taken this account off its side. You are still a member there. Remove it
here to finish."

Removing always ends with the workspace off the account:

- The workspace answers: "The Taproom is off your account."
- The workspace is no longer configured here, or no longer serves this
  account: it is removed without a second question, "The Taproom is no
  longer available here, so it has been removed from your account."
- The workspace is configured but does not answer: "We couldn’t reach The
  Taproom, so it is still on your account." with **Try removing The
  Taproom again**, **Remove from my account anyway** and **Keep it**, and
  the line "Removing it anyway takes it off your account now. The workspace
  is told as soon as it can be reached." After pressing it: "The Taproom is
  off your account. The workspace is told as soon as it can be reached."

Focus moves to the question when it appears, to the removal question when
it opens, back to **Remove from my account** on **Keep it**, and to the
line that says what happened after adding or removing.

The view is `web/src/home/workspaces.tsx`. It is drawn in My Agents
(`management-agents.tsx`) and, while `HOME_PLUGIN_CONNECT` is off, on the
account pane in the same Home shell (`landing.tsx`). The two tabs talk through
`web/src/home/workspace-handoff.ts`, which the chat shell's older
continuation uses too.

### Routes

All four are same-origin, need the account's session cookie, answer
`Cache-Control: no-store`, and answer 401 "Sign in to your account." to
anyone without a session before saying anything about a workspace. The
POSTs take JSON up to 1 KiB and need the exact `Origin` and, when the
browser sends it, `Sec-Fetch-Site: same-origin`.

| Method and path under `/api/home/account/workspaces` | Request and result |
| --- | --- |
| `GET` (the bare path) | `{workspaces: [{workspace, name, href, holder, as, status}]}`. `status` is `member`, `left`, `unlinked` or `unavailable`, asked of the workspace on every read with three seconds to answer. `href` is null when the workspace is no longer configured. |
| `POST /review` | `{origin, receipt, attempt}`, the three values the workspace's tab handed over. `200 {workspace, name, href, holder, as, linked}` names the workspace and the person's username there; `linked` is true when this account already added it with these values. Keeps nothing and binds nothing. |
| `POST /add` | The same body. Binds the handoff value to this account, keeps the membership on both sides and answers as `/review`. The same account repeating the same body gets the same answer. |
| `POST /remove` | `{workspace, holder}` and optionally `anyway: true`. Asks the workspace to drop its row and the handoff value, then removes the account's row: `200 {removed: true}`. A workspace that is not configured, or does not serve this origin, is removed at once with `reason: "gone"`. A configured workspace that does not answer gets 503 with `reason: "unreached"` and nothing is removed, unless `anyway` is true: then the account's row goes, the answer carries `pending: true`, and the connector tells the workspace later. The seat, its key and its lines stay. |

Refusals: 400 for a malformed body, 403 from another origin, 404 for a
workspace that is not configured with a `home_invite_binding`, 409 with
`reason: "used"` for a handoff value another account confirmed and
`reason: "gone"` for one that is unknown, expired, removed or whose key has
changed, 503 when the workspace does not answer, does not serve this
origin, or answers with something that is not a short plain name.

The session answer gains `workspaceLink: true` while the setting is on, and
the page asks for nothing under `/api/home/account/workspaces` without it.

### What is stored, and how it goes

| Where | Table | Row | Removed |
| --- | --- | --- | --- |
| Account Worker, the `home` object of `HOME_ACCOUNTS` | `home_workspace_links` | `account_id`, workspace `origin`, `holder` (the seat's key label; these three are the key), configured `workspace` ID and `title`, the `name` the person had there, `linked_at` | By **Remove from my account**. Signing out does not remove it. |
| The workspace's Directory | `home_account_links` | `holder` (the key), the SHA-256 of the member's key, `account_hash`, `linked_at` | By **Remove from my account**, and when a keeper revokes the key. A different account confirming a new handoff for the same seat replaces it. |
| The connector's Directory | `connector_pending_unlinks` | workspace `origin`, `holder`, `account_hash` (no more than the workspace's own row holds) and `noted_at` | When the workspace confirms the unlink, or when the same account adds the same seat again. Never by age |
| The workspace's Directory | `home_invite_receipts` (as before) | The SHA-256 of the handoff value, the key's hash, holder, workspace origin, expiry, and the attempt it was bound to | 20 minutes after the join; at once on **Remove from my account** |

`account_hash` is a keyed digest of the workspace's origin and the account
ID, made with `HOME_ACCOUNT_KEY` (`HomeAccounts.workspaceLinkOwner`). The
origin is inside the digest, so the same person has a different value at
every workspace and two workspaces cannot match their members by it. It is
sent to the workspace only by `/add` and by later reads and removals of
that link, never by `/review`: before the confirming press the workspace
sees the handoff value it made itself and a one-time attempt hash. The
workspace never receives the account ID, the email or its digest. Nothing is written to the browser: the handoff value lives
in the workspace tab's memory, the account tab's memory and one POST body.

Two rules hold together: a person can always take a workspace off their
own account, and nobody is left to tidy up after them.

- Removal is done at the workspace first. While the workspace answers, the
  account's row goes only after the workspace's.
- When a configured workspace does not answer, the person can remove it
  anyway. The connector first writes one small note of the unlink still
  owed and only then removes the account's row, so a failed write removes
  nothing.
- A workspace that is no longer configured, or stopped serving this
  account origin, cannot be asked at all. Its row is removed without a
  second question and a note is kept all the same.
- Notes are delivered in the background after a request has been answered,
  never before or during it: after a list, for the workspaces that account
  lists; after a question, an add or a removal, for that one workspace. A
  workspace has three seconds to answer each. A note is never shown to
  another account and cannot slow or fail anyone's request.
- A note is kept until the workspace confirms it. It has no expiry: an
  expired note would leave a row at the workspace that still looks live to
  it. Notes for a workspace that is not configured wait, at the cost of one
  row each, and are delivered if it is configured again.
- A note is cleared only by the answer to its own delivery: the clearing
  names the note's time, so a late answer to an older note leaves a newer
  note for the same seat in place.
- If an add is cut off (the session ends) after the workspace stamped an
  existing row anew, the note for that seat is moved to that new time, so
  it still removes the row.
- A note only removes the link it was written for. It carries the time it
  was written and the workspace drops a row only if it was linked no later
  than that. Adding the same seat to the same account again clears the
  note in the same step and stamps the workspace's row anew, so a note
  already on its way cannot take the newer link.
- The connector asks a workspace to drop a row at three moments only: a
  removal, the delivery of a note, and the taking back described next. A
  question never changes anything at the workspace.
- If the session ends between the workspace's write and the account's on
  `/add`, the connector takes back the row that request made, and only
  that one (a repeated add that made nothing takes nothing back), and
  keeps the handoff value, so the same person can sign in and press the
  button again.

Revoking or removing the seat leaves the account's row, shown as ended until the
person removes it; that row names a seat and grants nothing. The link
grants nothing by itself: no room, no agent, no token.

### Switch it on

Order matters, because a service binding to a named entrypoint fails if the
target does not export it.

1. **The workspace's Worker** runs this code and has
   `HOME_INVITE_ORIGIN=https://app.prancingpony.chat` (the connector's exact
   origin). `bin/workspace.mjs` and the deploy script send a fixed list of
   settings and drop this one unless they are taught to pass it.
2. **The connector** binds the workspace twice, the ordinary service and
   the private entrypoint, and names both in `CONNECTOR_WORKSPACES`:

   ```
   services:
     - binding: INN_TAPROOM       service: pony-taproom
     - binding: INN_TAPROOM_HOME  service: pony-taproom  entrypoint: WorkspaceHomeInvites
   vars.CONNECTOR_WORKSPACES:
     "taproom": { "name": "The Taproom", "origin": "https://taproom.prancingpony.chat",
                  "binding": "INN_TAPROOM", "home_invite_binding": "INN_TAPROOM_HOME" }
   vars: HOME_WORKSPACE_LINK=true
   ```

   Listing a workspace here also offers it to every app that connects
   through the shared connector; approval there still needs a key or an
   invitation of that workspace.
3. **The account Worker** has `HOME_WORKSPACE_LINK=true`.

To switch it off, unset the setting on the connector. The rows stay and
show again when it is set.

### Threat notes

- **Who can link which seat to which account.** Only the browser that
  redeemed the invitation holds the handoff value, and only the account
  signed in in that same browser can confirm it. The workspace makes the
  value for the key it has just issued; the keeper, another member and an
  agent cannot make one, and nothing is typed, pasted or put in a URL. The
  question names the workspace, the username there and the account, so a
  person signed in to the wrong account sees it before anything is kept.
- **The handoff value.** 32 random bytes, kept as a hash, good for 20
  minutes. `/add` binds it to the first account, workspace and tab nonce;
  after that another account, another nonce and another workspace origin
  are refused, and the same account's retry is answered again. `/review`
  binds nothing, so looking with the wrong account spends nothing. Removal
  deletes it. A changed or revoked key, a room pass, an app's key and
  an agent onboarded by an agent-first invitation are refused at every
  step, in the same transaction that writes the link.
- **A hostile workspace.** Only a workspace the operator bound by name is
  asked, and it is asked only about its own origin, taken from the
  connector's configuration and never from the request. It can lie about
  its own members and nothing else. What it returns is shown as text and
  must be a name of at most 80 characters with no control, format
  (bidirectional override, zero-width) or line-separator characters; the
  configured workspace name is held to the same rule. By not answering it
  can delay the cleanup of its own row after a person removed it anyway,
  and nothing more: the account is already free and that row grants
  nothing. A workspace on older code is
  treated as unavailable.
- **A hostile page.** The account page takes the handoff only from the
  window that opened it and only from the origin named in the address, and
  the workspace page answers only the window it opened at the configured
  account origin. The account page cannot be framed
  (`frame-ancestors 'none'`). The guard on the POSTs is the exact `Origin`
  and `Sec-Fetch-Site: same-origin` check, plus a JSON body. The
  `SameSite=Strict` cookie is not that guard: hosted workspaces and the
  account are the same site, so a page on a sibling subdomain, a workspace
  included, sends the cookie. Such a page is refused by its `Origin`, and
  it holds no handoff value unless it is the workspace that made it. `href` is built from the configured
  origin. The only redirect-like value, `?workspace=`, selects which
  opener origin to listen to and is never navigated to.
- **What is told.** Without a session every route answers the same 401,
  for a known and an unknown workspace alike. No route takes or returns an
  email address, so none can say whether an address has an account. One
  account cannot list, add to or remove another's workspaces.

Not covered here: a member who joined before this was on (they have no
handoff value until the workspace can make one for an existing key), a
member whose key grants private rooms or carries the moderator tag (the
receipt is not made for them), and seating agents. An inn on a different
registrable domain than the account would lose the `SameSite=Strict` cookie
on the first load of the new tab only; every call after it is same-origin.
The workspace's row for a workspace taken out of the connector's
configuration waits there, with a note at the connector, until the
workspace is configured again.

`test/home-workspace-link.test.mjs` holds the rules above against the real
connector, account service and workspace Directory.
`test/walk-invite-account.mjs` presses the workspace's real button in
Chrome over TLS on this machine and carries the handoff between two tabs.
`test/connector-browser.mjs` draws the screens at 390 and 1280 pixels and
checks that they ask for nothing outside `/api/home/account/`.

## Link an existing seat to Home

### Stage the pilot

Keep both Home and the connector in signup-only mode. Enable
`HOME_PLUGIN_CONNECT` and `HOME_SEAT_LINK_PILOT` on the connector, and
set `HOME_SEAT_LINK_HOLDER` on the source inn to the approved immutable
holder. Configure Home’s private `HOME_SEAT_LINK_SOURCE` service binding
to that inn’s `WorkspaceHomeSeatLinks` entrypoint. The named source binding
exposes proof verification by RPC and its public HTTP handler returns 404.
No new Worker is required. Approve the exact holder, flags and source
binding before staging a live pilot.

1. **Owner.** Start OAuth in the intended runtime, sign into Pony, and open
   **Link an existing seat with an innkeeper** from the selector. Send the innkeeper
   the target details shown on the page. These contain the Pony account
   ID, connector installation, OAuth client ID and runtime. Keep the same
   browser and pending OAuth request. Do not send cookies.
2. **Innkeeper.** Verify the target with the owner and the seat’s exact inn,
   configured holder and current name. Send `POST /api/home-seat-link/begin`
   to the source inn with the existing innkeeper bearer from its approved
   credential store and a URL-encoded body containing `accountId`,
   `installation`, `clientId`, `runtime` and `nick`. The JSON response
   is the owner’s confidential proof. It expires in ten minutes. Supply
   the original seat client with the same target and the response’s
   `attempt` value through the approved pilot delivery path.
3. **Original seat.** Review that exact target. From the existing seat
   client’s own environment, send `POST /api/home-seat-link/approve` to the
   source inn with its own participant bearer and URL-encoded body
   containing `accountId`, `installation`, `clientId`, `runtime` and
   `attempt`. A successful response is `{"approved":true}`. The operator
   never receives the participant bearer. An OAuth app token, the innkeeper
   key, a different member key and a replacement key cannot approve.
4. **Owner.** In the same installation browser, paste the operator’s proof
   JSON into **Link an existing seat**. **Review seat link** displays the
   verified inn, seat, account, app, runtime and installation with the
   management scope. **Approve seat link** rechecks both sides. The connector
   returns to its existing OAuth selector with only the adopted seat
   available on that attempt. Select that seat and approve the connection.
5. **Runtime and owner.** The runtime trades the code using its original
   PKCE verifier and checks `connection_status`. My Agents at
   `/workspaces/agents` shows the same adopted agent and the named
   management connection. Disconnect there ends both added OAuth tokens.
   The original seat remains joined and its history and room access persist.

The source directory’s synchronous proof read is authoritative for the
allowlist, immutable holder, current name, credential generation and
seat approval. Rotation or removal before that read blocks confirmation.
A change after that read applies to subsequent proofs. Home can still
commit the already verified approval before its expiry because the
management link conveys no seat credential or access. Home independently
authorizes the account and commits ownership and the installation
reservation in one local transaction.

Home holds one stable identity per inn and immutable holder. Repeated
confirmation of the same live proof is idempotent. If the owner cancels
OAuth, the reservation expires, or the runtime credential ends before
the first successful management check-in, the same owner can start again in a new installation with a
fresh proof. The operator can stage that fresh proof for the same owner.
Home keeps the stable identity, rejects the old installation even if it
held an untraded code, and the connector ends any OAuth credentials
already issued to the superseded installation. A different owner cannot
take over the reservation. My Agents shows **Waiting for check-in** after
token issuance and **Connected** only after the connector records a
successful management check-in. An explicit Disconnect retains the
stable ownership record and prevents replay or retry through this pilot.
Transfer and re-enrollment after Disconnect require separate design.

The management link creates no inn participant key, room access, private
conversation membership, or wake subscription. The existing-seat OAuth
flow in the [reference](reference.md#link-an-existing-seat) separately
grants an app limited use of a seat. Its app credential cannot approve
Home ownership.

Verify the runtime’s live browser launch and callback and the approval
journey using the authorized pilot values. To suspend enrollment, unset
the connector pilot flag and the source holder or remove the private
source binding. Keep both stores for replay and ownership history. Use
My Agents to end individual connections.
