# Standard invite continuation to Home

A fresh browser accepting a local workspace-wide standard invitation redeems
once and stores the key on the workspace origin. The workspace then offers
**Continue to The Prancing Pony**. Keeper links, explicit room or message destinations,
existing sessions for that workspace, scoped invitations and agent-first
invitations keep their existing workspace flow.

The Directory classifies the stored invitation during redemption. Room grants,
room passes, moderator invitations and invitations that assign or number a
name keep their original flow. Multi-use standard invitations issue a distinct
receipt for each successful redemption, regardless of the remaining uses.

The workspace and Home browser check the message origin and the window
reference in both directions. The Home URL contains only the workspace origin.
The invite code, workspace key, receipt and browser nonce stay out of URLs.
The workspace keeps its key when Home is unavailable.

## Hosted fixture

The fixture drives the actual workspace redemption route, connector and
verified Home account service. It uses the named workspace RPC with the
workspace's real Directory and synthetic mail delivery. Run it in the approved
repository harness.

```sh
node --import ./test/register.mjs --test test/home-invite-continuation.test.mjs
```

Home authenticates its session and derives the opaque attempt from that account,
the configured workspace and the browser's continuation nonce. The workspace
atomically binds a receipt to the first verified attempt. A retry of that
attempt rechecks the original live issuance. Requests using another attempt,
account or issuance origin fail. The fixture drops one RPC response after
consumption and retries it, then verifies that key rotation stops recovery.

The response contains the configured workspace ID, name and link. Home
shows the workspace on its welcome card and carries the selection to My Agents.
A reload reads the selection from the active Home session. The configured
workspace rechecks the bound receipt, expiry and live issuance before Home or
the workspace approval page show a prefill. The fixture checks recovery after
a storage object wake, other accounts, sign-out, and stale or missing workspace
configuration. The browser walk reloads both Home surfaces.

## Bindings for a hosted rehearsal

Use a configured workspace with `HOME_INVITE_ORIGIN` set to the exact HTTPS
origin hosting Pony Home. In the connector's workspace entry,
`home_invite_binding` names a separate `INN_…` service binding for the
`WorkspaceHomeInvites` entrypoint of that workspace Worker. The existing
`binding` still serves the regular connector. The Home browser service must
expose `inviteAttempt` and `inviteSelection` and use its normal verified account
configuration. The workspace entrypoint exposes `consume` and `resume`.

The fixture does not configure deployed Workers. Use the integrated hosted
candidate for desktop and mobile walks of the fresh join, lost response,
existing membership and existing deep-link paths. The workspace tab can resend
the same attempt until it expires if Home did not receive the response.
