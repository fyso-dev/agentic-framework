#!/usr/bin/env bash
# Snapshot steps, run by the `fyso-snapshot` workflow (PLAN §6): snapshot.cjs, which native Windows
# runs directly.
#   snapshot.sh bots     export the running bots    -> state/bots/team.yaml
#   snapshot.sh memory   copy each bot's memory     -> state/memory/<bot name>/
#   snapshot.sh commit   scan with gitleaks, commit (and push if a remote exists)
set -euo pipefail
source "$(dirname "$0")/lib.sh"
exec node framework/scripts/snapshot.cjs "$@"
