#!/usr/bin/env bash
# Install or update the Fyso mod and personal layout (docs/herdr-shell.md).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
app_home=${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}
target="$app_home/mods/fyso"
chat_checkout=
case "${1:-}" in
  --with-herdr-chat)
    if [ "$#" -ne 2 ] || [ ! -f "${2:-}/install/app.sh" ]; then
      echo "Usage: $0 [--with-herdr-chat CHECKOUT]" >&2
      exit 2
    fi
    chat_checkout=$(cd "$2" && pwd) ;;
  "")
    if [ "$#" -ne 0 ]; then exit 2; fi ;;
  -h|--help)
    echo "Usage: $0 [--with-herdr-chat CHECKOUT]"
    exit 0 ;;
  *)
    echo "Usage: $0 [--with-herdr-chat CHECKOUT]" >&2
    exit 2 ;;
esac

if [ ! -d "$app_home" ]; then
  echo "Herdr app home not found: $app_home" >&2
  exit 1
fi
if [ -n "$chat_checkout" ]; then
  # Keep the Fyso layout and skip global subagent integration.
  HERDR_APP_HOME="$app_home" bash "$chat_checkout/install/app.sh" --no-layout --no-subagents --no-pi-extension
fi
mkdir -p "$app_home/mods" "$app_home/layouts"
staging=$(mktemp -d "$app_home/.fyso-install.XXXXXX")
trap 'rm -rf "$staging"' EXIT
mkdir -p "$staging/fyso/locales/pages" "$staging/fyso/icons" "$staging/fyso/shared" "$staging/fyso/pages" "$staging/fyso-toast"
mkdir -p "$staging/fyso-github-project"
cp "$here/mods/fyso-github-project/"{main.js,mod.json} "$staging/fyso-github-project/"
# Shared page sources are canonical in fyso; each installed mod has its own sandboxed import tree.
mkdir -p "$staging/fyso-github-project/shared/pages"
cp "$here/mods/fyso/"{project.js,lib.js,redactor.js,conversation-groups.js,task-history.js,ui.js} "$staging/fyso-github-project/shared/"
cp "$here/mods/fyso/pages/"{github-project.js,github-project-data.js,github-project-state.js} "$staging/fyso-github-project/shared/pages/"
files=(main.js lib.js redactor.js conversation-groups.js task-history.js project.js dag.js github-project.mjs services.mjs gateway.mjs tunnel.mjs native-auth.mjs ext-host.mjs ext-views.mjs session.mjs ui.js mascot.js mod.json)
# The desktop app's own sign-in files (installer/desktop), copied rather than linked.
shared=(panel-sign-in.ts panel-biz-session.ts loopback.ts)
for file in "${files[@]}"; do
  cp "$here/mods/fyso/$file" "$staging/fyso/$file"
done
for lang in es en; do
  cp "$here/mods/fyso/locales/$lang.json" "$staging/fyso/locales/$lang.json"
