#!/usr/bin/env bash
# Replace the rolling `desktop-preview` prerelease with the packages in <dist> (the release
# workflow, .github/workflows/desktop-release.yml) and their update feeds, and keep the same
# packages in a permanent prerelease `desktop-v<version>`: package managers (winget, D106) need an
# address that never changes. With --dry-run it renders the notes, lists what it would upload and
# reads the current release, and changes nothing.
#   publish-preview.sh [--dry-run] <dist> <commit>
# Needs gh with GH_TOKEN and GH_REPO set, and Node 24 (the feed merge).
set -euo pipefail
dry=0
if [ "${1:-}" = --dry-run ]; then dry=1; shift; fi
dist=${1:?usage: publish-preview.sh [--dry-run] <dist> <commit>}
commit=${2:?usage: publish-preview.sh [--dry-run] <dist> <commit>}
tag=desktop-preview
here=$(cd "$(dirname "$0")" && pwd)

shopt -s nullglob
# One package and one update feed per system and architecture: an incomplete build never
# replaces the release (the installed apps read the feeds, D105).
for pattern in '*.AppImage' '*.deb' '*-arm64.dmg' '*-x64.dmg' '*-mac-arm64.zip' '*-mac-x64.zip' 'Fyso-Setup-*.exe' \
  latest.yml latest-linux.yml latest-mac-arm64.yml latest-mac-x64.yml; do
  matches=("$dist"/$pattern)
  [ "${#matches[@]}" -eq 1 ] || { echo "expected one $pattern in $dist, found ${#matches[@]}" >&2; exit 1; }
done
# macOS' two architectures were built apart: one latest-mac.yml lists both.
node "$here/merge-mac-feed.ts" "$dist/latest-mac.yml" "$dist/latest-mac-arm64.yml" "$dist/latest-mac-x64.yml"
files=("$dist"/*.AppImage "$dist"/*.deb "$dist"/*.dmg "$dist"/*.zip "$dist"/*.exe "$dist"/*.blockmap \
  "$dist"/latest.yml "$dist"/latest-linux.yml "$dist"/latest-mac.yml)

date=$(date -u +%Y-%m-%d)
notes=$(mktemp)
trap 'rm -f "$notes" "$notes.pinned"' EXIT
sed -e "s/@COMMIT@/${commit:0:12}/g" -e "s/@DATE@/$date/g" "$here/../release-notes.md" > "$notes"
if grep -q '@[A-Z]*@' "$notes"; then echo "release-notes.md has an unfilled placeholder" >&2; exit 1; fi
title="Fyso desktop preview ($date, ${commit:0:12})"
# The build's version, as the feeds give it (0.1.<run number>, scripts/package.ts).
version=$(sed -n 's/^version: *//p' "$dist/latest.yml")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "latest.yml has no version" >&2; exit 1; }
pinned=desktop-v$version
packages=("$dist"/*.AppImage "$dist"/*.deb "$dist"/*.dmg "$dist"/*.zip "$dist"/*.exe)

echo "release $tag: $title"
for f in "${files[@]}"; do echo "  $(basename "$f") $(wc -c < "$f") bytes"; done
if [ "$dry" = 1 ]; then
  echo "--- notes ---"; cat "$notes"; echo "--- current release ---"
  gh release view "$tag" --json tagName,isPrerelease,publishedAt,assets --jq '{tagName,isPrerelease,publishedAt,assets:[.assets[].name]}' || echo "(none yet)"
  echo "release $pinned: ${#packages[@]} packages"
  echo "dry run: nothing changed"
  exit 0
fi
# Replaced, never appended to: the tag moves to this commit and the old assets go.
gh release delete "$tag" --cleanup-tag --yes 2>/dev/null || true
gh release create "$tag" --prerelease --target "$commit" --title "$title" --notes-file "$notes" "${files[@]}"
# The permanent copy: created once per version and never replaced (a re-run of the same build
# leaves it as it is). Not marked latest: the repository's latest release is the framework's.
if gh release view "$pinned" >/dev/null 2>&1; then
  echo "release $pinned exists, left as it is"
else
  preview="https://github.com/$GH_REPO/releases/tag/$tag"
  sed -e "1s|^\*\*Preview build\*\*|**Version $version**|" \
    -e "1s|It is replaced by every change to the app on \`main\`.|This release stays as it is; the newest build is always [desktop-preview]($preview).|" \
    -e "1s|checks this release|checks desktop-preview|" -e "1s|opens this page|opens its page|" "$notes" > "$notes.pinned"
  grep -q "^\*\*Version $version\*\*.*stays as it is" "$notes.pinned" || { echo "release-notes.md's first line changed: update the pinned notes" >&2; exit 1; }
  gh release create "$pinned" --prerelease --latest=false --target "$commit" \
    --title "Fyso desktop $version" --notes-file "$notes.pinned" "${packages[@]}"
fi
