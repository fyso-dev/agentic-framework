#!/usr/bin/env bash
# Health checks (PLAN §8). Exit 1 if any check fails.
set -uo pipefail
source "$(dirname "$0")/lib.sh"

failures=0
ok()   { printf '  ✓ %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*"; }
bad()  { printf '  ✗ %s\n' "$*"; failures=$((failures + 1)); }

echo "Secrets"
if [ -n "${FYSO_ADMIN_PASSWORD:-}" ]; then
  ok "secrets.enc.yaml decrypted"
  [ "$FYSO_ADMIN_PASSWORD" = admin ] && bad "technical Dagu credential is still admin; rotate it with mise run secrets"
else
  bad "secrets not loaded: run 'mise run setup', and check your age key"
fi

if [ -n "${FYSO_AUTH_UPSTREAM:-}" ]; then
  ok "web login is shared ($FYSO_AUTH_UPSTREAM)"
else
  [ -n "${FYSO_AUTH_USERS:-}" ] && ok "local web users configured" || bad "run mise run setup to create local web users"
fi
# One authority per environment (D117). Managed mode without a session slot refuses everyone.
if ! mode=$( (auth_mode) 2>&1); then
  bad "${mode#*: }"
elif [ "$mode" = managed ]; then
  sessions=$(ls "$FYSO_ROOT"/extensions/*/session.caddy 2>/dev/null | wc -l | tr -d ' ')
  if [ "$sessions" = 1 ]; then
    ok "access is managed by an extension; the local web login is not accepted"
  else
    bad "FYSO_AUTH_MODE=managed needs exactly one extension with a session (extensions/*/session.caddy), found $sessions"
  fi
fi
[ "${FYSO_BIND:-127.0.0.1}" = 127.0.0.1 ] || bad "HTTP web login must remain bound to loopback"

if [ -f "$FYSO_ROOT/project/mcp-relay.json" ]; then
  relay=$(node framework/scripts/mcp-access.cjs 2>/dev/null) || relay="misconfigured could not check the MCP relay switch"
  case "$relay" in
    enabled\ *) ok "${relay#* }" ;;
    *) bad "${relay#* }" ;;
  esac
else
  ok "MCP relay is off"
fi

echo "Confinement"
if [ "${FYSO_CONFINE:-off}" = off ]; then
  warn "OMB and Dagu are not confined (FYSO_CONFINE=off; set it to strict to confine them)"
elif ! result=$(node framework/scripts/confine.cjs check 2>&1); then
  bad "${result#confine: }"
elif ! result=$(node framework/scripts/project-key.cjs check 2>&1); then
  bad "${result#project-key: }"
elif result=$(node framework/scripts/confine.cjs selftest --root "$FYSO_ROOT" --data "$FYSO_DATA" \
    --project "${FYSO_PROJECT:-}" --port "${FYSO_HTTP_PORT:-}" --shared-key "$(admin_age_key)" \
    --shared-key "$HOME/.config/mise/age.txt" 2>&1); then
  ok "OMB and Dagu $result"
else
  bad "${result#confine: }"
fi

echo "Extensions"
node framework/scripts/extensions.cjs check && ok "extension ports and configuration" || bad "extension configuration failed"
while read -r line; do warn "$line"; done < <(node framework/scripts/extensions.cjs pending)
# Each extension's check (doctor.cjs, or doctor.sh), through its launcher: extensions.cjs doctors.
while read -r state check; do
  [ "$state" = ok ] && ok "$check" || bad "$check failed"
done < <(node framework/scripts/extensions.cjs doctors || true)

echo "Tools"
for t in dagu openmausbot caddy process-compose sops; do
  command -v "$t" >/dev/null && ok "$t" || bad "$t missing: run 'mise install'"
done

