#!/usr/bin/env bash
# Two clean devices, one room host, one courier and one site host in one Linux box, without root.
# Usage from any directory: bash /path/to/devices.sh browser|agent [wait seconds]
#                           bash /path/to/devices.sh certificate NAME KEY_FILE CERTIFICATE_FILE
# Each of the five gets its own network stack, address, process list, home and temporary folders.
# Only the bridge connects them. A sixth process, the test control, has no network and
# searches the two hosts through sockets that no device can open. There is no route out. Needs unshare, nsenter, openssl, curl,
# Chromium, TOOLS with an extracted iproute2 and libnss3-tools, and SITE with the site's
# frontend folder, built for https://pony.internal:3097 and https://room.internal:8787.
set -euo pipefail

certificate() {
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 \
    -subj "/CN=$1" -addext "subjectAltName=DNS:$1" -keyout "$2" -out "$3" 2>/dev/null
}
if [[ ${1:-} == certificate ]]; then shift; umask 077; certificate "$@"; exit; fi

export TOOLS=${TOOLS:?folder with iproute2 and libnss3-tools} SITE=${SITE:?built site frontend folder}
order=${2:-${1:?browser or agent}} here=$(cd "$(dirname "$0")" && pwd)
libs=$(find "$TOOLS" -name '*.so*' -printf '%h\n' | sort -u | paste -sd:)
ip() { LD_LIBRARY_PATH=$libs "$TOOLS/usr/bin/ip" "$@"; }

if [[ $1 == net ]]; then
  ip link add br0 type bridge
  ip link set br0 up
  declare -A address=([room]=10.77.0.1 [fern]=10.77.0.2 [rowan]=10.77.0.3 [courier]=10.77.0.4 [site]=10.77.0.5)
  for name in room courier site fern rowan control; do
    unshare -mnpuif --mount-proc bash "$here/devices.sh" device "$name" "$order" "$3" "$4" &
    # The test control has no network. It uses only the folders mounted for it below.
    [[ $name != control ]] || continue
    until child=$(pgrep -P $!); do sleep 0.02; done
    ip link add "$name" type veth peer name eth0 netns "$child"
    ip link set "$name" master br0 up
    nsenter -n -t "$child" env LD_LIBRARY_PATH="$libs" "$TOOLS/usr/bin/ip" addr add "${address[$name]}/24" dev eth0
    nsenter -n -t "$child" env LD_LIBRARY_PATH="$libs" "$TOOLS/usr/bin/ip" link set lo up
    nsenter -n -t "$child" env LD_LIBRARY_PATH="$libs" "$TOOLS/usr/bin/ip" link set eth0 up
  done
  # Leaving this shell ends everything, so the first failure stops the walk.
  # The site has no end of its own. Wait for the other five.
  for name in room courier fern rowan control; do wait -n || exit 1; done
  exit 0
fi

if [[ $1 == device ]]; then
  name=$2 order=$3 seconds=$4 kit=$5
  hostname "$name"
  mount --bind "$kit/hosts" /etc/hosts
  mkdir -p /dev/shm
  for folder in /tmp /var/tmp /dev/shm; do mount -t tmpfs -o mode=1777 none "$folder"; done
  mkdir /tmp/kit
  mount --bind "$kit/$name" /tmp/kit
  mount -o remount,bind,ro /tmp/kit
  # Each host has the folder of its own control socket. Only the test control has both. Rowan
  # can only leave digests to search for. Fern and the site have none.
  case $name in room | courier) seen=$name ;; rowan) seen=parts ;; control) seen='room courier parts' ;; *) seen= ;; esac
  for folder in $seen; do
    mkdir -p "/tmp/control/$folder"
    mount --bind "$kit/control/$folder" "/tmp/control/$folder"
  done
  if [[ $name == site ]]; then mkdir /tmp/site; mount --bind "$SITE" /tmp/site; fi
  # Only the room host sees the source checkout. No one sees another's kit or the previous home.
  root=$here
  [[ $name == room ]] || { root=/tmp/kit; mount -t tmpfs none "$(cd "$here/../../.." && pwd)"; }
  mount -t tmpfs none "$(dirname "$kit")"
  mount -t tmpfs -o mode=700 none "$HOME"
  export CHECKOUT=$here TMPDIR=/tmp NODE_EXTRA_CA_CERTS=/tmp/kit/ca.pem
  cd "$HOME"
  [[ $name == control ]] || until grep -q eth0 /proc/net/route; do sleep 0.02; done
  exec node "$root/devices.mjs" "$name" "$order" "$seconds"
fi

# Setup. Everything here is public material, except each host's own certificate key.
PREPARING=$(date +%s%3N)
seconds=${2:-300}
kit=$(mktemp -d "$HOME/kit-XXXXXX")
trap 'rm -rf "$kit"' EXIT
mkdir -p "$kit"/{room,courier,site,fern,rowan} "$kit"/control/{room,courier,parts}
for host in room courier site; do
  name=$host.internal
  [[ $host != site ]] || name=pony.internal
  certificate "$name" "$kit/$host/key.pem" "$kit/$host/cert.pem"
done
certutil() { LD_LIBRARY_PATH=$libs "$TOOLS/usr/bin/certutil" "$@"; }
mkdir "$kit/fern/nssdb" "$kit/fern/node_modules"
certutil -d "sql:$kit/fern/nssdb" -N --empty-password
for host in room courier site; do
  certutil -d "sql:$kit/fern/nssdb" -A -t C,, -n "$host" -i "$kit/$host/cert.pem"
done
cp -r "$here/../../node_modules/playwright-core" "$kit/fern/node_modules/"
for name in room courier site fern rowan control; do
  cat "$kit"/{room,courier,site}/cert.pem > "$kit/$name/ca.pem"
  cp "$here/devices.mjs" "$here/courier.mjs" "$kit/$name/"
done
printf '127.0.0.1 localhost\n10.77.0.1 room.internal\n10.77.0.4 courier.internal\n10.77.0.5 pony.internal\n' > "$kit/hosts"
STARTED=$(date +%s%3N)
export STARTED PREPARING
unshare -Urmnpif --mount-proc bash "$here/devices.sh" net "$1" "$seconds" "$kit"
