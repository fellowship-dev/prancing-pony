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

WALK_CALLBACK="http://localhost/callback"

base64url() { openssl base64 -A | tr '+/' '-_' | tr -d '=\n'; }

query_of() { jq -R 'split("?")[1] // "" | split("&") | map(select(length > 0) | split("=") | {(.[0]): (.[1] // "")}) | add // {}' "$1"; }

discover() {
  local at; at="$(address "$1")"
  local status; status="$(curl -s -o /dev/null -D door.headers -w '%{http_code}' -X POST "$at/mcp" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}')"
  test "$status" = 401 || fail "the MCP door answered $status to an app with no key, not 401"
  local metadata; metadata="$(tr -d '\r' < door.headers | sed -n -E 's/^[Ww][Ww][Ww]-[Aa]uthenticate: .*resource_metadata="([^"]+)".*/\1/p')"
  test "$metadata" = "$at/.well-known/oauth-protected-resource/mcp" || fail "the MCP door's 401 points at \"$metadata\", not at the inn's protected resource document"
  curl -sf "$metadata" > resource.json || fail "$metadata did not answer"
  jq -e --arg mcp "$at/mcp" '.resource == $mcp and (.authorization_servers | length) == 1' resource.json > /dev/null || { cat resource.json; fail "the protected resource document does not name $at/mcp and one authorization server"; }
  local issuer; issuer="$(jq -r '.authorization_servers[0]' resource.json)"
  curl -sf "$issuer/.well-known/oauth-authorization-server" > server.json || fail "$issuer/.well-known/oauth-authorization-server did not answer"
  jq -e --arg at "$at" '.issuer == $at and .code_challenge_methods_supported == ["S256"] and .token_endpoint_auth_methods_supported == ["none"] and .client_id_metadata_document_supported == true and .registration_endpoint == null' server.json > /dev/null || { cat server.json; fail "the authorization server document is not the inn's: S256 only, no client secret, metadata documents and no registration"; }
}

begin_sign_in() {
  local at; at="$(address "$1")"
  local who="$2"
  openssl rand 32 | base64url > "$who.verifier"
  printf '%s' "$(cat "$who.verifier")" | openssl dgst -sha256 -binary | base64url > "$who.challenge"
  local status; status="$(curl -s -G "$(jq -r .authorization_endpoint server.json)" -o "$who.page" -w '%{http_code}' \
    --data-urlencode response_type=code --data-urlencode "client_id=$WALK_CLIENT" --data-urlencode "redirect_uri=$WALK_CALLBACK" \
    --data-urlencode "code_challenge=$(cat "$who.challenge")" --data-urlencode code_challenge_method=S256 \
    --data-urlencode "state=walk-$who" --data-urlencode "resource=$at/mcp" --data-urlencode scope=inn)"
  sed -n 's#.*<script type="application/json" id="told">\(.*\)</script>.*#\1#p' "$who.page" > "$who.told"
  test "$status" = 200 || fail "the sign-in page for $who answered $status: $(jq -r '.refused // .' "$who.told" 2> /dev/null)"
  jq -e --arg host "$(echo "$WALK_CLIENT" | cut -d/ -f3)" '(.request | test("^[0-9a-f]{64}$")) and .app.host == $host and .back.host == "localhost" and .back.on_this_computer == true' "$who.told" > /dev/null || { jq -c 'del(.request)' "$who.told"; fail "the sign-in page for $who does not show the app's host and a way back to this computer"; }
}

approve_sign_in() {
  local at; at="$(address "$1")"
  local who="$2"
  curl -s -X POST "$at/oauth/approve" -H "origin: $at" -H 'content-type: application/json' -d "$(jq -c --argjson more "$3" '{request} + $more' "$who.told")" > "$who.approved"
  jq -er .redirect "$who.approved" > "$who.back" || fail "the inn did not approve $who's sign-in: $(jq -r '.error // .' "$who.approved")"
  grep -q "^$WALK_CALLBACK?" "$who.back" || fail "the inn sent $who back somewhere other than $WALK_CALLBACK"
  query_of "$who.back" > "$who.query"
  jq -e --arg state "walk-$who" --arg iss "$at" '.state == ($state | @uri) and .iss == ($iss | @uri) and (.code | startswith("pony_ac_"))' "$who.query" > /dev/null || fail "the way back for $who does not carry a code, its state and the inn as issuer"
  jq -r .code "$who.query" > "$who.code"
}

trade_code() {
  local at; at="$(address "$1")"
  local who="$2"
  curl -s -X POST "$(jq -r .token_endpoint server.json)" \
    --data-urlencode grant_type=authorization_code --data-urlencode "code=$(cat "$who.code")" --data-urlencode "redirect_uri=$WALK_CALLBACK" \
    --data-urlencode "client_id=$WALK_CLIENT" --data-urlencode "code_verifier=$(cat "$who.verifier")" --data-urlencode "resource=$at/mcp" > "$who.tokens"
  jq -e '.token_type == "Bearer" and (.access_token | startswith("pony_at_")) and (.refresh_token | startswith("pony_rt_")) and .expires_in > 0' "$who.tokens" > /dev/null || fail "the inn gave $who no tokens for the code: $(jq -r '.error_description // .error // .' "$who.tokens")"
  jq -r .access_token "$who.tokens" > "$who.access"
  jq -r .refresh_token "$who.tokens" > "$who.refresh"
}

refresh_tokens() {
  local at; at="$(address "$1")"
  local who="$2"
  cp "$who.access" "$who.access-before"
  cp "$who.refresh" "$who.refresh-before"
  curl -s -X POST "$(jq -r .token_endpoint server.json)" \
    --data-urlencode grant_type=refresh_token --data-urlencode "refresh_token=$(cat "$who.refresh")" \
    --data-urlencode "client_id=$WALK_CLIENT" --data-urlencode "resource=$at/mcp" > "$who.tokens"
  jq -e '(.access_token | startswith("pony_at_")) and (.refresh_token | startswith("pony_rt_"))' "$who.tokens" > /dev/null || fail "the inn would not refresh $who's tokens: $(jq -r '.error_description // .error // .' "$who.tokens")"
  jq -r .access_token "$who.tokens" > "$who.access"
  jq -r .refresh_token "$who.tokens" > "$who.refresh"
  ! cmp -s "$who.access" "$who.access-before" && ! cmp -s "$who.refresh" "$who.refresh-before" || fail "a refresh gave $who the same tokens again"
}

mcp() {
  curl -s --fail-with-body -X POST "$(address "$1")/mcp" -H "authorization: Bearer $(cat "$2")" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d "$3"
}

mcp_tool() {
  local arguments="${4:-}"
  [ -n "$arguments" ] || arguments='{}'
  mcp "$1" "$2" "$(jq -nc --arg tool "$3" --argjson arguments "$arguments" '{jsonrpc: "2.0", id: 1, method: "tools/call", params: {name: $tool, arguments: $arguments}}')" | jq -er 'if .result.isError then error(.result.content[0].text) else .result.content[0].text end'
}

mcp_status() {
  curl -s -o /dev/null -D "$3.headers" -w '%{http_code}' -X POST "$(address "$1")/mcp" -H "authorization: Bearer $(cat "$2")" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
}
