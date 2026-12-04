#!/usr/bin/env bash
# Install the unpacked macOS ZIP from a release or a local ZIP with adjacent SHA256SUMS.
set -euo pipefail

tag=preview-windows
directory="$HOME/Applications"
zip=
uninstall=false
while (($#)); do
  case "$1" in
    --tag) tag="$2"; shift ;;
    --zip) zip="$2"; shift ;;
    --directory) directory="$2"; shift ;;
    --uninstall) uninstall=true ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
[[ "$(uname -s)" == Darwin ]] || { echo 'This installer requires macOS.' >&2; exit 1; }
[[ "$tag" =~ ^preview-[a-z0-9][a-z0-9-]{0,62}$ ]] || { echo 'Invalid preview tag.' >&2; exit 1; }
mkdir -p "$directory"
directory="$(cd "$directory" && pwd -P)"
target="$directory/Fyso.app"
backup="$directory/.fyso-preview-backup"
lock="$directory/.fyso-preview-lock"
mkdir "$lock" || { echo "Another install is active. If interrupted, remove $lock and retry." >&2; exit 1; }
stage=
cleanup() {
  if [[ -n "$stage" ]]; then rm -rf "$stage"; fi
  rmdir "$lock"
}
trap cleanup EXIT
if [[ -d "$backup" && ! -e "$target" ]]; then mv "$backup" "$target"; fi
if [[ -e "$target" ]] && ! xattr -p dev.fyso.script-install "$target" >/dev/null 2>&1; then
  echo "The existing installation at $target was installed separately." >&2
  exit 1
fi
processes="$(ps -axo command=)"
if printf '%s\n' "$processes" | awk -v path="$target/Contents/MacOS/" 'index($0, path) == 1 { found = 1 } END { exit !found }'; then
  echo 'Quit Fyso, then rerun the installer.' >&2
  exit 1
fi
if [[ -d "$backup" ]]; then rm -rf "$backup"; fi
if "$uninstall"; then
  rm -rf "$target"
  echo 'Fyso Preview removed. Environment data was kept.'
  exit
fi

case "$(uname -m)" in
  arm64) asset=Fyso-darwin-arm64.zip ;;
  x86_64) asset=Fyso-darwin-x64.zip ;;
  *) echo 'Unsupported Mac architecture.' >&2; exit 1 ;;
esac
stage="$(mktemp -d "$directory/.fyso-preview.XXXXXXXX")"
if [[ -n "$zip" ]]; then
  cp "$(dirname "$zip")/SHA256SUMS" "$stage/"
  cp "$zip" "$stage/$asset"
else
  base="https://github.com/fyso-dev/agentic-framework/releases/download/$tag"
  curl --fail --location --proto '=https' --output "$stage/SHA256SUMS" "$base/SHA256SUMS"
  curl --fail --location --proto '=https' --output "$stage/$asset" "$base/$asset"
fi
(
  cd "$stage"
  awk -v asset="$asset" '$2 == asset { print; count++ } END { if (count != 1) exit 1 }' SHA256SUMS > selected.sha256
  shasum -a 256 -c selected.sha256
)
ditto -x -k "$stage/$asset" "$stage/app"
[[ -x "$stage/app/fyso.app/Contents/MacOS/fyso" ]]
# Keep the ad hoc code seal intact. Record ownership as an extended attribute instead.
# A separate directory-level marker would outlive the app if it were removed in Finder.
xattr -w dev.fyso.script-install "$tag" "$stage/app/fyso.app"
if [[ -e "$target" ]]; then mv "$target" "$backup"; fi
if ! mv "$stage/app/fyso.app" "$target"; then
  if [[ -d "$backup" ]]; then mv "$backup" "$target"; fi
  exit 1
fi
rm -rf "$backup"
echo "Fyso Preview installed at $target."
