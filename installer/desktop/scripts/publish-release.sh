#!/usr/bin/env bash
# Replace the rolling `desktop-latest` release with the packages in <dist> (the release workflow,
# .github/workflows/desktop-release.yml) and their update feeds, and keep the same packages in a
# permanent release `desktop-v<version>`: package managers (winget, D106) need an address that
# never changes. Neither is marked latest: the repository's latest release is the framework's.
# With --dry-run it renders the notes, lists what it would upload and reads the current releases,
# and changes nothing. With --canary it replaces the rolling `desktop-canary` prerelease instead
# (D114: the canary app's packages and feeds, never marked latest) and keeps no permanent copy
# and no migration mirror.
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
  # MIGRATION MIRROR (D115): apps installed before the rename read their updates from this tag. It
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
# macOS' two architectures were built apart: one latest-mac.yml lists both.
node "$here/merge-mac-feed.ts" "$dist/latest-mac.yml" "$dist/latest-mac-arm64.yml" "$dist/latest-mac-x64.yml"
files=("$dist"/*.AppImage "$dist"/*.deb "$dist"/*.dmg "$dist"/*.zip "$dist"/*.exe "$dist"/*.blockmap \
  "$dist"/latest.yml "$dist"/latest-linux.yml "$dist"/latest-mac.yml)

date=$(date -u +%Y-%m-%d)
notes=$(mktemp)
trap 'rm -f "$notes" "$notes.pinned" "$notes.legacy"' EXIT
sed -e "s/@COMMIT@/${commit:0:12}/g" -e "s/@DATE@/$date/g" "$here/../$notes_file" > "$notes"
if grep -q '@[A-Z]*@' "$notes"; then echo "$notes_file has an unfilled placeholder" >&2; exit 1; fi
title="Fyso desktop$title_kind ($date, ${commit:0:12})"
# Stable only: install-stable.ps1, uploaded as install.ps1 (copied into <dist> only when publishing).
stable_installer=()
[ "$canary" = 1 ] || stable_installer=("$here/../install-stable.ps1")
# The build's version, as the feeds give it (0.1.<run number>, scripts/package.ts).
version=$(sed -n 's/^version: *//p' "$dist/latest.yml")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "latest.yml has no version" >&2; exit 1; }
pinned=desktop-v$version
packages=("$dist"/*.AppImage "$dist"/*.deb "$dist"/*.dmg "$dist"/*.zip "$dist"/*.exe)

echo "release $tag${legacy:+ (and mirror $legacy)}: $title"
for f in "${files[@]}"; do echo "  $(basename "$f") $(wc -c < "$f") bytes"; done
for f in ${stable_installer[@]+"${stable_installer[@]}"}; do echo "  install.ps1 $(wc -c < "$f") bytes"; done
if [ "$dry" = 1 ]; then
  echo "--- notes ---"; cat "$notes"; echo "--- current release ---"
  for t in "$tag" ${legacy:+"$legacy"}; do
    gh release view "$t" --json tagName,isPrerelease,publishedAt,assets --jq '{tagName,isPrerelease,publishedAt,assets:[.assets[].name]}' || echo "($t: none yet)"
  done
  [ "$canary" = 1 ] || echo "release $pinned: ${#packages[@]} packages"
  echo "dry run: nothing changed"
  exit 0
fi
# Replaced, never appended to: the tag moves to this commit and the old assets go. The published
# release stays until its successor is complete (#273): every file goes into a draft named
# <tag>-next first (drafts are invisible to the apps and create no git tag), and only then the old
# release is deleted and the draft takes its name. A failed run is fixed by running again.

# stage <tag> <gh release create arguments>: upload a complete draft of <tag>.
stage() {
  local next=$1-next
  shift
  # Drafts an earlier failed run left behind (there can be several with one name).
  for _ in 1 2 3 4 5; do gh release delete "$next" --yes >/dev/null 2>&1 || break; done
  gh release create "$next" --draft --target "$commit" "$@"
}

# publish <tag> <gh release edit arguments>: the staged draft becomes the release <tag>.
publish() {
  local t=$1 attempt
  shift
  for attempt in 1 2 3; do
    gh release edit "$t-next" --tag "$t" --target "$commit" --draft=false "$@" && return 0
    [ "$attempt" = 3 ] || sleep $((attempt * 5))
  done
  echo "could not publish $t; its files are in the draft $t-next: run the publication again" >&2
  return 1
}

# complete <tag> <file>...: the draft of <tag> is found, as publish will look it up, and has every
# file fully uploaded. Checked before anything is deleted (#275).
complete() {
  local next=$1-next out f
  shift
  if ! out=$(gh release view "$next" --json isDraft,assets --jq '.isDraft, (.assets[] | select(.state == "uploaded") | .name)'); then
    echo "cannot read the draft $next: nothing was deleted" >&2
    return 1
  fi
  case $out in true | true$'\n'*) ;; *) echo "$next is not a draft: nothing was deleted" >&2; return 1 ;; esac
  for f in "$@"; do
    case $out$'\n' in
      *$'\n'"$(basename "$f")"$'\n'*) ;;
      *) echo "the draft $next lacks $(basename "$f"): nothing was deleted" >&2; return 1 ;;
    esac
  done
}

# replace <tag> <gh release edit arguments>: swap the published release for the staged draft.
# The draft must hold every file in the array `expected`.
replace() {
  local t=$1 out
  complete "$t" "${expected[@]}" || return 1
  gh release delete "$t" --cleanup-tag --yes 2>/dev/null || true
  # Go on only when GitHub says there is no published release: a tag deleted under one would
  # unpublish it, and the draft could not take its name.
  if out=$(gh api "repos/$GH_REPO/releases/tags/$t" 2>&1); then
    echo "could not delete the release $t: it is left as it is" >&2
    return 1
  fi
  case $out in *"HTTP 404"*) ;; *) echo "cannot tell whether $t was deleted: $out" >&2; return 1 ;; esac
  # A tag that outlived its release would keep its old commit.
  if ! out=$(gh api -X DELETE "repos/$GH_REPO/git/refs/tags/$t" 2>&1); then
    case $out in *"Reference does not exist"*) ;; *) echo "could not delete the tag $t: $out" >&2; return 1 ;; esac
  fi
  publish "$@"
}

if [ "$canary" = 1 ]; then
  # Never the repository's latest release, and no permanent copy (winget installs stable only).
  stage "$tag" --prerelease --latest=false --title "$title" --notes-file "$notes" "${files[@]}"
  expected=("${files[@]}")
  replace "$tag" --prerelease --latest=false
  exit 0
fi

cp "${stable_installer[0]}" "$dist/install.ps1"
stage "$tag" --latest=false --title "$title" --notes-file "$notes" "${files[@]}" "$dist/install.ps1"
# MIGRATION MIRROR (D115): the same files at the old address, so installs still reading it update.
{ echo "Moved: this release only keeps older installs updating. The newest build is [$tag](https://github.com/$GH_REPO/releases/tag/$tag)."; echo; cat "$notes"; } > "$notes.legacy"
stage "$legacy" --prerelease --title "$title" --notes-file "$notes.legacy" "${files[@]}"
expected=("${files[@]}" "$dist/install.ps1")
replace "$tag" --latest=false
expected=("${files[@]}")
replace "$legacy" --prerelease
# The permanent copy: created once per version and never replaced (a re-run of the same build
# leaves it as it is). Not marked latest: the repository's latest release is the framework's.
# A draft of it (a failed upload) does not count.
if [ "$(gh release view "$pinned" --json isDraft --jq .isDraft 2>/dev/null)" = false ]; then
  echo "release $pinned exists, left as it is"
else
  latest_url="https://github.com/$GH_REPO/releases/tag/$tag"
  sed -e "1s|^\*\*Fyso desktop app\*\*|**Fyso desktop app $version**|" \
    -e "1s|It is replaced by every change to the app on \`main\`.|This release stays as it is; the newest build is always [$tag]($latest_url).|" \
    -e "1s|checks this release|checks $tag|" -e "1s|opens this page|opens its page|" "$notes" > "$notes.pinned"
  grep -q "^\*\*Fyso desktop app $version\*\*.*stays as it is" "$notes.pinned" || { echo "release-notes.md's first line changed: update the pinned notes" >&2; exit 1; }
  stage "$pinned" --latest=false --title "Fyso desktop $version" --notes-file "$notes.pinned" "${packages[@]}"
  publish "$pinned" --latest=false
fi
