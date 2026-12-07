#!/usr/bin/env bash
set -euo pipefail
umask 077

here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$here/../.." && pwd)
root="$checkout/.data/publication-smoke"
local_panel=${FYSO_SMOKE_LOCAL_PANEL:-0}
reset_member=${FYSO_SMOKE_RESET_MEMBER:-0}
biz_checkout=${FYSO_SMOKE_BIZ_CHECKOUT:-"$checkout/../fyso-ext-biz"}
case "$local_panel" in 0|1) ;; *) echo "FYSO_SMOKE_LOCAL_PANEL must be 0 or 1." >&2; exit 2 ;; esac
framework=fyso-runtime-0954d2815a25
extension=v0.8.11
tenant=smoke-sebastian-skalo-1b454
action=${1:-up}

case "$action" in up|prepare|walkthrough|connect|connect-member|doctor|down) ;; *) exit 2 ;; esac
case "$reset_member:$action" in
  0:*|1:up|1:walkthrough) ;;
  *) echo "FYSO_SMOKE_RESET_MEMBER must be 0, or 1 with up or walkthrough." >&2; exit 2 ;;
esac
mkdir -p "$root"
lock="$root/.lock"
mkdir "$lock" || { echo "Another smoke setup is running, or $lock needs attention." >&2; exit 1; }
trap 'rmdir "$lock"' EXIT

use_project_key() {
  export MISE_SOPS_AGE_KEY_FILE="$PWD/.data/dev-smoke/age.txt"
  export SOPS_AGE_KEY_FILE="$MISE_SOPS_AGE_KEY_FILE"
}

configure_workflow_key() {
  local base=.data/dagu/base.yaml
  mkdir -p .data/dagu
  if [[ -f "$base" ]] && grep -q '^# Smoke project age key$' "$base"; then return; fi
  if [[ -f "$base" ]] && grep -q '^env:' "$base"; then
    echo "Existing Dagu environment in $PWD/$base. Add the smoke age key there before continuing." >&2
    return 1
  fi
  cat >> "$base" <<'YAML'

# Smoke project age key
env:
  - MISE_SOPS_AGE_KEY_FILE: ${FYSO_COMPOSIO_AGE_KEY_FILE}
  - SOPS_AGE_KEY_FILE: ${FYSO_COMPOSIO_AGE_KEY_FILE}
YAML
}

prepare_project() {
  local name=$1 port=$2 project="$root/$1" marker="$root/.$1-managed"
  [[ ! -L "$project" ]] || { echo "Refusing a symlink: $project" >&2; return 1; }
  if [[ ! -f "$marker" ]]; then
    [[ ! -e "$project" && ! -L "$project" ]] || {
      echo "Refusing to use an existing directory: $project" >&2
      return 1
    }
    touch "$marker"
  fi

  if [[ ! -f "$project/.copier-answers.yml" ]]; then
    mise exec aqua:astral-sh/uv@0.5.1 -- uvx --from copier==9.19.1 \
      copier copy --trust --defaults --vcs-ref "$framework" \
      -d "project_name=$name" -d "project_slug=$name" -d "port_base=$port" -d admin_user=admin \
      gh:fyso-dev/agentic-framework "$project"
  fi

  (
    cd "$project"
    use_project_key
    [[ -d .git ]] || git init -q -b main
    if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
      git add -A
      git commit -qm 'Initialize published framework smoke project'
    fi
    mise trust
    mise install
    mkdir -p .data/dev-smoke
    if [[ "$name" == smoke-member && ! -d .data/omb && ! -f .data/dev-smoke/prepared && ! -f .copier-answers.ext-biz.yml ]]; then
      mise exec -- node "$here/member-seed.cjs"
    fi
    if [[ ! -f .data/dev-smoke/local-password ]]; then
      openssl rand -hex 16 > .data/dev-smoke/local-password
    fi
    FYSO_INITIAL_PASSWORD_FILE="$project/.data/dev-smoke/local-password" mise run setup
    if [[ ! -f .copier-answers.ext-biz.yml ]]; then
      mise run ext:add gh:fyso-dev/fyso-ext-biz -- --defaults --vcs-ref "$extension" \
        -d biz_url=https://fyso.biz -d "biz_access_organization=$tenant"
    fi
    if [[ ! -f .data/dev-smoke/prepared ]]; then
      git add -A
      git diff --cached --quiet || git commit -qm 'Prepare Biz smoke project'
      touch .data/dev-smoke/prepared
    fi
    configure_workflow_key
  )
}

