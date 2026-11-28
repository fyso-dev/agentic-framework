#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
exec mise exec "aqua:astral-sh/uv@0.5.1" "aqua:getsops/sops@3.13.3" "aqua:FiloSottile/age@1.3.2" "npm:yaml@2.8.1" "aqua:gitleaks/gitleaks@8.30.1" node@24.15.0 -- "${PYTHON:-python3}" -m unittest "${@:-tests.test_distribution}"
