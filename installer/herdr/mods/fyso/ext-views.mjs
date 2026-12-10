// Slot C installer (docs/extensions-contract.md, "Herdr view"): copies each installed extension's
// `extensions/<ext>/herdr/<page>/` mod folder into the Herdr app home as
// `mods/fyso-x-<ext>-<page>-<key>/` (`<key>`: 12 hex of the SHA-256 of the JSON tuple
// `[environment, ext, page]`, so two environments with the same extension never share a copy and
// `sales/ops-board` never collides with `sales-ops/board`; the readable part is only a label) and
// removes the copies of extensions that are gone from this project.
//
//   node ext-views.mjs sync            (cwd: the project folder; FYSO_HERDR_HOME, FYSO_HERDR_ENV)
//
// Prints `{views: [{ext, page, mod, changed}], removed: [mod]}`. A page declares its view with
// `herdr: herdr/<page>` in `extensions/<ext>/pages/<page>.yaml`, read and validated by the project's
// own inventory (framework/scripts/extensions.cjs `pages`); an extension it rejects has no views. The copy
// is replaced only when the folder's content hash differs (the marker `.fyso-extension.json` keeps
// it), through a staging folder and a rename, so Herdr's hot reload never sees a half-written mod.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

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

/** The views the project's extensions declare: `{ext, page, dir}` for each page the inventory accepts. */
export function declared(root) {
  const found = [];
  const base = join(root, "extensions");
  if (!existsSync(base)) return found;
  const { pages } = createRequire(join(root, "framework", "scripts", "extensions.cjs"))("./extensions.cjs");
  const cwd = process.cwd();
  process.chdir(root); // extensions.cjs resolves the project's files from the working directory.
  try {
    for (const ext of readdirSync(base).sort()) {
      if (!ID.test(ext) || !existsSync(join(root, `.copier-answers.ext-${ext}.yml`))) continue;
      let list;
      try { list = pages(ext); } catch { continue; }
      for (const { id: page, herdr } of list) {
        const dir = join(base, ext, "herdr", page);
        if (herdr === `herdr/${page}` && statSync(dir).isDirectory()) found.push({ ext, page, dir });
      }
    }
  } finally {
    process.chdir(cwd);
  }
  return found;
}

/** The mod folder of one view: unique per (environment, extension, page), whatever the ids contain. */
export const modName = (id, ext, page) =>
  `${PREFIX}${ext}-${page}-${createHash("sha256").update(JSON.stringify([String(id), ext, page])).digest("hex").slice(0, 12)}`;

export function sync({ root, home, id }) {
  const mods = join(home, "mods");
  mkdirSync(mods, { recursive: true });
  const views = [], wanted = new Set();
  for (const { ext, page, dir } of declared(root)) {
    const mod = modName(id, ext, page);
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

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { FYSO_HERDR_HOME: home, FYSO_HERDR_ENV: id } = process.env;
    if (process.argv[2] !== "sync" || !home?.startsWith("/") || !/^[A-Za-z0-9_-]{1,64}$/.test(id ?? "")) throw new Error("usage");
    console.log(JSON.stringify(sync({ root: process.cwd(), home, id })));
  } catch {
    process.exitCode = 1;
  }
}
