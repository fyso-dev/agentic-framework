#!/usr/bin/env bash
# Start the project in the background and wait until the gateway answers.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_env FYSO_ADMIN_PASSWORD FYSO_DATA FYSO_WEB_DOMAIN
web_scheme >/dev/null
shared_login || require_env FYSO_AUTH_USERS
[ "${FYSO_BIND:-127.0.0.1}" = 127.0.0.1 ] || fail "HTTP web login is local-only. Remote HTTPS deployment is not configured."

node framework/scripts/mcp-config.cjs
node framework/scripts/extensions.cjs check
# Extensions without their required secrets do not stop the start: they wait, idle, until set.
node framework/scripts/extensions.cjs pending | sed 's/^/warning: /' >&2
node framework/scripts/panel-data.cjs config

# Extension connection hooks sync with outside services (Fyso Biz). The stack works without
# them and they run again on the next start, so a failed hook is reported, not a failed start.
# Access decisions stay live and fail closed in each extension's own policy.
connect_extensions() {
  framework/scripts/connect-extensions.sh && return
  printf "warning: an extension's connection step failed (see above). The services are running; it runs again on the next start. 'mise run doctor' to inspect.\n" >&2
}

# Native team apply reconciles only missing or changed entries. A failed first
# restore must remain retryable even when process-compose is already up.
restoring="$FYSO_DATA/omb/.fyso-restoring"
restored="$FYSO_DATA/omb/.fyso-restored"
restore_initial_team() {
  mkdir -p "$FYSO_DATA/omb"
  touch "$restoring"
  framework/scripts/restore.sh
  # New projects use the declared team. Snapshots have their own roster and memory.
  if [ ! -s state/bots/team.yaml ]; then
    framework/scripts/bots.sh check
  fi
  mv "$restoring" "$restored"
}

if stack_running; then
  if [ -f "$restoring" ] && [ ! -f "$restored" ]; then
    restore_initial_team
  fi
  # After `copier update` with the stack up: still repair models the engines retired (D37).
  node framework/scripts/managed-mcp.cjs
  framework/scripts/bots.sh repair || true
  node framework/scripts/connector-preferences.cjs restore
  node framework/scripts/app-access.cjs restore
  connect_extensions
  echo "Already running. 'mise run status' to inspect, 'mise run down' to stop."
  exit 0
fi

busy=()
for p in $(block_ports); do
  if port_in_use "$p"; then
    if [ "$p" = "${FYSO_AUTH_PORT:-}" ] && ! shared_login; then
      fail "web login port $p is in use (port_base + 9). Move the existing listener, or use a project-local Unix socket for a project app."
    fi
    busy+=("$p")
  fi
done
[ ${#busy[@]} -eq 0 ] || fail "ports in use: ${busy[*]}. Another program (or project) uses this block; change port_base."

if ! shared_login && [[ ${FYSO_AUTH_PORT:-} =~ ^[0-9]+$ ]]; then
  for app_config in project/apps/*/Caddyfile; do
    [ -f "$app_config" ] || continue
    if grep -Eq "^[[:space:]]*reverse_proxy[[:space:]].*(127[.]0[.]0[.]1|localhost):${FYSO_AUTH_PORT}([[:space:]/]|$)" "$app_config"; then
      printf 'warning: %s routes to the reserved web login port %s (port_base + 9). Check the app listener before starting.\n' "$app_config" "$FYSO_AUTH_PORT" >&2
    fi
  done
fi
shared_login || framework/scripts/install-web-auth.sh
# With FYSO_CONFINE=strict OMB and Dagu run confined (D93): check the sandbox and give the
# project its own age key. Off by default (D103).
if [ "${FYSO_CONFINE:-off}" != off ]; then
  node framework/scripts/confine.cjs check
  node framework/scripts/project-key.cjs ensure
fi
mkdir -p "$FYSO_DATA/logs"
pc up --detached >>"$FYSO_DATA/logs/up.log" 2>&1

printf 'Starting'
for _ in $(seq 1 120); do
  if framework/scripts/health.sh caddy 2>/dev/null; then
    printf ' ready.\n\n'
    # First start on a fresh data dir: rebuild bots and memory from git.
    if [ ! -f "$restored" ]; then
      restore_initial_team
      echo
    fi
    # Models an engine no longer offers would make OMB reject every bot (D37).
    node framework/scripts/managed-mcp.cjs
    framework/scripts/bots.sh repair || true
    node framework/scripts/connector-preferences.cjs restore
    node framework/scripts/app-access.cjs restore
    connect_extensions
    # Fill the panel's checklist right away (runs in Dagu, in the background).
    curl -fsS -o /dev/null -u "$FYSO_ADMIN_USER:$FYSO_ADMIN_PASSWORD" -H 'Content-Type: application/json' \
      -d '{}' "http://127.0.0.1:$FYSO_DAGU_PORT/api/v1/dags/fyso-setup-check/enqueue" || true
    curl -fsS -o /dev/null -u "$FYSO_ADMIN_USER:$FYSO_ADMIN_PASSWORD" -H 'Content-Type: application/json' \
      -d '{}' "http://127.0.0.1:$FYSO_DAGU_PORT/api/v1/dags/fyso-observability/enqueue" || true
    login="local web login"; ! shared_login || login="shared web login"
    cat <<MSG
  Panel        $(web_origin panel)     ($login)
  Dagu         $(web_origin dagu)
  OpenMausBot  $(web_origin omb)         (same web session)

  mise run status · mise run logs <dagu|omb|caddy> · mise run doctor · mise run down
MSG
    exit 0
  fi
  printf '.'; sleep 2
done
printf '\n'
pc process list || true
fail "the stack did not become ready in 4 minutes. See .data/logs/ or 'mise run logs <name>'."
