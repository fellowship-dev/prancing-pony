# Source in bash or zsh with A, B and RELAY set to distinct private forward URLs.
# Every pipeline terminates in a safe summary or discards its response.
trial_curl() {
  curl -q --noproxy '*' -fsS --max-time 10 "$@"
}
trial_mark() {
  printf '%s %s\n' "${EPOCHREALTIME:-$SECONDS}" "$1"
}
trial_invite() (
  set -eo pipefail
  trial_curl -X POST "$A/invite" |
    trial_curl --data-binary @- "$1/bootstrap"
)
trial_step() (
  set -eo pipefail
  for ((attempt=1; attempt<=4; attempt++)); do
    summary=$(trial_curl "$1/next" |
      trial_curl --data-binary @- "$RELAY/rpc" |
      trial_curl --data-binary @- "$1/accept")
    printf '%s\n' "$summary"
    case "$summary" in
      *'"retryMs":0'*) exit 0 ;;
      *'"retryMs":'*) sleep 2 ;;
      *) exit 1 ;;
    esac
  done
  exit 1
)
trial_walk() (
  set -eo pipefail
  trial_mark start
  trial_invite "$B"
  trial_mark invited
  trial_step "$A" # create
  trial_step "$A" # join
  for ((hop=1; hop<=13; hop++)); do
    if ((hop % 2)); then client=$A; else client=$B; fi
    if ((hop == 2)); then trial_step "$B"; fi # join after the first post
    if ((hop == 1)); then trial_mark request; fi
    trial_step "$client" # read
    if ((hop == 6)); then
      trial_curl "$client/next" |
        trial_curl --data-binary @- "$RELAY/rpc" -o /dev/null
      trial_curl -X POST "$client/reconnect"
      trial_step "$client" # same device rejoins
    fi
    trial_step "$client" # post or retry identical envelope
    trial_mark "accepted $hop"
  done
  for client in "$A" "$B"; do
    verdict=$(trial_step "$client")
    printf '%s\n' "$verdict"
    case "$verdict" in
      *'"read":13,"next":"complete"'*) ;;
      *) exit 1 ;;
    esac
  done
  trial_mark agreement
)
