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
logout and request a code again. Sign out before switching to another address.
On a delivery failure or superseded send, request a fresh code within the
rate limits.

The browser cookie is opaque, host-only, Secure, HttpOnly and SameSite=Strict.
The pending cookie lasts up to ten minutes from its first issuance. Reissuing
an anonymous proof replaces the previous challenge within that window. A
signed-in browser can request re-verification for its own address, bounded by
its current session's expiry. Successful verification atomically consumes the
proof, resolves the verified address to one account, invalidates the old
browser credential and issues a fresh one. A session expires after one hour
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
