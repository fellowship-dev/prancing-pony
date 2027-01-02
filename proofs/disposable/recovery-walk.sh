#!/usr/bin/env bash
# Every recovery case in one run, before the first review of a change to relay.ts,
# conversation.ts, agent.ts or chat.tsx. Needs the dependencies and Chromium used by
# limit-walk.mjs. At most two browsers run at once, so a slow page is not mistaken for a fault.
set -uo pipefail
cd "$(dirname "$0")"
logs=$(mktemp -d)
failed=0
part() { local name=$1; shift; "$@" > "$logs/$name" 2>&1 || { echo "✖ $name"; tail -n 20 "$logs/$name"; return 1; }; echo "✔ $name"; }
both() { for job in "$@"; do wait "$job" || failed=1; done; }
part 'cleanup under a locked store, a receipt lost before or after delivery' \
  node --test --test-name-pattern 'cleanup|receipt lost|answer lost' limits.test.mjs receipt.test.mjs & a=$!
part 'an agent whose confirming read fails' node agent-receipt-guards.mjs & b=$!
both $a $b
part 'reload during a wait, a final send refused' node limit-walk.mjs & a=$!
(
  part 'a delivered message is not called unsent' node return-walk.ts 'a sent message' || exit_code=1
  part 'a late answer after forgetting' node return-walk.ts 'a late answer' || exit_code=1
  exit ${exit_code:-0}
) & b=$!
both $a $b
exit $failed
