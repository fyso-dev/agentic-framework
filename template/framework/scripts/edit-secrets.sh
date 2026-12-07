#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"
export SOPS_AGE_KEY_FILE="$(admin_age_key)"
exec sops edit secrets.enc.yaml
