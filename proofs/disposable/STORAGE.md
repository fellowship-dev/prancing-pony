# What a durable room writes

Two senders stop after a lost reply. Two new readers join after restart.
Each must decrypt every accepted message in the original order. The driver
checks each ID, seat and plaintext against its input ledger. It rejects even
a shorter history with a matching count. See the [room rules](README.md)
and the [13-message lookup](TRIAL.md).

## Repeat in a fresh private Linux workspace

Use Node 24.22.1, npm, jq and synthetic data. From the repository root run
the commands below in one shell. Each profile can run independently.
Do not enable debug tracing. The only network setup is npm. The meter is
a local Miniflare fixture with arbitrary SQL access. Never expose or deploy it.

```sh
cd proofs/disposable
npm install --prefix "$PWD" --ignore-scripts --no-save --package-lock=false --no-audit --no-fund miniflare@4.20260730.0
node --test *.test.ts storage.test.mjs
out=$(mktemp -d)
node storage.mjs small > "$out/small.json"
node storage.mjs large > "$out/large.json"
node storage.mjs controls > "$out/controls.json"
jq -er '.reports[] | [.scenario,.kind,.count,.width,([.cost[].read]|add),([.cost[].written]|add),.file.bytes,.file.dataSyncs] | @tsv' "$out"/*.json
```

Any nonzero exit fails that comparison. Inspect a single profile with
`jq '.reports[] | select(.kind=="relay" and .count==100 and .width==1)' "$out/small.json"`.
Times are milliseconds. `cold` includes startup and DDL, `firstPost` is
the first group, `warmPost` is the sum for later groups. `restartTotal`
includes disposal and reopen. Each join time includes decryption. The
second includes rejecting the competing ticket. `dispatchMs` totals
local SQL calls including transport, serialization and durable sync.
`elapsedMs` includes checks. These intervals overlap. `simulatedMs`
advances only the relay clock.

## Measured work per room

Miniflare 4.20260730.0 with workerd 1.20260730.1. SQL cells give cursor
rows read / written, including setup and synthetic cleanup. The last two
columns count file bytes read / retained and data syncs. Each complete
history run also syncs its directory twice. Each reader received the
listed count. Batch wait was zero because all messages in each group
were already ready. Only the independent workload permits groups of ten.

| Messages | Plain bytes each | Group | Relay | Journal | File bytes | Syncs |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 13 | lookup | 1 | 232 / 101 | 36 / 38 | 4584 / 4870 | 18 |
| 100 | 1024 | 1 | 1859 / 536 | 210 / 212 | 158667 / 158953 | 105 |
| 100 | 1024 | 10 | 1859 / 536 | 30 / 32 | 148407 / 148693 | 15 |
| 500 | 1024 | 1 | 9381 / 2536 | 1010 / 1012 | 791067 / 791353 | 505 |
| 500 | 1024 | 10 | 9381 / 2536 | 110 / 112 | 739767 / 740053 | 55 |
| 10 | 8192 | 10 | 169 / 86 | 12 / 14 | 110921 / 111207 | 6 |

The 8192-byte case includes one rejected oversize message. Repeating
the lookup also yielded 233 relay reads. The one-row difference was in
warm posts, where the peer lookup can stop at the first other seat.

The relay's 536 writes include 14 cold schema writes, four for creation,
12 for four seats, 400 for the posts and 106 for deleting rows. Ten
retries read 30 rows without a write. Two history reads cost 204 reads.
Full room, conflicting ID, wrong bearer and reconnect wrote nothing.
The journal paid two cold schema writes plus 105 inserts and 105 deletes.
Sequential delivery used 417792 database bytes before cleanup against
258048 for the relay. Fewer written rows can still need more space.

One repeat with 500 sequential messages gave the following timings in
milliseconds. The file starts another writer process on the first late
join. SQL restart includes restarting Miniflare. File restart reloads the
segments into a new Node database in the surviving coordinator.

| Store | Restart | First join to plaintext | Second join to plaintext | Whole run |
| --- | ---: | ---: | ---: | ---: |
| Relay | 181 | 288 | 227 | 9078 |
| Journal | 308 | 218 | 198 | 5094 |
| File | 87 | 288 | 141 | 1929 |

## Scope and limitations

- Each profile reuses the same sealed envelopes across stores. Two senders
  alternate with 500 simulated milliseconds per send or five seconds per
  independent group after the first. Each tenth post and the final post
  are retried once, 100 simulated milliseconds later. The lookup uses the
  actual fixture chain. It models the dependency order only.
- Node runs the existing Relay. For the baseline it captures constructor
  DDL and prepared statements, replays the same SQL and bindings on one
  SQLite Durable Object per room and compares all query results. Every
  group uses one transaction. Ten inserts still update ten posts and
  their indexes. Status probes around retries are included. Rejection
  after a write fails the comparison. The source limiter scans a single
  room here. A real cross-room limiter, alarms, network, compute, billing
  and customer retention policies remain outside this measure.
- For the journal and file, Node runs the same Relay in volatile SQLite.
  A SQLite session captures one changeset per accepted group. This folds
  repeated counter updates into the group. Node restores the entire
  indexed projection at restart for deduplication, credit and order.
  Warm retries reach this projection and need no durable read. The
  journal stores one base64 changeset per integer primary key. **The
  Node projection fails the workerd portability check.** Workerd stores
  the rows but lacks the SQLite session and apply APIs. Only Node
  creates and applies changesets. This measures a layout, with an
  additional in-memory database and full restart scan.
- The file writer uses a numbered, length-framed binary changeset with
  CRC32. It syncs before replying and exits after syncing the final
  group without replying. The partial-write control exits one byte
  short, replays the complete prefix, retries into a fresh segment
  and restarts again. The coordinator retains the acknowledged frame
  count during writer failure. A new coordinator needs its own trusted
  checkpoint to detect removed tails. CRC32 detects accidental damage.
  Cleanup leaves segments intact. No power failure, concurrent file
  writers, hostile storage, replication or machine loss was tested.
- A hosted immutable object model would need a put per frame, reads at
  recovery and a durable ordered manifest. It also needs a recovery
  rule for a crash between the put and the manifest commit. The local
  file has no equivalent charges. No object upload was performed.
- Two final tickets queue together at a single writer. The last seat
  admits one, then the original ticket reconnects. This tests serialized
  storage decisions. The existing Node suite separately races connections.
  Close, two-hour idle expiry, 24-hour age, sender credit and a torn tail
  use separate rooms. Control `count` is fixture capacity. The run
  scans persisted test files, changesets, captured Miniflare logs and
  report fields for synthetic key, bearer and message markers. A log
  scan cannot establish secrecy against the operator or a compromised
  endpoint. No real invitations, rooms, browser sessions or services
  are involved.
