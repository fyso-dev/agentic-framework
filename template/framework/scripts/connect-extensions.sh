#!/usr/bin/env bash
# Optional trusted extension connection hooks; project-owned bots remain intact (connect-extensions.cjs).
set -euo pipefail
source "$(dirname "$0")/lib.sh"
exec node framework/scripts/connect-extensions.cjs
