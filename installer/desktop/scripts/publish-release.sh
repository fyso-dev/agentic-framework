#!/usr/bin/env bash
# Replace the rolling `desktop-latest` release with the packages in <dist> (the release workflow,
# .github/workflows/desktop-release.yml) and their update feeds, and keep the same packages in a
# permanent release `desktop-v<version>`: package managers (winget, D106) need an address that
# never changes. Neither is marked latest: the repository's latest release is the framework's.
# With --dry-run it renders the notes, lists what it would upload and reads the current releases,
# and changes nothing. With --canary it replaces the rolling `desktop-canary` prerelease instead
# (D114: the canary app's packages and feeds, never marked latest) and keeps no permanent copy
# and no migration mirror.
# The stable release also carries the Windows script install (install.ps1, `irm <url> | iex`): the
# script, the unpacked Windows ZIPs it installs and a SHA256SUMS over the three that it checks.
#   publish-release.sh [--dry-run] [--canary] <dist> <commit>
# Needs gh with GH_TOKEN and GH_REPO set, and Node 24 (the feed merge).
set -euo pipefail
dry=0 canary=0
if [ "${1:-}" = --dry-run ]; then dry=1; shift; fi
if [ "${1:-}" = --canary ]; then canary=1; shift; fi
dist=${1:?usage: publish-release.sh [--dry-run] [--canary] <dist> <commit>}
commit=${2:?usage: publish-release.sh [--dry-run] [--canary] <dist> <commit>}
here=$(cd "$(dirname "$0")" && pwd)
# The names src/shared/channel.ts gives each channel.
if [ "$canary" = 1 ]; then
  tag=desktop-canary prefix=Fyso-Canary notes_file=release-notes-canary.md title_kind=" canary" legacy=
else
  tag=desktop-latest prefix=Fyso notes_file=release-notes.md title_kind=""
  # MIGRATION MIRROR (D110): apps installed before the rename read their updates from this tag. It
  # gets the same files, so each of those installs updates once to a build that reads $tag. Remove
  # it (and its lines below) once those installs have moved.
  legacy=desktop-preview
fi

shopt -s nullglob
# One package and one update feed per system and architecture: an incomplete build never
# replaces the release (the installed apps read the feeds, D105).
for pattern in '*.AppImage' '*.deb' '*-arm64.dmg' '*-x64.dmg' '*-mac-arm64.zip' '*-mac-x64.zip' "$prefix-Setup-*.exe" \
  latest.yml latest-linux.yml latest-mac-arm64.yml latest-mac-x64.yml; do
  matches=("$dist"/$pattern)
  [ "${#matches[@]}" -eq 1 ] || { echo "expected one $pattern in $dist, found ${#matches[@]}" >&2; exit 1; }
done
script=()
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
if [ "$canary" = 0 ]; then
  # What install.ps1 downloads (scripts/package.ts --dir on each Windows architecture).
  for zip in Fyso-windows-x64.zip Fyso-windows-arm64.zip; do
    [ -f "$dist/$zip" ] || { echo "expected $zip in $dist (the Windows script install)" >&2; exit 1; }
  done
  cp "$here/../install.ps1" "$stage/install.ps1"
  cp "$dist/Fyso-windows-x64.zip" "$dist/Fyso-windows-arm64.zip" "$stage/"
  if command -v sha256sum >/dev/null; then sum=(sha256sum); else sum=(shasum -a 256); fi
  (cd "$stage" && "${sum[@]}" install.ps1 Fyso-windows-x64.zip Fyso-windows-arm64.zip > SHA256SUMS && rm Fyso-windows-*.zip)
  script=("$stage/install.ps1" "$stage/SHA256SUMS")
