#!/usr/bin/env bash
# Local darwin-arm64 prototype. Build and generate from the same committed revision.
set -euo pipefail

fail() { echo "$*" >&2; exit 1; }
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
[ "$(uname -sm)" = 'Darwin arm64' ] || fail "This prototype targets Darwin arm64."
mode=${1:-}
revision=${2:-}
output=${3:-}
[ -n "$revision" ] && [ -d "$output" ] || fail "Usage: $0 build REVISION OUTPUT_DIR | create REVISION OUTPUT_DIR SHA256 PROJECT_DIR SLUG PORT"
revision=$(git -C "$repo" rev-parse --verify "$revision^{commit}")
output=$(cd "$output" && pwd -P)
asset="fyso-framework-$revision-darwin-arm64.tar.gz"
export COPYFILE_DISABLE=1

copy_project() {
  uvx --python 3.12.7 --from copier==9.19.1 copier copy --quiet --defaults \
    --vcs-ref "$revision" -d engine=codex "$@" "$repo" "$destination"
}

case $mode in
  build)
    [ "$#" -eq 3 ] || fail "Expected build REVISION OUTPUT_DIR."
    [ ! -e "$output/$asset" ] || fail "Artifact already exists: $asset"
    stage=$(mktemp -d "$output/.framework-build.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    destination="$stage/project"
    copy_project
    panel="$destination/framework/panel"
    find "$panel/src" -mindepth 1 -maxdepth 1 ! -name assets -exec rm -rf {} +
    find "$panel/src/assets" -mindepth 1 -maxdepth 1 ! -name fonts -exec rm -rf {} +
    rm "$panel"/{.npmrc,index.html,package.json,package-lock.json,tsconfig.json,vite.config.ts}
    tar -czf "$stage/$asset" -C "$destination" framework
    # Publish the completed file locally without overwriting an existing revision.
    ln "$stage/$asset" "$output/$asset"
    shasum -a 256 "$output/$asset"
    ;;
  create)
    [ "$#" -eq 7 ] || fail "Expected create REVISION OUTPUT_DIR SHA256 PROJECT_DIR SLUG PORT."
    expected=$4
    project=$5
    [[ $expected =~ ^[0-9a-f]{64}$ ]] || fail "Expected a pinned SHA-256."
    [ ! -e "$project" ] && [ ! -L "$project" ] || fail "Project destination already exists."
    parent=$(cd "$(dirname "$project")" && pwd -P)
    stage=$(mktemp -d "$parent/.framework-install.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    cp "$output/$asset" "$stage/$asset"
    (cd "$stage" && printf '%s  %s\n' "$expected" "$asset" | shasum -a 256 -c)
    # Preserve the original Copier exclusions and stop Copier from rendering framework files.
    destination="$stage/project"
    copy_project --exclude framework -d project_slug="$6" -d port_base="$7"
    [ ! -e "$destination/framework" ] || fail "Copier unexpectedly rendered framework/."
    tar -xzf "$stage/$asset" -C "$stage"
    test -f "$stage/framework/scripts/doctor.sh"
    test -f "$stage/framework/panel/dist/index.html"
    printf '\n# Materialized runtime from %s\n/framework/\n' "$asset" >> "$destination/.gitignore"
    mv "$stage/framework" "$destination/framework"
    mv "$destination" "$project"
    ;;
  *) fail "Expected build or create." ;;
esac
