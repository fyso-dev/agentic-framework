#!/usr/bin/env bash
set -euo pipefail
if [ "$(uname)" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  echo "Fyso Workbench needs a display on Linux. Run: xvfb-run -a $0 $*" >&2
  exit 1
fi
exec node "$(dirname "$0")/../workbench/launch.ts" "$@"
