#!/usr/bin/env bash
# Install the pinned Tinyauth binary from the bundle or Fyso release.
set -euo pipefail
exec node "$(dirname "$0")/cache-tinyauth.cjs"
