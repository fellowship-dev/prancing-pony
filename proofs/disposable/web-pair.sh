#!/usr/bin/env bash
# HOST and GUEST are private Pylot CLI forwards. Never log bodies.
set -euo pipefail
set +x
for address in "${HOST:?}" "${GUEST:?}"; do [[ $address =~ ^http://127\.0\.0\.1:[0-9]+$ ]]; done
[[ $HOST != "$GUEST" ]]
pass_packet() { curl -q --noproxy '*' --max-time 40 -fsS -X POST "$@"; }
progress() { curl -q --noproxy '*' --max-time 5 -fsS "$1/status"; }
pump() {
  while true; do
    pass_packet "$GUEST/next" | pass_packet --data-binary @- "$HOST/rpc" | pass_packet --data-binary @- "$GUEST/accept" -o /dev/null || return 1
  done
}
for i in 1 2 3; do pump & workers[$i]=$!; done
trap 'kill "${workers[@]}" 2>/dev/null || true' EXIT
sent=no
for ((i=0; i<100; i++)); do
  status=$(printf '[%s,%s]' "$(progress "$HOST")" "$(progress "$GUEST")")
  jq -ce 'select(length==2) | map({host,phase,failed,done,requests})' <<< "$status"
  if jq -e 'any(.failed)' <<< "$status" >/dev/null; then exit 1; fi
  if [[ $sent == no ]] && jq -e '.[0].ready' <<< "$status" >/dev/null; then
    pass_packet "$HOST/invite" | pass_packet --data-binary @- "$GUEST/invite" -o /dev/null
    sent=yes
  fi
  if jq -e 'all(.done)' <<< "$status" >/dev/null; then [[ $sent == yes ]]; exit; fi
  sleep 1
done
exit 1
