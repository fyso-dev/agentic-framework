#!/usr/bin/env bash
set -euo pipefail

action=$1
slug=$2
port=$3
engine=$4
project="$HOME/Fyso/$slug"
export PATH="$HOME/.local/bin:$PATH"

if (( EUID == 0 )); then
    echo 'Use the default non-root Ubuntu user.' >&2
    exit 1
fi

case "$action" in
    bootstrap)
        sudo apt-get update
        sudo apt-get install -y ca-certificates curl git python3 lsof rsync bubblewrap socat
        if ! command -v mise >/dev/null; then
            curl -fsSL https://mise.run | MISE_VERSION=v2026.11.2 sh
        fi
        mise --version
        ;;
    create)
        if [[ -e "$project" || -L "$project" ]]; then
            echo "Project already exists: $project" >&2
            exit 1
        fi
        for key in user.name user.email; do
            if [[ -z "$(git config --global --get "$key")" ]]; then
                echo "Set $key in the Ubuntu user's global Git config before creating a project." >&2
                exit 1
            fi
        done
        mkdir -p "$HOME/Fyso"
        cd "$HOME/Fyso"
        mise exec aqua:astral-sh/uv@0.5.1 -- uvx --from copier==9.19.1 copier copy \
            --trust --defaults --vcs-ref=main --data "project_name=$slug" \
            --data "project_slug=$slug" --data "port_base=$port" --data "engine=$engine" \
            gh:fyso-dev/agentic-framework "$project"
        cd "$project"
        git init -b main
        git add .
        git commit -m 'chore: initialize Fyso project'
        mise trust
        mise install
        ;;
    setup|auth|up|doctor|status|down)
        cd "$project"
        mise run "$action"
        ;;
    *)
        echo "Unknown action: $action" >&2
        exit 1
        ;;
esac
