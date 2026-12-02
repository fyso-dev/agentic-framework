#!/usr/bin/env bash
# Bundle the pinned Fyso release binaries (arm64 and x86_64 joined with lipo)
# with their license and source notice. Pins come from template/mise.toml.jinja.
# Usage: build-tinyauth.sh <Fyso.app>        bundle it and record its checksum
#        build-tinyauth.sh --record <Fyso.app>  record the checksum again (after codesign
#        changes the binary); the installer copies the binary only when it matches.
set -euo pipefail
# The checksum lives in Resources, which the app's signature seals: sign.sh records it after
# signing the binary and before signing the app; an unsigned build keeps the one below.
record() { shasum -a 256 "$1/Contents/Helpers/tinyauth" | cut -d' ' -f1 > "$1/Contents/Resources/third-party/tinyauth/tinyauth.sha256"; }
if [ "${1:-}" = --record ]; then record "${2:?usage: build-tinyauth.sh --record <Fyso.app>}"; exit 0; fi
cd "$(dirname "$0")"
APP=$1
pin() { sed -n "s/^$1 = \"\\([^\"]*\\)\".*/\\1/p" ../../template/mise.toml.jinja; }
VERSION=$(pin FYSO_TINYAUTH_VERSION) SOURCE_SHA256=$(pin FYSO_TINYAUTH_SHA256)
NODE=$(pin '"core:node"')
[ -n "$VERSION" ] && [ -n "$SOURCE_SHA256" ] && [ -n "$NODE" ] || { echo "Tinyauth pins not found in template/mise.toml.jinja" >&2; exit 1; }
RELEASE_URL="https://github.com/fyso-dev/agentic-framework/releases/tag/tinyauth-v$VERSION"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
amd64="tinyauth-v$VERSION-darwin-amd64"
arm64="tinyauth-v$VERSION-darwin-arm64"
mise exec "core:node@$NODE" -- node ../../template/framework/scripts/download-tinyauth.cjs \
  "$VERSION" "$work" "$amd64" "$arm64" LICENSE
if [ "$(lipo -archs "$work/$amd64")" != x86_64 ] || [ "$(lipo -archs "$work/$arm64")" != arm64 ]; then
  echo "Tinyauth release binaries do not match their macOS architectures" >&2
  exit 1
fi
lipo -create "$work/$amd64" "$work/$arm64" -output "$work/tinyauth"
chmod 755 "$work/tinyauth"
# The binary is a Mach-O: it goes with the other helpers, where signing finds it.
mkdir -p "$APP/Contents/Helpers" "$APP/Contents/Resources/third-party/tinyauth"
cp "$work/tinyauth" "$APP/Contents/Helpers/tinyauth"
meta="$APP/Contents/Resources/third-party/tinyauth"
cp "$work/LICENSE" "$meta/LICENSE"
printf '%s\n' "$VERSION" > "$meta/version"
printf '%s\n' "$SOURCE_SHA256" > "$meta/source.sha256"
cat > "$meta/SOURCE.md" <<NOTE
# Tinyauth $VERSION

Contents/Helpers/tinyauth is Tinyauth $VERSION (https://github.com/tinyauthapp/tinyauth),
assembled from the x86_64 and arm64 release binaries with lipo. The release
contains the exact upstream source archive, its checksum, and the build recipe:

    $RELEASE_URL
    upstream source sha256 $SOURCE_SHA256

Its license is in LICENSE next to this file.
NOTE
record "$APP"
