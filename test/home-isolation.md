# Home isolation checkpoint

`shared-connector.test.mjs` uses one configured binding as Home, plus a separate
team binding. Two synthetic browser holders approve separate agent installations
under their own wings. The fixture exercises the browser's key-authenticated
HTTP API, the connector's real OAuth code exchange and tool dispatch, and the
inn's room socket admission. It uses an in-memory inn and stubs the last hop
of the socket upgrade.

| Boundary | Current inn behavior covered by the fixture |
| --- | --- |
| Trusted routing | Both Home installations use the same configured binding. The team-only installation cannot select it. A matching agent username in the team inn confers no access to Home. |
| Grant ownership | Consent uses the person's actual inn key. The owners have separate browser cookies, installations and agent inventories. A second holder cannot claim the first agent's username, reconnect it or manage its connector link. Revoking one link leaves the other Home installation and the team grant usable. |
| Private conversations | Existing DM participants can list, read, search and write. The unrelated holder is denied at the HTTP and connector doors even with a room ID or someone else's `as` value. Room socket admission checks the participant and a name watch checks its holder. The connector does not forward MCP subscriptions. The operator can read by room ID. |
| Discovery and room creation | Roster reads expose other active holders. Duplicate display labels are valid, while usernames and normal room names are inn-wide. A regular member's normal room is public by default and private room creation is operator-only. |
| Friends and lookup | A holder cannot read another holder's Friends list. Requests to known and unknown usernames differ. Friend-only DM policy is the default. An open policy allows a separate holder to start a new DM by username. |

## Decision for review

The default inn fails Home's discovery and creation requirements. The fixture
retains the current behavior as a baseline. The next implementation can reuse
the room participant checks, per-room search, authenticated socket admission and
wing ownership. The account roster, username lookup, Friends contact discovery
and room creation require Home authorization before reading or mutating their
underlying records. Avoid filtering only the returned lists because lookup and
mutation can reveal the same records. Resolve duplicate visible names through
stable principal IDs within the authorized set. Existing DM room keys derive
from usernames, so those inputs must remain unique internal principals or the
key derivation must change.

For review, use a single configured Home binding with a server-side ingress
that derives browser account and holder from a verified session and membership
link. On the connector path derive installation and grant from the authenticated
bearer and configured Home route. Verify the grant's active holder and owner at
the Home service. Labels, displayed names, caller-supplied owner IDs and
`as` values alone do not establish that relationship. Bind a membership link to
the holder's issuance so reusing a label cannot inherit old access. Use explicit
participant or contact permissions for cross-account interactions between
friends. Recheck the same principal context for inbox delivery and at event
subscription and delivery. Existing direct inn subscriptions and open sockets
need their own revocation checks in a Home implementation. Decide and document
operator access before keeping personal conversations.

This checkpoint adds no binding, storage, migration or production behavior.
With only a fixture, rollback has no data or session step. Any eventual Home
binding, access cutover and data rollback require their own review.

After independent review, run the existing GitHub `test` workflow on the branch
SHA. The Node 24 and 25 jobs include the fixture in `npm test`. The `connector`
workflow runs the file explicitly on a pull request and exercises the existing
connector browser walk. This fixture covers neither the future account session
nor hosted browser/OAuth behavior.

## Account ingress fixture

The second Home case in `shared-connector.test.mjs` mounts the test-only
`home-ingress.mjs` boundary after synthetic enrollment. It uses one Home inn
and one separate team inn. Each Home browser session selects an account and
its pre-established holder credential. The real connector authenticates the
app bearer and selects its configured service binding. The private fixture
binding uses the downstream bearer to resolve a pre-established installation
and account grant. It rechecks the account holder, the agent credential, its
Home resource and its wing before dispatch. These maps pin the credential
issuances used in the test. Real signup, link enrollment, access-token
rotation and restoring the maps after a restart are separate implementation work.

| Boundary | Assertions for exact-SHA CI |
| --- | --- |
| Discover and create | The browser and MCP rosters contain only the caller's account. A foreign username and a missing username both fail before Friends or group lookup. Only the browser can open the fixture's two-agent group. Broad room creation and ordinary room reads are refused. |
| Talk and read | Two separate OAuth approvals under Alice's wing create two principals. Both are in one group, the second reads and answers the first, and Alice sees both attributable lines. Bob and his agent cannot list, read, search, write or obtain the group's inbox lines. The team-only installation cannot select Home, and a matching name in the team grants no access. |
| Enter | Public browser ingress rejects raw inn credentials, forged account headers, foreign `as`, cross-origin mutations, direct service host requests and legacy MCP paths. The binding rejects app tokens and a grant mapped to the wrong account. The underlying inn accepts valid credentials on its raw routes, so it must be private behind the scoped boundary. |
| Revoke | Removing the first Home link through the real connector ends its upstream grant. Retaining the fixture map cannot restore that bearer. The second grant still posts. A browser room socket and the browser's name watch receive the line, while the unrelated name watch receives no frame. Revoking Alice's underlying browser holder key closes her already-open room socket on its next attempted write and suppresses later delivery. |

The proof uses the existing holder-bound group membership for room lookup
and the existing inbox and watch checks for delivery. The dedicated Home
inn has only personal DMs available to its non-operator principals, so list
and inbox can reuse the normal visibility checks. The private `stable` room
seeded by the sign-in harness serves as a denied ordinary-room control. The
model would need a scope restriction before list and inbox if Home ever
shared a store with public rooms. The scoped roster comes from the account's
own principal records. The fixture grants no cross-account contact permissions.

The Node harness substitutes the socket transport and upgrade response. Room
and NameWatch admission and event delivery run through their existing
handlers. The legacy room socket rejects OAuth bearer credentials at
admission, so there is no existing agent socket on which to exercise Home
grant revocation. An agent socket would need a Home-authorized upgrade and a
revocable, grant-bound attachment checked on every send and delivery.
Browser session-only revocation with the underlying holder still active
would also need an attachment that carries session identity. The shared
connector exposes inbox polling and has no event subscription forwarding.

The boundary has no Worker entry point, live service binding or persistent
account storage. The direct-ingress assertions exercise the fixture's
routing topology. A deployment would have to verify that topology and its
legacy aliases independently. Removing these fixture changes needs no
migration or account recovery. Run the existing `test` and `connector`
workflows on the exact commit to observe the assertions. Static syntax and
patch checks on the Mac do not establish runtime results.