existing_project() (
  local name=$1 task=$2 project="$root/$1"
  [[ -f "$root/.$name-managed" && -f "$project/.data/dev-smoke/prepared" ]] || {
    echo "Run make prepare before $task for $name." >&2
    return 1
  }
  cd "$project"
  use_project_key
  if [[ "$task" == up && "$local_panel" == 1 ]]; then
    export FYSO_DIST_PREVIEW_OVERLAY="$PWD/.data/dev-smoke/local-panel.json"
  fi
  mise run "$task"
)

archive_member() {
  local project="$root/smoke-member" backup
  if [[ ! -e "$project" && ! -L "$project" ]]; then return; fi
  if [[ -L "$project" || ! -d "$project" || ! -f "$root/.smoke-member-managed" ]]; then
    echo "Refusing to reset an unmanaged smoke-member directory: $project" >&2
    return 1
  fi
  if [[ -f "$project/.data/dev-smoke/prepared" ]]; then
    existing_project smoke-member down
  fi
  backup=$(mktemp -d "$root/.smoke-member-backup.XXXXXXXX")
  mv "$project" "$backup/smoke-member"
  printf 'Previous member project archived at %s\n' "$backup/smoke-member"
}

prepare_workflow() (
  cd "$root/smoke-admin"
  use_project_key
  mkdir -p project/dev-smoke project/workflows .data/dev-smoke/sessions
  install -m 600 "$here/biz-publication.cjs" project/dev-smoke/
  install -m 600 "$here/biz-publication.yaml" project/workflows/
  if [[ ! -f .data/dev-smoke/config.json ]]; then
    cat > .data/dev-smoke/config.json <<'JSON'
{
  "publisher": {"panel":"http://panel.smoke-admin-48420.localhost:48420","project":"."},
  "member": {"panel":"http://panel.smoke-member-48440.localhost:48440","project":"../smoke-member"},
  "team":"Smoke publication 001",
  "bots":["Smoke desk 001","Smoke followup 001"],
  "localBot":"Smoke member control"
}
JSON
  fi
  mise exec -- node project/dev-smoke/biz-publication.cjs prepare
  if [[ ! -x .data/dev-smoke/node_modules/.bin/playwright ]]; then
    mise exec -- npm install --prefix .data/dev-smoke --no-save --no-package-lock @playwright/test@1.65.1
  fi
  mise exec -- .data/dev-smoke/node_modules/.bin/playwright install chromium
)

