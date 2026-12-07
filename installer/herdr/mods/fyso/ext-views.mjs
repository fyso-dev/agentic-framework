// Slot C installer (docs/extensions-contract.md, "Herdr view"): copies each installed extension's
// `extensions/<ext>/herdr/<page>/` mod folder into the Herdr app home as `mods/fyso-x-<ext>-<page>/`
// and removes the copies of extensions that are gone from this project.
//
//   node ext-views.mjs sync            (cwd: the project folder; FYSO_HERDR_HOME, FYSO_HERDR_ENV)
//
// Prints `{views: [{ext, page, mod, changed}], removed: [mod]}`. A page declares its view with
// `herdr: herdr/<page>` in `extensions/<ext>/pages/<page>.yaml`; anything else is ignored. The copy
// is replaced only when the folder's content hash differs (the marker `.fyso-extension.json` keeps
// it), through a staging folder and a rename, so Herdr's hot reload never sees a half-written mod.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ID = /^[a-z][a-z0-9-]{1,30}$/;
const MARKER = ".fyso-extension.json";
const PREFIX = "fyso-x-";

/** Every file below `dir` (relative, sorted); symlinks are never followed or copied. */
function files(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files(path, base, out);
    else if (entry.isFile() && entry.name !== MARKER) out.push(relative(base, path));
  }
  return out;
}

export function hashOf(dir) {
  const hash = createHash("sha256");
  for (const file of files(dir)) hash.update(file).update("\0").update(readFileSync(join(dir, file))).update("\0");
  return hash.digest("hex");
}

/** The `herdr:` value of a page file: a one-line scalar, read without a YAML parser. */
export function herdrKey(yamlText) {
  const m = /^herdr:[ \t]*([^\s#]+)[ \t]*(?:#.*)?$/m.exec(String(yamlText));
  return m ? m[1].replace(/^["']|["']$/g, "") : null;
}

/** The views the project's extensions declare: `{ext, page, dir}` for each valid one. */
export function declared(root) {
  const found = [];
  const base = join(root, "extensions");
  if (!existsSync(base)) return found;
  for (const ext of readdirSync(base)) {
    if (!ID.test(ext) || !existsSync(join(root, `.copier-answers.ext-${ext}.yml`))) continue;
    const pages = join(base, ext, "pages");
    if (!existsSync(pages)) continue;
    for (const file of readdirSync(pages).filter((name) => name.endsWith(".yaml"))) {
      const page = file.slice(0, -5);
      if (!ID.test(page)) continue;
      const value = herdrKey(readFileSync(join(pages, file), "utf8"));
      if (value !== `herdr/${page}`) continue;
      const dir = join(base, ext, "herdr", page);
      if (existsSync(join(dir, "mod.json")) && existsSync(join(dir, "main.js")) && statSync(dir).isDirectory()) found.push({ ext, page, dir });
    }
  }
  return found;
}

export function sync({ root, home, id }) {
  const mods = join(home, "mods");
  mkdirSync(mods, { recursive: true });
  const views = [], wanted = new Set();
  for (const { ext, page, dir } of declared(root)) {
    const mod = `${PREFIX}${ext}-${page}`;
    wanted.add(mod);
    const target = join(mods, mod);
    const hash = hashOf(dir);
    let current = null;
    try { current = JSON.parse(readFileSync(join(target, MARKER), "utf8")); } catch {}
    const changed = current?.hash !== hash || current?.project !== id;
    if (changed) {
      const staging = join(home, "data", "fyso", "staging", mod);
      mkdirSync(join(home, "data", "fyso", "staging"), { recursive: true });
      rmSync(staging, { recursive: true, force: true });
      cpSync(dir, staging, { recursive: true, dereference: false, filter: (src) => !src.endsWith(MARKER) });
      writeFileSync(join(staging, MARKER), JSON.stringify({ ext, page, project: id, hash }) + "\n");
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
    }
    views.push({ ext, page, mod, changed });
  }
  // Copies this project put there for extensions that are no longer declared.
  const removed = [];
  for (const name of readdirSync(mods)) {
    if (!name.startsWith(PREFIX) || wanted.has(name)) continue;
    try {
      const marker = JSON.parse(readFileSync(join(mods, name, MARKER), "utf8"));
      if (marker.project === id) { rmSync(join(mods, name), { recursive: true, force: true }); removed.push(name); }
    } catch {}
  }
  return { views, removed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { FYSO_HERDR_HOME: home, FYSO_HERDR_ENV: id } = process.env;
    if (process.argv[2] !== "sync" || !home?.startsWith("/") || !/^[A-Za-z0-9_-]{1,64}$/.test(id ?? "")) throw new Error("usage");
    console.log(JSON.stringify(sync({ root: process.cwd(), home, id })));
  } catch {
    process.exitCode = 1;
  }
}
