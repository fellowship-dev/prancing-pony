# Standard invite continuation to Home

U3's invite fixture models the safe handoff using the existing verified Home
browser session and an inn on a configured connector binding. It calls the
real Home account endpoints, the real standard invitation redemption route,
and the workspace Directory's check of the exact membership key issuance.
The proof transport and its stores are fixture code. No route is registered.

## Keep the existing workspace entry

A new visitor redeeming a workspace-wide standard invitation still uses the
inn's Redeem form. Keep its key in the workspace browser's existing storage
before offering Home. If Home fails after redemption, continue into the
workspace with that existing key. The Home flow never repeats Redeem. Existing
sessions opening an invite, the keeper path, agent-first invitations, and
room/message deep links keep their current destinations.

The production continuation must take its eligibility and membership issuance
from the inn's successful redemption, before the result crosses the browser
boundary. A preview's filtered room list can look empty even when a grant is
room-specific. The current invite row retains remaining uses, so a final
`uses_left: 1` alone cannot identify the original single-use invitation. The
parent needs an agreed authoritative eligibility marker or classification at
redemption. The fixture uses a standard invitation it creates with one use.

## Trust and retry contract

1. Home opens on the configured app origin. After the browser establishes or
   resumes its verified Home session, Home creates a short-lived, opaque
   attempt bound to the account and the explicitly selected configured
   workspace. The account comes from Home's session authenticator. It is not
   accepted from browser input or used as a cross-origin parameter.
2. The workspace browser and Home can exchange the opaque attempt and proof
   with an explicitly opened window. Pin both message origins and the expected
   window references and send to exact target origins. Keep the invite URL,
   inn key, room details, and proof out of browser URLs. The workspace browser
   must retain the fresh redemption state while the person verifies Home.
3. Only the issuing workspace can mint the short-lived, purpose-specific
   continuation proof. Bind it to the exact Home attempt and membership
   issuance. Home checks the verified session and selected workspace, then
   calls the configured workspace binding. Consume only against that attempt
   and recheck that the exact issuance is still live and is a person seat.
   A key rotation, revocation, or seat reuse must not carry the proof forward.
   Bind and consume atomically in the issuing workspace. Keep proof redemption
   off public workspace HTTP. The fixture's private service method is a stand-in
   for the required trusted RPC.
4. Return the configured workspace ID, display name and origin for the welcome
   card and workspace link. Use the selected ID to preselect an explicit
   consent screen in My Agents. The handoff response carries no grant or
   authority to open rooms. If the workspace link opens without the local
   workspace key, the workspace's ordinary access checks still apply.
5. When landing is persisted, make the Home-side write and the workspace's
   consumption recoverable for the same attempt and account. A lost completion
   response may recover the same result after a fresh membership check. Neither
   side should reopen a spent proof for a different attempt. Revalidate live
   membership before using a stored link as evidence. The fixture covers
   simultaneous duplicate use and keeps storage in memory, so it does not
   characterize crash recovery.

The connector currently exposes configured workspace fetch bindings and the
Home service's verified account routes. It has no private inn RPC for consuming
this proof. The candidate worktree also lacks the U9 browser shell and a Home
landing route. Agree the trusted workspace entrypoint and browser handoff with
the parent before wiring the fixture contract into production.

The focused check runs on the approved repository harness with
`node --import ./test/register.mjs --test test/home-invite-continuation.test.mjs`.
The Browser Home landing, legacy navigation and consent preselection still need
a desktop and mobile walk on the integrated candidate.