connect_project() (
  local name=$1 port=$2 launch=${3:-browser} project="$root/$1"
  [[ -f "$root/.$name-managed" && -f "$project/.data/dev-smoke/prepared" ]] || {
    echo "Run make up before connecting $name." >&2
    return 1
  }
  cd "$project"
  use_project_key
  local status login
  status=$(mise exec -- node framework/scripts/extensions.cjs run biz -- node extensions/biz/biz.cjs status)
  login=$(printf '%s' "$status" | mise exec -- node -e '
    const status = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (status.connected === true) process.exit(0);
    const expected = process.argv[1];
    if (status.connected !== false || status.url !== "https://fyso.biz" || status.login !== expected) {
      throw Error("Unexpected Biz connection status for this smoke project");
    }
    process.stdout.write(expected);
  ' "http://biz.$name-$port.localhost:$port/login")
  if [[ -z "$login" ]]; then
    echo "$name: the Biz agent connection is already configured."
    return
  fi
  printf 'Authorize the agent for %s with the smoke administrator: %s\n' "$name" "$login"
  [[ "$launch" == browser ]] || return 0
  if [[ "$(uname -s)" == Darwin ]] && command -v open >/dev/null; then
    open "$login" || echo 'Open the URL above in a browser.'
  elif command -v xdg-open >/dev/null && [[ -n "${DISPLAY:-${WAYLAND_DISPLAY:-}}" ]]; then
    xdg-open "$login" || echo 'Open the URL above in a browser.'
  fi
)

walkthrough() {
  local publisher=http://panel.smoke-admin-48420.localhost:48420
  local member=http://panel.smoke-member-48440.localhost:48440
  local stamp team bot
  stamp=$(date -u +%Y%m%d-%H%M%S)
  team="Smoke Entrega $stamp"
  bot="Smoke Recepcion $stamp"

  checkpoint() {
    printf '\n'
    printf '%s\n' "$@"
    if [[ -t 0 ]]; then
      printf 'Enter para continuar (Ctrl-C para salir): '
      IFS= read -r _ || return 1
    fi
  }

  checkpoint '1. Preparar el publicador' \
    "$publisher/#/extensions/biz/overview" \
    'Entrá como administrador. En Fyso Biz → Setup, revisá y aplicá el setup si falta.'
  checkpoint '2. Preparar el miembro' \
    "$member/#/extensions/biz/overview" \
    'En otro perfil de navegador, entrá con la cuenta asignada a Soporte. Revisá y aplicá Setup si falta.'
  checkpoint '3. Crear el agente en el publicador' \
    "$publisher/#/bots" \
    "Creá el departamento $team y asignale el agente $bot. Aplicá el borrador y verificá que aparezca."
  checkpoint '4. Publicar el equipo en Biz' \
    "$publisher/#/extensions/biz/overview" \
    "En Equipos, publicá $team con destino Soporte. Chequeá que figure como publicado en versión 1."
  checkpoint '5. Sincronizar el entorno miembro' \
    'http://dagu.smoke-member-48440.localhost:48440/dags/ext-biz-sync' \
    'Ejecutá ext-biz-sync con una sesión autorizada, o esperá su próxima ejecución programada.'
  printf '\n'
  printf '%s\n' '6. Comprobar la entrega' "$member/#/bots" \
    "Con la sesión de Soporte, verificá que aparezca $bot en Agentes."
}

if [[ "$action" == prepare || "$action" == up || "$action" == walkthrough ]]; then
  prepare_project smoke-admin 48420
  if [[ "$reset_member" == 1 ]]; then archive_member; fi
  prepare_project smoke-member 48440
  prepare_workflow
fi

case "$action" in
  up|walkthrough)
    for name in smoke-admin smoke-member; do
      project="$root/$name"
      if [[ "$local_panel" == 1 || -f "$project/.data/dev-smoke/local-panel.json" ]]; then
        if existing_project "$name" status >/dev/null 2>&1; then
          existing_project "$name" down
        fi
        mode=published
        if [[ "$local_panel" == 1 ]]; then mode=local; fi
        (cd "$project"; use_project_key; mise exec -- node "$here/local-panel.cjs" "$mode" "$project" "$checkout" "$biz_checkout")
      fi
    done
    if [[ "$local_panel" == 1 ]]; then
      echo "Local panel preview is enabled. The smoke publication workflow is disabled in this mode."
    fi
    failed=0
    for name in smoke-admin smoke-member; do
      if ! existing_project "$name" up; then
        echo "$name: up reported an error. Check the output above before starting the smoke." >&2
        failed=1
      fi
    done
    printf 'Publisher: http://panel.smoke-admin-48420.localhost:48420\nMember: http://panel.smoke-member-48440.localhost:48440\nProjects: %s\n' "$root"
    if [[ "$failed" != 0 ]]; then exit "$failed"; fi
    if [[ "$action" == walkthrough ]]; then
      walkthrough
    else
      connect_project smoke-admin 48420 link
      connect_project smoke-member 48440 link
    fi
    ;;
  connect)
    connect_project smoke-admin 48420
    ;;
  connect-member)
    connect_project smoke-member 48440
    ;;
  doctor|down)
    failed=0
    for name in smoke-admin smoke-member; do
      existing_project "$name" "$action" || failed=1
    done
    exit "$failed"
    ;;
esac
