# Trace one invoice across two clients

Which build produced the file behind INV-204? Client A owns the first
lookup. Every answer is the other client's next exact lookup. Each file
has six relevant records and six decoys. A confirms B's twelfth answer
in message 13. Both clients must validate their own rows and agree.
A reader can verify the chain and confirmation but has neither table.

From this directory with Node 24.22.1, run `node --test *.test.ts`. The
transport test starts separate loopback processes in temporary directories,
copies only the required files, checks the result against a separate walk
of both tables, and scans relay traffic, files and logs. The original
`node --test room.test.ts` still runs without a network.

## Private rehearsal

Use synthetic data and isolated, disposable machines. Keep each role in
its own fresh directory. Copy these files to each:

    driver.ts protocol.ts wire.ts endpoint.ts client.ts lookup.ts

Add these files only where indicated. Run one command per directory.

| Role | Additional files | Command |
| --- | --- | --- |
| Relay | relay.ts | node driver.ts relay |
| First | operator.ts fixture-A.json | node driver.ts A |
| Second | operator.ts fixture-B.json | node driver.ts B |
| Late reader | operator.ts | node driver.ts reader |

The default is loopback on port 3000. Use distinct PORT values on the
same host. Only inside a disposable, operator-authenticated private
preview may you set HOST=0.0.0.0 for a forward. Never expose these servers
to the public. Their control routes have no independent authentication.
The operator and forwarding infrastructure can obtain the invitation
and impersonate participants. A model should see only the local operator
command, never the control URLs or a shell with access to them.

Wait for ready on each process. Connect private loopback forwards to the
three roles. In a trusted bash or zsh shell with tracing disabled use
the actual forwarded ports. For fractional seconds on zsh, load
`zmodload zsh/datetime` first. Do not add curl tracing or print bodies.

```sh
A=http://127.0.0.1:5501
B=http://127.0.0.1:5502
RELAY=http://127.0.0.1:5500
source ./pipe.sh
trial_walk
```

The shell sends the invitation once directly from A to B. The full
link contains both secrets in its fragment and must stay private. The
relay sees the admission token, individual bearer, names, room and seat
IDs, forwarding address, sequence, timing, sizes and ciphertext. The
private bootstrap never passes through it. The relay does not get the
decryption key or either table.

Record boot and process startup separately. The warm clock starts before
the invitation. Measure request through accepted 2 for first reply, 12
for the answer, 13 for confirmation and agreement after both final reads.
Require both complete at 13 within five minutes. With no throttling that
takes one bootstrap, 33 relay requests (one create,
three joins, fifteen reads and fourteen post attempts including a discarded
acknowledgment). Count any additional rate-limit retries in the output.
The shell discards post six's acknowledgment, rejoins with the same device,
and retries the same sealed envelope. This tests reconnection while the
process retains its memory. A process restart loses that device. A lost
create acknowledgment needs a fresh run. Retry a join or post by repeating
the same step. The client allows four attempts per packet. The script waits
two seconds on a rate limit and stops at four tries.

For offline history, start the reader in its own directory and set
READER to its forward. Run `trial_invite "$READER"` before stopping A and
B. This second and last transfer only saves the invitation and device.
After stopping both senders run `trial_step "$READER"` twice to join and
read. Check for 13 and complete. On each endpoint `node operator.ts task`
prints only synthetic history, any current task and the confirmed result.

## Manual and negative controls

Start fresh directories and change B's command to `node driver.ts B manual`.
Use `trial_invite "$B"`, four `trial_step "$A"` calls to create, join, read
and post, then two `trial_step "$B"` calls to join and read. In B's own
directory use the private operator socket:

```sh
node operator.ts task
node operator.ts lookup INPUT
node operator.ts reply ANSWER
```

Supply the current input and then the chosen synthetic ID. Try an incorrect
ID first. It stays local and increments corrections. Submit the corrected
answer and run `trial_step "$B"` to post. Alternate one read and one post
per side through 13, supplying B's remaining replies locally before each
post. Finish with a read on each side. Score this separately from scripted
agreement. A also supports manual mode. For a missing second lookup start
B with `node driver.ts B missing`. Follow the same opening through B's read.
Expect missing, a single accepted message, and no completion.

The task and lookup commands are a convenience interface, not a sandbox.
A machine owner can inspect their own fixture. A malformed accepted post
blocks automatic progress. No partial history is used to generate a reply.
Stop and rehearse in a fresh room after investigating the sender. There is
no repair or deletion here. Only the creator capability returned by
`relay.create` can close the room early. The driver discards it and exposes
no close operation. Joining never grants that capability.

For a human-readable correction after the 13 messages, use the
[browser operator](BROWSER.md#private-operator-with-two-earlier-senders)
instead of the reader. Both consume the last private transfer from A.
