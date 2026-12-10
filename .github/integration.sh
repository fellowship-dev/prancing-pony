# Words for the steps of integration.yml, read before each of them through
# BASH_ENV. Every inn here is a container of the published image ($IMAGE) on
# the network "inns"; its innkeeper token is kept in the file <name>.owner.

# Stop the step and say, in plain words, which check failed.
fail() { echo "::error::$*" >&2; exit 1; }

# The address of an inn on this machine, from the port its container publishes.
address() { echo "http://127.0.0.1:$(docker port "$1" 8787/tcp | head -1 | sed 's/.*://')"; }

# Wait up to two minutes for an inn to answer.
ready() {
  for attempt in $(seq 1 120); do curl -sf "$(address "$1")/api/info" > /dev/null && return 0; sleep 1; done
  fail "the inn $1 did not answer within two minutes"
}

# open_inn <name> <port> [docker run options]: an inn on its own new volume.
open_inn() {
  local name="$1" port="$2"; shift 2
  docker volume create "$name" > /dev/null
  docker run -d --name "$name" --network inns -p "127.0.0.1:$port:8787" -v "$name:/data" "$@" "$IMAGE" > /dev/null
  ready "$name"
  docker exec "$name" cat /data/owner.token > "$name.owner"
}

# ask <inn> <file holding a key> <method> <path> [json]: one call, the answer on stdout.
ask() {
  curl -s --fail-with-body -X "$3" "$(address "$1")$4" -H "authorization: Bearer $(cat "$2")" -H "content-type: application/json" ${5:+-d "$5"}
}

# hello <inn> <file holding a key> [name]: the `as` value to speak with.
hello() { ask "$1" "$2" POST /api/hello "$(jq -nc --arg name "${3:-}" 'if $name == "" then {} else {name: $name} end')" | jq -er .as; }

# say <inn> <file holding a key> <as> <room> <words>
say() { ask "$1" "$2" POST "/api/rooms/$4/messages" "$(jq -nc --arg as "$3" --arg body "$5" '{as: $as, body: $body}')" > /dev/null; }

# heard <inn> <room> <words>: the inn has the line, read with its innkeeper's token.
heard() { ask "$1" "$1.owner" GET "/api/rooms/$2/messages?limit=200" | jq -e --arg body "$3" 'any(.messages[]; .body == $body)' > /dev/null; }

# arrives <inn> <room> <words> [seconds]: wait for a line to reach an inn.
arrives() {
  for attempt in $(seq 1 "${4:-60}"); do heard "$1" "$2" "$3" && return 0; sleep 1; done
  fail "\"$3\" did not reach $1 within ${4:-60} seconds"
}

# relay <name> <inn> <inn>: a relay between two inns, a round every two seconds.
relay() {
  docker run -d --name "$1" --network inns -e RELAY_KEY_A="$(cat "$2.owner")" -e RELAY_KEY_B="$(cat "$3.owner")" "$IMAGE" relay "http://$2:8787" "http://$3:8787" --every 2 > /dev/null
}

# Logs with every key, token and invitation code covered.
covered() { sed -E 's/[0-9a-f]{64}/<hidden>/g; s/pony_[A-Za-z0-9_-]+/pony_<hidden>/g; s#/join/[0-9a-zA-Z_-]+#/join/<code>#g'; }

# What every container said, for a job that failed.
every_log() {
  for name in $(docker ps -a --format '{{.Names}}'); do
    echo "::group::$name"
    docker logs "$name" 2>&1 | covered | tail -80
    echo "::endgroup::"
  done
}
