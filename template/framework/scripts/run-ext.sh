#!/usr/bin/env bash
# Run an extension with only its declared environment.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
# Callers such as Dagu run with a cleared environment, so load the project's
# mise env (FYSO_EXT_*_PORT from conf.d, decrypted secrets) before filtering it.
# A Dagu step knows this installation's age key only as FYSO_COMPOSIO_AGE_KEY_FILE (run-dagu.sh);
# without it mise cannot open the secrets when the key is not at its default path.
if [ -z "${MISE_SOPS_AGE_KEY_FILE:-${SOPS_AGE_KEY_FILE:-}}" ] && [ -n "${FYSO_COMPOSIO_AGE_KEY_FILE:-}" ]; then
  export MISE_SOPS_AGE_KEY_FILE="$FYSO_COMPOSIO_AGE_KEY_FILE"
fi
exec mise exec -- node framework/scripts/extensions.cjs run "$@"
