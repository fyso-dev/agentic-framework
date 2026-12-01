#!/usr/bin/env bash
# Panel actions use native CLIs and APIs. Stdout is the JSON workflow output.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_env FYSO_ROOT FYSO_DATA FYSO_OMB_PORT
# Plan and apply are panel-actions.cjs's (native Windows runs them without Bash).
case "${1:-}" in plan|apply) exec node framework/scripts/panel-actions.cjs "$1" ;; esac
omb() { openmausbot "$@" --port "$FYSO_OMB_PORT"; }
# A private temporary file keeps previews away from versioned configuration.
tmp=$(mktemp -d "${TMPDIR:-/tmp}/fyso-panel.XXXXXXXX")
lock=
cleanup() {
  if [ -n "$lock" ]; then rmdir "$lock"; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
team="$tmp/team.yaml"
if [ -n "${TEAM_B64:-}" ]; then
  node -e 'process.stdout.write(Buffer.from(process.env.TEAM_B64,"base64"))' > "$team"
else
  cp project/bots/team.yaml "$team"
fi
node framework/scripts/render-team.cjs "$team" "$FYSO_ROOT/project/bots" > "$tmp/rendered.yaml"
case "${1:-}" in
  check)
    export FYSO_CLAUDE_OK=false FYSO_CODEX_OK=false FYSO_PI_OK=false FYSO_DAGU_OK=false
    if command -v claude >/dev/null && claude auth status >/dev/null 2>&1; then FYSO_CLAUDE_OK=true; fi
    if command -v codex >/dev/null && codex login status >/dev/null 2>&1; then FYSO_CODEX_OK=true; fi
    if command -v pi >/dev/null && pi auth check --provider openai-codex --no-refresh >/dev/null 2>&1; then FYSO_PI_OK=true; fi
    if framework/scripts/health.sh dagu >/dev/null 2>&1; then FYSO_DAGU_OK=true; fi
    omb models --json > "$tmp/models.json"
    # A team OMB rejects (e.g. a model the engine no longer offers) is a check result,
    # not a crash: keep its JSON error so the panel can say which bot and why.
    omb team apply "$tmp/rendered.yaml" --dry-run --json > "$tmp/plan.json" || true
    # Extension Setup steps (D51): pending while a required secret is empty, then the
    # extension's own doctor decides. Dagu's cleared environment lacks the decrypted
    # secrets, so both read the project's mise environment.
    : > "$tmp/ext-setup.tsv"
    for file in extensions/*/setup.yaml; do
      [ -f "$file" ] || continue
      id=$(basename "$(dirname "$file")")
      if [ -n "$(mise exec -- node -e 'console.log(require("./framework/scripts/extensions.cjs").missing(process.argv[1]).join(","))' "$id")" ]; then state=pending
      elif [ -f "extensions/$id/doctor.sh" ] && ! framework/scripts/run-ext.sh "$id" -- bash "extensions/$id/doctor.sh" >/dev/null 2>&1; then state=failed
      else state=done; fi
      printf '%s\t%s\n' "$id" "$state" >> "$tmp/ext-setup.tsv"
    done
    node framework/scripts/panel-data.cjs check "$tmp/models.json" "$tmp/plan.json" "$tmp/ext-setup.tsv"
    ;;
  *) fail 'usage: panel-actions.sh <check|plan|apply>' ;;
esac
