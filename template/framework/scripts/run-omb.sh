#!/usr/bin/env bash
# OpenMausBot for this project only: own data dir and ports.
# Bots see this process's environment and have a shell, so it gets only the
# basics, the Dagu MCP address and credentials (read by .mcp.json), and secrets
# explicitly named BOT_* in secrets.enc.yaml (PLAN §3.1).
set -euo pipefail
source "$(dirname "$0")/lib.sh"
# Record the code this start loads: fyso-update restarts the process when it changes.
node framework/scripts/service-state.cjs started omb || true
require_env FYSO_ROOT FYSO_DATA FYSO_OMB_PORT FYSO_OMB_WEBHOOK_PORT FYSO_HTTP_PORT FYSO_DAGU_PORT FYSO_ADMIN_USER FYSO_ADMIN_PASSWORD
web_scheme >/dev/null
mkdir -p "$FYSO_DATA/omb" "$FYSO_DATA/npm-cache"
bot_env=()
# A nested mise invocation must use this installation's key path. In strict mode
# confine.cjs supplies only the sandbox's project key.
if [ "${FYSO_CONFINE:-off}" = off ] && [ -n "${MISE_SOPS_AGE_KEY_FILE:-${SOPS_AGE_KEY_FILE:-}}" ]; then
  bot_env+=("MISE_SOPS_AGE_KEY_FILE=$(admin_age_key)")
fi
while IFS='=' read -r name _; do
  [[ $name == BOT_* || $name == FYSO_EXT_*_PORT ]] && bot_env+=("$name=${!name}")
done < <(env)
# Claude Code cuts each MCP server's instructions at 4,096 characters by default. A server that
# hands its bot a longer starting context needs more, and learns the size from this variable (D121).
bot_env+=("CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH=${CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH:-10000}")
claude_token=$(claude_token_env)
[ -z "$claude_token" ] || bot_env+=("$claude_token")
# Self-hosted connected apps use OMB's native Composio support. The encrypted
# project secret is mapped only into this server, never inherited from the host.
# Process-compose can retain an old environment after a panel key update.
# Prefer the current encrypted project value on every native server start.
composio_secret=''
if [ -f secrets.enc.yaml ]; then
  for candidate in COMPOSIO_API_KEY FYSO_COMPOSIO_API_KEY; do
    if grep -q "^$candidate:" secrets.enc.yaml; then composio_secret="$candidate"; break; fi
  done
fi
if [ -n "$composio_secret" ]; then
  composio_key=$(SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-${MISE_SOPS_AGE_KEY_FILE:-$HOME/.config/mise/age.txt}}" \
    sops decrypt --extract "[\"$composio_secret\"]" secrets.enc.yaml)
  bot_env+=("COMPOSIO_API_KEY=$composio_key")
elif [ -n "${FYSO_COMPOSIO_API_KEY:-}" ]; then
  bot_env+=("COMPOSIO_API_KEY=$FYSO_COMPOSIO_API_KEY")
fi
# Project identity (D92): OMB applies brand.json only with a whitelabel licence
# (OMB_LICENSE_KEY in secrets.enc.yaml); without one it keeps its own name.
node "$FYSO_ROOT/framework/scripts/brand.cjs" install
if [ -f secrets.enc.yaml ] && grep -q '^OMB_LICENSE_KEY:' secrets.enc.yaml; then
  bot_env+=("OMB_LICENSE_KEY=$(SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-${MISE_SOPS_AGE_KEY_FILE:-$HOME/.config/mise/age.txt}}" \
    sops decrypt --extract '["OMB_LICENSE_KEY"]' secrets.enc.yaml)")
fi
# Resolve Pi before inserting the project wrapper; keep the resolved binary private
# to this OMB instance. If absent, the wrapper directs callers to mise run engine:pi.
pi_exec=$(pi_path || true)
# Bots have a shell: with FYSO_CONFINE=strict OMB runs confined to the project folder (D93, D103).
confined_exec \
  FYSO_PI_EXEC="$pi_exec" \
  PATH="$FYSO_ROOT/framework/bin:$PATH" \
  ${bot_env[@]+"${bot_env[@]}"} \
  OMB_PORT="$FYSO_OMB_PORT" \
  OMB_BRAND_FILE="$FYSO_DATA/brand/omb.json" \
  FYSO_DAGU_PORT="$FYSO_DAGU_PORT" \
  DAGU_MCP_AUTH="Basic $(printf '%s:%s' "$FYSO_ADMIN_USER" "$FYSO_ADMIN_PASSWORD" | base64 | tr -d '\n')" \
  OMB_WEBHOOK_PORT="$FYSO_OMB_WEBHOOK_PORT" \
  OMB_PUBLIC_URL="$(web_origin omb)" \
  npm_config_cache="$FYSO_DATA/npm-cache" \
  openmausbot serve --port "$FYSO_OMB_PORT" --data-dir "$FYSO_DATA/omb" --no-pair --no-open
