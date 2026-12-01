#!/usr/bin/env bash
# The panel's setup check and bot plan and apply: panel-actions.cjs, one implementation for every
# system (native Windows has no Bash). Kept for callers that name this script.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_env FYSO_ROOT FYSO_DATA FYSO_OMB_PORT
exec node framework/scripts/panel-actions.cjs "$@"
