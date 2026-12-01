#!/usr/bin/env bash
# Fail if tracked (or staged) files contain machine-specific absolute paths (check-paths.cjs, which
# native Windows runs directly). Optional pathspecs limit the scan. This file is also linked from
# the framework repository's scripts/, so find check-paths.cjs beside the link's target.
set -euo pipefail
self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self")
  case $target in /*) self=$target ;; *) self=$(dirname "$self")/$target ;; esac
done
exec node "$(dirname "$self")/check-paths.cjs" "$@"
