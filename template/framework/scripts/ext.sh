#!/usr/bin/env bash
# Extension lifecycle (ext:* tasks, the panel's fyso-ext-install and fyso-ext-remove, saving an
# extension's secrets): ext.cjs, one implementation for every system (native Windows has no Bash).
# Kept for callers that name this script.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
exec node framework/scripts/ext.cjs "$@"
