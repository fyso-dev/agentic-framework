#!/usr/bin/env bash
# Run the unpackaged app with the pinned Electron (development only; F6 packages it).
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d node_modules ] || npm ci --no-audit --no-fund
# npm 11 does not run electron's install script here, so fetch the binary explicitly.
[ -x node_modules/electron/dist/electron ] || node node_modules/electron/install.js
flags=()
if [ "$(uname)" = Linux ] && [ "$(stat -c %u:%a node_modules/electron/dist/chrome-sandbox)" != "0:4755" ]; then
  # Without a root-owned chrome-sandbox, Chromium aborts where unprivileged user namespaces
  # are restricted (stock Ubuntu 24.04). The package (F6) installs it root-owned.
  echo "fyso: chrome-sandbox is not root-owned 4755; running without Chromium's OS sandbox (development only)." >&2
  flags+=(--no-sandbox)
fi
exec node_modules/electron/dist/electron ${flags[@]+"${flags[@]}"} . "$@"