fi
# macOS' two architectures were built apart: one latest-mac.yml lists both.
node "$here/merge-mac-feed.ts" "$dist/latest-mac.yml" "$dist/latest-mac-arm64.yml" "$dist/latest-mac-x64.yml"
files=("$dist"/*.AppImage "$dist"/*.deb "$dist"/*.dmg "$dist"/*.zip "$dist"/*.exe "$dist"/*.blockmap \
  "$dist"/latest.yml "$dist"/latest-linux.yml "$dist"/latest-mac.yml ${script[@]+"${script[@]}"})

date=$(date -u +%Y-%m-%d)
notes=$(mktemp)
trap 'rm -rf "$stage"; rm -f "$notes" "$notes.pinned" "$notes.legacy"' EXIT
sed -e "s/@COMMIT@/${commit:0:12}/g" -e "s/@DATE@/$date/g" "$here/../$notes_file" > "$notes"
if grep -q '@[A-Z]*@' "$notes"; then echo "$notes_file has an unfilled placeholder" >&2; exit 1; fi
title="Fyso desktop$title_kind ($date, ${commit:0:12})"
# The build's version, as the feeds give it (0.1.<run number>, scripts/package.ts).
version=$(sed -n 's/^version: *//p' "$dist/latest.yml")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "latest.yml has no version" >&2; exit 1; }
pinned=desktop-v$version
packages=("$dist"/*.AppImage "$dist"/*.deb "$dist"/*.dmg "$dist"/*.zip "$dist"/*.exe)

echo "release $tag${legacy:+ (and mirror $legacy)}: $title"
for f in "${files[@]}"; do echo "  $(basename "$f") $(wc -c < "$f") bytes"; done
if [ "$dry" = 1 ]; then
  echo "--- notes ---"; cat "$notes"
  [ "$canary" = 1 ] || { echo "--- SHA256SUMS ---"; cat "$stage/SHA256SUMS"; }
  echo "--- current release ---"
  for t in "$tag" ${legacy:+"$legacy"}; do
    gh release view "$t" --json tagName,isPrerelease,publishedAt,assets --jq '{tagName,isPrerelease,publishedAt,assets:[.assets[].name]}' || echo "($t: none yet)"
  done
  [ "$canary" = 1 ] || echo "release $pinned: ${#packages[@]} packages"
  echo "dry run: nothing changed"
  exit 0
fi
# Replaced, never appended to: the tag moves to this commit and the old assets go.
gh release delete "$tag" --cleanup-tag --yes 2>/dev/null || true
if [ "$canary" = 1 ]; then
  # Never the repository's latest release, and no permanent copy (winget installs stable only).
  gh release create "$tag" --prerelease --latest=false --target "$commit" --title "$title" --notes-file "$notes" "${files[@]}"
  exit 0
fi
gh release create "$tag" --latest=false --target "$commit" --title "$title" --notes-file "$notes" "${files[@]}"
# MIGRATION MIRROR (D110): the same files at the old address, so installs still reading it update.
{ echo "Moved: this release only keeps older installs updating. The newest build is [$tag](https://github.com/$GH_REPO/releases/tag/$tag)."; echo; cat "$notes"; } > "$notes.legacy"
gh release delete "$legacy" --cleanup-tag --yes 2>/dev/null || true
gh release create "$legacy" --prerelease --target "$commit" --title "$title" --notes-file "$notes.legacy" "${files[@]}"
# The permanent copy: created once per version and never replaced (a re-run of the same build
# leaves it as it is). Not marked latest: the repository's latest release is the framework's.
if gh release view "$pinned" >/dev/null 2>&1; then
  echo "release $pinned exists, left as it is"
else
  latest_url="https://github.com/$GH_REPO/releases/tag/$tag"
  sed -e "1s|^\*\*Fyso desktop app\*\*|**Fyso desktop app $version**|" \
    -e "1s|It is replaced by every change to the app on \`main\`.|This release stays as it is; the newest build is always [$tag]($latest_url).|" \
    -e "1s|checks this release|checks $tag|" -e "1s|opens this page|opens its page|" "$notes" > "$notes.pinned"
  grep -q "^\*\*Fyso desktop app $version\*\*.*stays as it is" "$notes.pinned" || { echo "release-notes.md's first line changed: update the pinned notes" >&2; exit 1; }
  gh release create "$pinned" --latest=false --target "$commit" \
    --title "Fyso desktop $version" --notes-file "$notes.pinned" "${packages[@]}"
fi
