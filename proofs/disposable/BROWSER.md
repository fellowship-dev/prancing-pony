# Browser rehearsal

For the shared Pony chat and automatic updates, use [a room from one link](ONE-ROOM.md).
This page documents an earlier standalone experiment, kept as test evidence.
room.html draws its own messages and controls. No room server offers it to
a person, and only walk.ts and the private operator below open it. Checks of
the current room are in [the guide](ONE-ROOM.md#checks).

Use only fictional conversations inside a disposable private workspace.
Use Node 24.22.1, npm, and Chromium at /usr/bin/chromium. Chromium runs
without its sandbox here. Never point this fixture at outside content.
Keep shell tracing, browser traces and debug logs off.

From the repository root in a fresh workspace, run the following.

```sh
cd proofs/disposable
npm install --prefix "$PWD" --no-save --package-lock=false --no-audit --no-fund \
  playwright-core@1.66.1 esbuild@0.28.2 typescript@5.9.3 @types/node@24.10.1
node_modules/.bin/tsc --noEmit --strict --erasableSyntaxOnly --target es2024 \
  --module nodenext --allowImportingTsExtensions --skipLibCheck \
  $(ls *.ts | grep -vxE 'hosted-worker.ts|relay-adapter-probe.ts')
node --test *.test.ts
node walk.ts
```

[Flow and comparison](FLOW.md). The walk prints a private screenshot folder,
timings, request counts and remaining SQLite file sizes. Each width and
theme runs both entry orders. A missing receipt, incomplete transcript,
unexpected seat, clipping or a detected secret fails the run. Error output
names the current step and line so it can omit private requests and links.
The first screen is a preview. Joining takes a permanent seat. Reading,
posting or refreshing fetches a snapshot. Refresh manually to see later
activity. The member list shows who has joined. It cannot tell who is online.

## Private operator with two earlier senders

Use a fresh run of the [three-process exercise](TRIAL.md). For the fourth
role, keep this directory and ../../design in their original relative
positions. The browser needs driver.ts, endpoint.ts, lookup.ts, wire.ts,
client.ts, protocol.ts, browser-trial.ts, browser.ts, conversation.ts, fixture.ts, link.ts,
room.html, room.css and the packages above. It needs neither lookup table.
Start `node driver.ts browser` from that directory. Its control port defaults
to loopback on 3000. Only inside the isolated, operator-authenticated
preview described in TRIAL.md, use HOST=0.0.0.0 for the private forward.
The browser page itself stays on its own random loopback port.

After both agents report agreement at 13 from `trial_walk`, use the same
shell and substitute the private forward for the example port below.
Use the second and final copy of A's invitation for the browser in place
of the late reader. The pipe transfers it directly. Bootstrap stores it
in the control process without visiting the room.

```sh
BROWSER=http://127.0.0.1:5503
trial_invite "$BROWSER"
```

Stop the two senders. Keep the relay running. Run all five steps together
so no exchange waits six seconds for a response.

```sh
(
  set -eo pipefail
  for step in preview join read post read; do
    trial_step "$BROWSER"
  done
)
```

Check the final summary for `"read":14`, `"next":"complete"` and
`"correctionVerified":true`. The first step launches Chromium. The browser
reads the 13 earlier messages as Fern and sends a correction. The control
process independently replays the returned snapshot in Node, checks the
lookup chain as a reader, and verifies Fern's exact post and seat. Neither
reader can check the two private tables. The original A and B exercise
checks them before the senders stop. The control transport retains its
256 KiB body limit. Use `node walk.ts` for the separate 500-message case.

## Trust and lifetime

The trusted browser adapter converts the operator's private transfer into
a loopback link. Its fragment holds admission, room key and an unkeyed
checksum for accidental damage. The page strips the fragment and remembers
the invitation in tab storage for reload. It saves the device, submitted
ciphertexts and seen message IDs per room in origin storage. Tabs on the
same device share a queue. Send adds a separately sealed message before
clearing that tab's field. Recovery retries saved submissions in order
and checks every receipt against the transcript. Refresh never submits
the current draft. Reopening needs the same origin and profile. Changing
the port, clearing storage or losing the device can cost a seat.
Disconnect hides the thread and keeps the seat.
Download writes a plaintext file. A forwarded invitation with space remaining
lets another holder join and read the whole history.

The page, its origin, the operator and the browser are trusted. The relay
receives admission and device credentials, never the room key through the
normal client. The walk checks request bodies and metadata, console events,
and closed database files for synthetic sentinels. It does not prove absence
from browser profiles, process memory, third-party tooling or provider logs.
Closing or expiring a room denies further relay access. SQLite files remain
in temporary storage until workspace disposal. No secure erasure is claimed.
