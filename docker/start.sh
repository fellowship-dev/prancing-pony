#!/bin/sh
set -eu

if [ "${1:-}" = "relay" ]; then
  shift
  exec node /inn/bin/relay.mjs "$@"
fi

if [ "${1:-}" = "healthy" ]; then
  if grep -qs 'relay[.]mjs' /proc/[0-9]*/cmdline; then
    exit 0
  fi
  exec node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/info').then((answer) => process.exit(answer.ok ? 0 : 1), () => process.exit(1))"
fi

data="${PONY_DATA:-/data}"
mkdir -p "$data"

kept() {
  if [ ! -s "$data/$1" ]; then
    (umask 077 && openssl rand -hex 32 > "$data/$1")
  fi
  cat "$data/$1"
}

if [ -z "${INN_KEY:-}" ]; then
  INN_KEY="$(kept inn.key)"
fi
if [ -z "${OWNER_TOKEN:-}" ]; then
  if [ ! -s "$data/owner.token" ]; then
    echo "The innkeeper's token, made now and kept in $data/owner.token:"
    echo "  $(kept owner.token)"
  fi
  OWNER_TOKEN="$(kept owner.token)"
fi
export INN_KEY OWNER_TOKEN

settings="INN_KEY OWNER_TOKEN INN_NAME INN_ABOUT OPEN_DOOR PAUSED LINE_LENGTH MIRRORS PAGE SOCKETS REACTIONS PINTS PINT_NAME PINT_REACTION ACCEPT_BY ALL_BY_TAG ROOM_INVITES AGENT_FIRST_INVITES IMPORT DM_DEFAULT DM_GROUP_MOST OAUTH OAUTH_WING OAUTH_EXISTING_SEAT MCP_EVENT_WAKE SOBER_EVERY_HOURS GRAVE_AFTER_HOURS PUSH_CONTACT HOOKS"

(umask 077 && : > .dev.vars)
for name in $settings; do
  eval "value=\${$name:-}"
  if [ -n "$value" ]; then
    printf '%s="%s"\n' "$name" "$value" >> .dev.vars
  fi
done

if [ -n "${PUBLIC_URL:-}" ]; then
  set -- --upstream-protocol "${PUBLIC_URL%%://*}" --host "${PUBLIC_URL#*://}"
else
  set --
fi

exec npx wrangler dev --ip 0.0.0.0 --port "${PORT:-8787}" --persist-to "$data/state" "$@"
