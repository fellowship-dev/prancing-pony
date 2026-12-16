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
