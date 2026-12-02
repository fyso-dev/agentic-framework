#!/usr/bin/env bash
# Install the pinned Tinyauth binary from the bundle or Fyso release.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
require_env FYSO_DATA FYSO_TINYAUTH_VERSION FYSO_TINYAUTH_SHA256
destination="$FYSO_DATA/web-auth/bin"
if [ -x "$destination/tinyauth" ] && [ "$(cat "$destination/version" 2>/dev/null)" = "$FYSO_TINYAUTH_VERSION" ]; then exit 0; fi

case "$(uname -m)" in
  x86_64|amd64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) fail "no Tinyauth binary for this processor: $(uname -m)" ;;
esac
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "no Tinyauth binary for $(uname -s)" ;;
esac

umask 077
mkdir -p "$destination"
stage=$(mktemp -d "$destination/stage.XXXXXX")
trap 'rm -rf "$stage"' EXIT
bin=${FYSO_TINYAUTH_BUNDLED_BIN:-}
meta=${FYSO_TINYAUTH_BUNDLED_META:-}
if [ "$os" = darwin ] && [ -f "$bin" ] && [ -n "$meta" ] \
  && [ "$(cat "$meta/version" 2>/dev/null)" = "$FYSO_TINYAUTH_VERSION" ] \
  && [ "$(cat "$meta/source.sha256" 2>/dev/null)" = "$FYSO_TINYAUTH_SHA256" ]; then
  cp "$bin" "$stage/tinyauth"
  expected=$(cat "$meta/tinyauth.sha256")
  actual=$(shasum -a 256 "$stage/tinyauth" | cut -d' ' -f1)
  [ "$actual" = "$expected" ] || fail "bundled Tinyauth checksum mismatch"
else
  asset="tinyauth-v$FYSO_TINYAUTH_VERSION-$os-$arch"
  node framework/scripts/download-tinyauth.cjs "$FYSO_TINYAUTH_VERSION" "$stage" "$asset"
  mv "$stage/$asset" "$stage/tinyauth"
fi
chmod 700 "$stage/tinyauth"
printf '%s\n' "$FYSO_TINYAUTH_VERSION" > "$stage/version"
mv -f "$stage/tinyauth" "$destination/tinyauth"
mv -f "$stage/version" "$destination/version"
