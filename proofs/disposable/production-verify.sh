#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: bash proofs/disposable/production-verify.sh PACKAGE-DIR" >&2
  exit 2
fi

repo="$(cd "$(dirname "$0")/../.." && pwd)"
package="$(cd "$1" && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
export WRANGLER_SEND_METRICS=false

(cd "$package" && shasum -a 256 -c SHA256SUMS)
node "$repo/proofs/disposable/production-rehearsal.mjs" "$package"
"$repo/node_modules/.bin/wrangler" deploy --no-bundle --dry-run \
  --config "$package/wrangler.json" --outdir "$scratch"
