// Shared by the tests of the native Herdr screens (tests/herdr-pages-*.test.cjs): loads a page's
// pure module and checks its locale files against the keys the page file uses.
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const modDir = path.join(__dirname, "..", "installer", "herdr", "mods", "fyso");
const load = (file) => import(pathToFileURL(path.join(modDir, file)).href);
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(modDir, file), "utf8"));

/** Literal keys passed to `view.t("…")` in a page file. */
function usedKeys(file) {
  const text = fs.readFileSync(path.join(modDir, file), "utf8");
  return [...new Set([...text.matchAll(/\bview\.t\(\s*"([\w.-]+)"/g)].map((m) => m[1]))];
}

module.exports = { load, readJson, usedKeys, modDir };