echo "Logins"
# Only engines a bot uses are required; at least one must be signed in (PLAN D32).
used=" $(node framework/scripts/panel-data.cjs engines 2>/dev/null | tr '\n' ' ')"
signed=0
login() { # <engine> <status command...>
  local engine=$1; shift
  if command -v "$engine" >/dev/null && "$@" >/dev/null 2>&1; then
    ok "$engine signed in"; signed=$((signed + 1))
  elif [[ $used == *" $engine "* ]]; then
    if [ "$engine" = pi ] && ! pi_path >/dev/null; then
      bad "Pi is missing but project/bots/team.yaml uses it: run 'mise run engine:pi', then restart the stack"
    else
      bad "$engine is not signed in but project/bots/team.yaml uses it: sign in, or move those bots to a signed-in engine"
    fi
  else
    warn "$engine is not signed in (optional: no bot uses it)"
  fi
}
login claude claude auth status
login codex codex login status
login pi pi auth check --provider openai-codex --no-refresh
[ "$signed" -gt 0 ] || bad "no coding engine is signed in: run 'claude' and /login, 'codex login --device-auth', or 'mise run engine:pi' followed by 'pi auth login openai-codex'"
if command -v claude >/dev/null; then
  while read -r line; do warn "$line"; done < <(node framework/scripts/claude-trust.cjs)
fi

echo "Isolation"
[ "${OPENMAUSBOT_URL:-}" = "http://127.0.0.1:$FYSO_OMB_PORT" ] \
  && ok "openmausbot CLI targets this project (:$FYSO_OMB_PORT)" \
  || bad "OPENMAUSBOT_URL does not point at this project's OpenMausBot"

if stack_running; then
  echo "Running stack"
  framework/scripts/health.sh connector-setup 2>/dev/null \
    && ok "Composio setup service" \
    || bad "Composio setup service unavailable at Unix socket $(connector_setup_socket)"
  framework/scripts/health.sh dagu  && ok "Dagu answers on :$FYSO_DAGU_PORT"  || bad "Dagu does not answer"
  framework/scripts/health.sh omb   && ok "OpenMausBot answers on :$FYSO_OMB_PORT" || bad "OpenMausBot does not answer"
  if [[ $used == *" pi "* ]]; then
    node framework/scripts/check-native-dagu.cjs && ok "OpenMausBot's project Dagu MCP responds (bot access tested separately)" \
      || bad "OpenMausBot's project Dagu MCP is missing, disabled, misconfigured or unavailable"
  fi
  env_id=$(openmausbot doctor --json --port "$FYSO_OMB_PORT" 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).server.environmentId||"")}catch{console.log("")}})')
  if [ -n "$env_id" ] && [ "$env_id" = "$(cat "$FYSO_DATA/omb/environment-id" 2>/dev/null)" ]; then
    ok "OpenMausBot is this project's instance (environment $env_id)"
  else
    bad "could not confirm OpenMausBot's instance (environment-id mismatch)"
  fi
  framework/scripts/health.sh web-auth && ok "web login service answers" || bad "web login service is unavailable"
  if [ "${FYSO_WEB_SCHEME:-http}" = https ]; then
    public_status=0
    public=$(node framework/scripts/gateway-probe.cjs) || public_status=$?
    while read -r result host; do
      case "$result" in
        ok) ok "public gateway reaches this project ($host)" ;;
        warn) warn "public gateway check: $host" ;;
        bad) bad "public gateway did not reach this project ($host)" ;;
      esac
    done <<< "$public"
    if [ "$public_status" -ne 0 ] && [ -z "$public" ]; then
      bad "could not inspect the public gateway"
    fi
  fi
  framework/scripts/health.sh caddy && ok "gateway denies unauthenticated access" || bad "gateway is not denying unauthenticated access"
  node framework/scripts/check-web-auth.cjs && ok "web session boundary (authenticated browser E2E is a separate check)" || bad "web session verification failed"
  framework/scripts/bots.sh check >/dev/null 2>&1 && ok "bots match project/bots/team.yaml" \
    || warn "bots differ from project/bots/team.yaml (tuned in OpenMausBot? the snapshot records it in state/bots/; 'mise run bots:plan' shows the difference)"
else
  echo "Ports (stack not running)"
  for p in $(block_ports); do port_in_use "$p" && bad "port $p is in use" || ok "port $p free"; done
fi

echo
[ "$failures" -eq 0 ] && echo "All checks passed." || { echo "$failures check(s) failed."; exit 1; }
