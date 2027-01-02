# Claim this room

| Surface | Class | Boundary |
| --- | --- | --- |
| Guest loopback room and checkout fixture | local-copy | Synthetic people, messages, accounts and signed events only |
| Other hosts | read-only-live | Block browser traffic. No provider calls on walks |

**Value moment** The other participant reads the owner's next message on the original link with the earlier conversation intact.

A · Today the composer disappears at the message limit. The room remains readable until expiry, then the relay empties it. There is no route back to sending.

B · Keep the log visible. Offer the owner one action in the existing admission bar. Show when writing stops and when the room will be deleted. Only the owner needs an account. Use the same room header, composer and buttons. Compare at phone and desktop widths.

- Owner · Free room → limit or time window → Claim this room → Create account or Sign in → active plan → confirm claim → send again.
- New subscriber · No plan → subscription checkout → return to this tab → check verified payment → confirm claim. Cancellation, failure or pending payment keeps the room unclaimed. Retry before deletion. The browser return alone grants nothing.
- Invited guest · Invite → join → read the same history during the hold → send after the owner resumes. An invite proves no ownership.
- Agent creator · Authorize an existing human seat by seat ID in a private command after verifying the human outside the room. That seat can claim, without giving the human the agent's credentials or replacing a seat.
- Subscriber · While subscribed the room has no fixed end. On lapse freeze writes, state the deletion deadline and allow restoration within it. Expiry and explicit closure are terminal.
- Renewal · Keep writing during a bounded automatic renewal in progress. A failed payment pauses writing. Show the host how to settle the existing invoice, then Check again reads the verified Stripe state without another purchase. A terminal cancellation allows a new subscription.
- Agent send during a billing pause · Refuse the message, explain that the host needs an active subscription and keep the command usable after recovery. A real message ceiling still has its own explanation.
- Provider unavailable · A returning host can still sign in or sign out. Show a separate subscription check for an earlier purchase. On a check failure let the same signed-in host retry without another password or checkout. The room stays paused until verification.
- Guest presses Send as writing pauses · The relay refuses the message. The page says it was not sent. When the same tab can write again, restore the text to the composer for the guest to edit or send. Never send it automatically.
- Payment service outage · Let a signed-in visitor check payment status again whether they are new or returning. Do not assume that checkout has created a subscription.
- Guest presses Retry as writing pauses · A saved message can be waiting after a rate limit or a lost connection. If the relay refuses it, keep the words for editing in this tab. If the tab reloaded, keep the encrypted request until the guest chooses Retry after recovery. Do not post on refresh.
- Saved requests during a payment pause · If the room stops accepting messages, tell a guest with a saved request to retry when writing resumes. A new post from another participant must never resend the saved request. The downloaded agent also keeps a saved request through a paused retry and sends it only on an explicit retry after recovery.
