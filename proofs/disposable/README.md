# Disposable room experiment

**Anyone with the invitation can join while space remains and read earlier
messages.** That includes anyone who gets a forwarded copy. A display name
doesn't prove who joined. Each device takes a permanent seat, up to four.

Use [a room from one link](ONE-ROOM.md) to connect the Pony chat and a
local agent. The tests below cover the underlying relay separately.

Use Node 24.22.1. From the repository root, run:

```sh
cd proofs/disposable
node --test room.test.ts
```

The tests need no packages, account, server or network. They write synthetic
SQLite files under the system temporary directory. The first two tests walk
both entry orders. After two participants exchange messages and the database
closes, two newcomers independently recover both messages. A fifth can't
join. The original participant can still reconnect.

The [browser rehearsal](BROWSER.md) uses Chromium and the same Web Crypto
client. It includes both entry orders, lost acknowledgments, the maximum
history, and a private browser operator for the three-process exercise.

## Wiring another synthetic driver

- Create an `invitation()` locally. Give only `invite.admission` to
  `relay.create(admission, source)`. A trusted transport would supply the
  source address. `preview(admission)` returns status without taking a seat.
- Forward the full invitation privately. Keep it out of prompts and logs.
  On each endpoint save `device(invite, name)` locally **before** calling
  `relay.join(device.ticket)`. Reuse that ticket after a lost response.
  Losing it leaves the seat occupied. Use a short ASCII name for this fixture.
- Save the result of `await seal(device, text)` before posting it with
  `relay.post(device.auth, envelope)`. Retry the same envelope to get its
  original sequence. Creating a fresh envelope sends a new message.
- `await replay(device, relay.history(device.auth))` verifies the complete
  snapshot before returning any text. Read again to pick up later posts.
  The relay reports a warning at 400 and stops new posts at 500. Readers
  can still join. A message takes up to 8192 UTF-8 bytes. A room starts with
  ten posts of credit and earns two per second. On exhaustion the error
  has status 429 and retryAfter in seconds. There is no retry loop.
  If one seat wrote the last ten posts and a peer has joined, that sender
  must leave two refill tokens for peers. From empty this takes at most
  1.5 seconds with idle peers. SQLite preserves the streak across restarts.
  This gives a second sender a turn against one flooding seat. It cannot
  guarantee fairness among several competing seats or reserve message
  slots at the 500-post boundary.
- Keep the capability returned by `relay.create` with the creator. Only
  `relay.close(creator)` can end access early. Neither an invitation nor a
  seat allows this. The original three-process driver discards the capability.
  The one-link browser and agent save it locally before creating the room. Two idle hours or 24 hours from creation
  also stop access. Only a new accepted post resets idle time. Room creation
  is limited to 20 per source in a rolling hour. Creation
  already applies an address block on the unwrapped relay. Dispatch applies
  `relay.from(source)` for posts. See the [limits](ONE-ROOM.md#trust-and-limits). Call `shutdown()` to close
  the database connection.

## Scope

An in-process, honest SQLite relay sees source, admission token, per-seat
bearer, names, IDs, sizes, timing, order and ciphertext. It stores hashes
of credentials, plus metadata and ciphertext. It never needs the invitation's
independent AES-256-GCM key. The client uses Web Crypto with a random
96-bit IV per message, also used as the retry ID. Room and seat IDs are
authenticated. The relay enforces sequence and authorizes each seat.
A malformed new ciphertext can consume quota and prevent successful replay.
A holder of the key can read any ciphertext they obtain, even after closure.

The relay supplies the count and order. A malicious relay can roll history
back or reorder and renumber rows. There is no sender signature, forward
secrecy, secure erasure, or defense against compromised endpoints. The tests
cover API arguments, return values, one error and closed fixture files.
The optional [three-process exercise](TRIAL.md) adds a private test transport.
There is no credential vault, presence, notification or logging service,
agent model or hosting environment.
