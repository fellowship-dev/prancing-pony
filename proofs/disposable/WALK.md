# Walk the temporary room on two boxes

Use the reviewed `proof/dec29-final` ref, the deployed temporary HTTPS origin, and the `client-pins.json` supplied separately from the verified deploy folder. Start the walk after deployment review. Use two clean Cloudflare devboxes, one browser recipe and one command recipe. Use the Pylot CLI from Bash. The agent uses Node 24 and downloaded CLI commands supplied by the runner.

## Operator setup

In Bash on the operator Mac, set `ORIGIN` to the temporary HTTPS address, `PINS` to the absolute path to the independent manifest, and `REPO` to the absolute path to the local Prancing Pony repository. Use a new transfer directory for each attempt, including a retry.

```bash
set -e
transfer=$(cd "$(mktemp -d)" && pwd -P)
db() { pylot devbox --provider cloudflare "$@"; }
op() {
  local box=$1 phase=$2 start result
  shift 2
  start=$(TZ=America/Santiago date +%Y-%m-%dT%H:%M:%S%z)
  if "$@"; then result=0; else result=$?; fi
  printf '%s\t%s\toperator\tmanual\t%s\t%s\t%s\n' \
    "$phase" "$box" "$start" "$(TZ=America/Santiago date +%Y-%m-%dT%H:%M:%S%z)" "$result" >> "$transfer/setup.tsv"
  return "$result"
}
person=$(op person start-box db up workspace-browser --label ostler-dec29-walk-person --wait)
agent=$(op agent start-box db up workspace --label ostler-dec29-walk-agent --wait)
for box in "$person" "$agent"; do
  op "$box" push-source db push "$box" "$REPO" /workspace/walk --ref proof/dec29-final --commit
  op "$box" push-pins db push "$box" "$PINS" /workspace/client-pins.json
done
op "$person" install-browser-driver db exec "$person" -- bash -c \
  'cd /workspace/walk && npm install --no-save --omit=dev playwright-core@1.58.2 && command -v chromium'
op "$person" make-person-key db exec "$person" -- node /workspace/walk/proofs/disposable/walk-keys.mjs \
  setup /dev/shm/pony-keys person "$person"
op "$agent" make-agent-key db exec "$agent" -- node /workspace/walk/proofs/disposable/walk-keys.mjs \
  setup /dev/shm/pony-keys agent "$agent"
op "$person" pull-public-key db pull "$person" /dev/shm/pony-keys/public.json "$transfer/person-public.json"
op "$agent" pull-public-key db pull "$agent" /dev/shm/pony-keys/public.json "$transfer/agent-public.json"
op "$person" exchange-peer-public-key db push "$person" "$transfer/agent-public.json" /workspace/peer-public.json
op "$agent" exchange-peer-public-key db push "$agent" "$transfer/person-public.json" /workspace/peer-public.json
for box in "$person" "$agent"; do
  op "$box" fingerprint-report db exec "$box" -- bash -c \
    'node /workspace/walk/proofs/disposable/walk-keys.mjs report /dev/shm/pony-keys /workspace/peer-public.json > /workspace/fingerprints.json'
done
op "$person" pull-fingerprints db pull "$person" /workspace/fingerprints.json "$transfer/person-fingerprints.json"
op "$agent" pull-fingerprints db pull "$agent" /workspace/fingerprints.json "$transfer/agent-fingerprints.json"
op local extract-comparison git -C "$REPO" show proof/dec29-final:proofs/disposable/walk-keys.mjs > "$transfer/walk-keys.mjs"
op local compare-fingerprints node "$transfer/walk-keys.mjs" approve \
  "$transfer/person-fingerprints.json" "$transfer/agent-fingerprints.json" > "$transfer/approval.json"
test -s "$transfer/approval.json"
for box in "$person" "$agent"; do
  op "$box" hand-over-approval db push "$box" "$transfer/approval.json" /workspace/approval.json
done
```

Stop setup if any command fails. The regular comparison requires Node on the operator Mac. Its only inputs are the two public fingerprint reports. Copy `approval.json` only after that command exits zero. Keep the setup journal and the two reports. The runners refuse a mismatch before creating rooms.

## One walk command per box per order

Use these commands for `ORDER=person`, then repeat with `ORDER=agent` after collecting the first order's results. Each order creates a new room and fresh endpoint homes. Reuse of the key agreement across the two orders is bound to the order by derivation. For another attempt of the same order, start again with fresh keys and a new transfer directory. Operator activity after each pair starts counts as an intervention. Keep failed attempt records.

```bash
ORDER=person
person_turn=$(op "$person" start-walk db submit-exec "$person" 180 -- env -i PATH=/usr/local/bin:/usr/bin:/bin \
  node /workspace/walk/proofs/disposable/hosted-walk.mjs "$ORIGIN" person /dev/shm/pony-keys \
  /workspace/peer-public.json /workspace/approval.json /workspace/client-pins.json "$ORDER" "/workspace/${ORDER}-person.jsonl")
agent_turn=$(op "$agent" start-walk db submit-exec "$agent" 180 -- env -i PATH=/usr/local/bin:/usr/bin:/bin \
  node /workspace/walk/proofs/disposable/hosted-walk.mjs "$ORIGIN" agent /dev/shm/pony-keys \
  /workspace/peer-public.json /workspace/approval.json /workspace/client-pins.json "$ORDER" "/workspace/${ORDER}-agent.jsonl")
```

The two turn IDs identify this attempt. Wait for both turns, then pull only the two JSONL files, even after a failed turn. Match the history digests, three message counts, and 2-to-3 late seat change on successful orders. The `attempt` lines count scripted phases. The journal counts operator commands, including collection and cleanup. The browser's requests use pinned asset bytes supplied by the runner, which validates HTTPS using normal Node trust. Scripts stand in for a person copying the invite, sharing it via a mailbox, and opening it. The agent runs the downloaded CLI from a private temporary home.

```bash
op "$person" wait-for-person db wait "$person" "$person_turn" || true
op "$agent" wait-for-agent db wait "$agent" "$agent_turn" || true
op "$person" pull-person-receipt db pull "$person" "/workspace/${ORDER}-person.jsonl" "$transfer/${ORDER}-person.jsonl"
op "$agent" pull-agent-receipt db pull "$agent" "/workspace/${ORDER}-agent.jsonl" "$transfer/${ORDER}-agent.jsonl"
```

After both orders, terminate and verify the boxes. Follow the deploy folder's teardown instructions for the namespace and Worker. Neither browser profile nor agent home, invite, private key, raw capture or mailbox parcel belongs in a pull or receipt.

```bash
op "$person" stop-box db down "$person"
op "$agent" stop-box db down "$agent"
op "$person" verify-stopped db status "$person"
op "$agent" verify-stopped db status "$agent"
```
