# Source next to pipe.sh in the same trusted control shell. Tracing must be off.
# BROWSER and AGENT are the private URLs of the two active CLI forwards.
pair_walk() (
  set -eo pipefail
  local order=$1 phase step count A RELAY=$BROWSER url target status_json digest role
  local pattern='^http://127\.0\.0\.1:[1-9][0-9]{0,4}$'
  case "$order" in
    browser) A=$BROWSER; counts=(0 0 1 2 2 1 0 4 1) ;;
    agent) A=$AGENT; counts=(2 2 0 0 0 2 2 0 1) ;;
    *) exit 2 ;;
  esac
  [[ "$BROWSER" =~ $pattern && "$AGENT" =~ $pattern && "$BROWSER" != "$AGENT" ]] || exit 3
  digest=''
  for role in browser agent; do
    if [[ "$role" == browser ]]; then url=$BROWSER; else url=$AGENT; fi
    status_json=$(trial_curl "$url/status" | jq -ec --arg order "$order" --arg role "$role" '
      select(.creator==$order and .role==$role and .negatives==8 and .actions==0)
      | select(.bundle | test("^[0-9a-f]{64}$")) | {role,creator,bundle,negatives}')
    if [[ "$role" == browser ]]; then digest=$(jq -r .bundle <<< "$status_json")
    else [[ "$digest" == "$(jq -r .bundle <<< "$status_json")" ]] || exit 4
    fi
    printf '%s\n' "$status_json"
  done
  set -- "${counts[@]}"
  trial_mark start
  for phase in create ask preview join answer empty follow recover verify; do
    count=$1
    shift
    trial_curl -X POST "$AGENT/$phase" -o /dev/null
    for ((step=0; step<count; step++)); do
      trial_step "$AGENT" >/dev/null
    done
    trial_curl -X POST "$AGENT/done" | jq -ec '{role,actions,requests,outside,unprepared,empty,pollMs,gapMs,queueCleared,retry,verified}'
    trial_curl -X POST "$BROWSER/$phase" | jq -ec '{role,actions,requests,outside,rooms,seats,posts,readable,gapMs,reopened,verified}'
    trial_mark "$phase"
    if [[ "$phase" == empty ]]; then
      sleep 32
      trial_mark resume
    fi
    if [[ "$phase" == ask ]]; then
      if [[ "$order" == browser ]]; then target=$AGENT; else target=$BROWSER; fi
      trial_invite "$target" | jq -ec 'select(.identical==true) | {identical}'
      trial_mark transfer
    fi
  done
)
