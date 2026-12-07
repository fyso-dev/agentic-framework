#!/usr/bin/env bash
# Run the extension's existing headless suite against the local Biz stack.
set -euo pipefail

framework=$(cd "$(dirname "$0")/../.." && pwd)
extension=${FYSO_SMOKE_BIZ_CHECKOUT:-"$framework/../fyso-ext-biz"}
business=${FYSO_BUSINESS_ROOT:-"$framework/../../fyso/fyso-business"}
runner="$extension/scripts/e2e-local/run.sh"

[[ -f "$runner" ]] || { echo "Set FYSO_SMOKE_BIZ_CHECKOUT to a checkout with scripts/e2e-local/run.sh." >&2; exit 2; }
[[ -f "$business/infra/local/orquestador.mjs" ]] || { echo "Set FYSO_BUSINESS_ROOT to a checkout with infra/local." >&2; exit 2; }

case "${1:-}" in
  '') args=() ;;
  --preflight-only) args=(--preflight-only) ;;
  *) echo "Usage: $0 [--preflight-only]" >&2; exit 2 ;;
esac

biz_url=${E2E_BIZ_URL:-http://localhost:8787}
if [[ ! "$biz_url" =~ ^http://(localhost|127\.0\.0\.1):[0-9]+$ ]]; then
  echo "E2E_BIZ_URL must be a loopback HTTP origin." >&2
  exit 2
fi

docker info --format '{{.ServerVersion}}' >/dev/null 2>&1 || {
  echo "Docker is unavailable. Start the local Docker engine to run the seeded Biz stack." >&2
  exit 2
}

export FYSO_BUSINESS_ROOT="$business" E2E_FRAMEWORK_REPO="$framework" E2E_BIZ_URL="$biz_url"
exec bash "$runner" "${args[@]}"