done
cp "$here"/mods/fyso/icons/*.svg "$staging/fyso/icons/"
# The native screens: one module each (pages/), with their own strings (locales/pages/).
cp "$here"/mods/fyso/pages/*.js "$staging/fyso/pages/"
cp "$here"/mods/fyso/locales/pages/*.json "$staging/fyso/locales/pages/" 2>/dev/null || true
for file in "${shared[@]}"; do
  cp -L "$here/mods/fyso/shared/$file" "$staging/fyso/shared/$file"
done
cp "$here/mods/fyso-toast/main.js" "$here/mods/fyso-toast/mod.json" "$staging/fyso-toast/"

# Herdr reads palette titles from the static manifest. Select the same locale
# as the window process and retain both locale files for the mod's own views.
NODE_NO_WARNINGS=1 node --input-type=module - "$staging/fyso" "$here/mods/fyso/remote-redactor.js" <<'JS'
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [folder, remoteRedactor] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(`${folder}/mod.json`, "utf8"));
const locale = /^en(?:\b|[_-])/i.test(process.env.LANG ?? "") ? "en" : "es";
const strings = JSON.parse(fs.readFileSync(`${folder}/locales/${locale}.json`, "utf8"));
manifest.palette = ["open", "start", "stop", "panel", "newAgent", "doctor", "chat", "runflow", "addRemote", "removeRemote"].map((action) => ({
  title: strings[`palette.${action}`], command: `fyso.${action}`, words: "fyso",
}));
fs.writeFileSync(`${folder}/mod.json`, JSON.stringify(manifest, null, 2) + "\n");
// Only the installer serializes the shared functions. The installed mod gets the literal.
const { REDACTOR } = await import(pathToFileURL(remoteRedactor).href);
fs.writeFileSync(`${folder}/remote-redactor.js`, `export const REDACTOR = ${JSON.stringify(REDACTOR)};\n`);
JS
files+=(remote-redactor.js)
cp "$staging/fyso/remote-redactor.js" "$staging/fyso-github-project/shared/"

mkdir -p "$target" "$app_home/themes" "$app_home/mods/fyso-toast"
mkdir -p "$app_home/mods/fyso-github-project"
mkdir -p "$app_home/mods/fyso-github-project/shared/pages"
cp -R "$staging/fyso-github-project/shared/." "$app_home/mods/fyso-github-project/shared/"
mv "$staging/fyso-github-project/"{main.js,mod.json} "$app_home/mods/fyso-github-project/"
for file in "${files[@]}"; do
  mv "$staging/fyso/$file" "$target/$file"
done
mkdir -p "$target/locales" "$target/LICENSES" "$target/icons" "$target/mascots" "$target/shared"
rm -rf "$target/pages" "$target/locales/pages"
mv "$staging/fyso/pages" "$target/pages"
mv "$staging/fyso/locales/pages" "$target/locales/pages"
for file in "${shared[@]}"; do
  mv "$staging/fyso/shared/$file" "$target/shared/$file"
done
cp "$here/NOTICE" "$target/NOTICE"
for license in cockpit workspaces lucide openmausbot; do
  cp "$here/LICENSES/$license.txt" "$target/LICENSES/$license.txt"
done
for lang in es en; do
  mv "$staging/fyso/locales/$lang.json" "$target/locales/$lang.json"
done
for icon in "$staging"/fyso/icons/*.svg; do
  mv "$icon" "$target/icons/$(basename "$icon")"
done
for file in main.js mod.json; do
  mv "$staging/fyso-toast/$file" "$app_home/mods/fyso-toast/$file"
done
for theme in fyso-dark fyso-light; do
  cp "$here/themes/$theme.json" "$staging/$theme.json"
  mv "$staging/$theme.json" "$app_home/themes/$theme.json"
done
cp "$here/layouts/fyso.json" "$staging/fyso.json"
mv "$staging/fyso.json" "$app_home/layouts/fyso.json"

# Fyso keys live in the layout's own section of keys.json, so they never touch the
# bindings of other layouts. Only missing keys are added; an existing key is left alone.
if [ -f "$app_home/keys.json" ]; then
  NODE_NO_WARNINGS=1 node --input-type=module - "$app_home/keys.json" "$target/lib.js" <<'JS'
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const [file, lib] = process.argv.slice(2);
const { LAYOUT_KEYS } = await import(pathToFileURL(lib).href);
const keys = JSON.parse(fs.readFileSync(file, "utf8"));
const section = (keys["layout:fyso"] ??= {});
let added = 0;
for (const [key, action] of Object.entries(LAYOUT_KEYS)) {
  if (!(key in section)) { section[key] = action; added += 1; }
}
if (added) {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(keys, null, 2) + "\n");
  fs.renameSync(`${file}.tmp`, file);
  console.log(`Added ${added} Fyso key bindings to the layout:fyso section of keys.json.`);
}
JS
fi
# herdr-chat draws its own header and reads its language from its settings: follow the
# window's locale, keeping every other key.
NODE_NO_WARNINGS=1 node --input-type=commonjs - "$app_home/data/herdr-chat/settings.json" <<'JS'
const fs = require("node:fs");
const path = require("node:path");
const file = process.argv[2];
let settings = {};
try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
if (!settings || typeof settings !== "object" || Array.isArray(settings)) settings = {};
const language = /^en(?:\b|[_-])/i.test(process.env.LANG ?? "") ? "en" : "es";
if (settings.language !== language) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ...settings, language }, null, 2) + "\n");
  fs.renameSync(`${file}.tmp`, file);
}
JS
echo "Fyso mod, theme and layout installed. Switch to the Fyso layout in Herdr."
