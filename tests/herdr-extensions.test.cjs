// Extensiones screens, the sidebar's extension entries, the slot C host CLI and installer
// (installer/herdr/mods/fyso/pages/extension*.js, ext-host.mjs, ext-views.mjs; docs/extensions-contract.md §9).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { load, readJson, usedKeys, modDir } = require("./herdr-pages-ops-helpers.cjs");

const extensions = [
  { id: "biz", src: "gh:fyso-dev/fyso-ext-biz", version: "v0.8.9", workflows: ["ext-biz-team"], mcpServers: ["fyso-biz"], skills: ["fyso-biz"], apps: ["biz"],
    secrets: [{ name: "BOT_FYSO_BIZ_TOKEN", required: false, set: false }],
    pages: [
      { id: "overview", name: "Fyso Biz", url: "/extensions/biz/panel/index.html", icon: "x", herdr: "herdr/overview" },
      { id: "identity", name: "Identidad", url: "/x.html", visible: { url: "/api/ext/biz/status", field: "connected" } },
      { id: "inbox", name: "Pendientes", url: "/y.html", badge: { dagu_runs: { status: "waiting", labels: ["human", "a=b"] }, warn_labels: ["blocking"], attention: true } },
    ] },
  { id: "lang", src: "gh:x/lang", version: "v0.3.1", secrets: [{ name: "KEY", required: true, set: false }, { name: "OTHER", required: true, set: true }], pages: [] },
  { id: "../evil" }, null,
];

test("extensions: the list keeps well-formed extensions and their facts", async () => {
  const { parseExtensions, capabilityChips, missingSecrets } = await load("pages/extensions-data.js");
  const list = parseExtensions(extensions);
  assert.deepEqual(list.map((e) => e.id), ["biz", "lang"]);
  assert.equal(list[0].pages[0].herdr, "herdr/overview");
  assert.deepEqual(capabilityChips(list[0]).map((c) => `${c.key}:${c.count}`), ["pages:3", "workflows:1", "mcp:1", "skills:1", "apps:1"]);
  assert.deepEqual(missingSecrets(list[1]).map((s) => s.name), ["KEY"]);
  assert.deepEqual(parseExtensions("nope"), []);
});

test("extensions: versions, catalog merge and search", async () => {
  const { newer, mergeCatalog, matches, parseExtensions } = await load("pages/extensions-data.js");
  assert.equal(newer("v0.4.0", "v0.3.1"), true);
  assert.equal(newer("v0.3.1", "v0.3.1"), false);
  assert.equal(newer("v1.10.0", "v1.9.9"), true);
  assert.equal(newer("main", "v1"), false);
  const merged = mergeCatalog({ collectedAt: "x", catalogs: [{ source: "s", name: "Fyso" }], extensions: [
    { id: "lang", name: "Lang", description: "d", tags: ["a"], latest: "v0.4.0" }, { id: "new", name: "New", description: "Pedidos humanos", tags: ["approvals"], latest: "v1.0.0" }] },
  parseExtensions(extensions));
  assert.deepEqual(merged.entries.map((e) => [e.id, e.installed, e.update]), [["lang", true, true], ["new", false, false]]);
  assert.equal(matches(merged.entries[1], "humanos"), true);
  assert.equal(matches(merged.entries[1], "zzz"), false);
  assert.equal(mergeCatalog(null, []), null);
});

test("extensions: sidebar entries follow capabilities, visibility and counters; failures hide, never show", async () => {
  const { parseExtensions, pageEntries, attentionOf, countRuns, badgeQuery, panelPageUrl } = await load("pages/extensions-data.js");
  const list = parseExtensions(extensions);
  const all = () => true;
  assert.deepEqual(pageEntries(list, {}, all).map((e) => e.key), ["biz/overview", "biz/inbox"]);
  assert.deepEqual(pageEntries(list, { visibility: { "biz/identity": true } }, all).map((e) => e.key), ["biz/overview", "biz/identity", "biz/inbox"]);
  assert.deepEqual(pageEntries(list, { visibility: { "biz/identity": "yes" } }, all).map((e) => e.key), ["biz/overview", "biz/inbox"]);
  assert.deepEqual(pageEntries(list, {}, (c) => c !== "page:extension:biz"), []);
  const badge = list[0].pages[2].badge;
  assert.equal(badgeQuery(badge), "/api/dagu/dag-runs?status=7&labels=human&limit=100");
  assert.match(badgeQuery(badge, "c1"), /cursor=c1$/);
  const runs = [{ labels: ["human", "a=b"] }, { labels: ["human"] }, { labels: ["human", "a=b", "blocking"] }, {}];
  assert.deepEqual(countRuns(runs, badge), { count: 2, warn: true });
  const entries = pageEntries(list, { badges: { "biz/inbox": { count: 2, warn: true } } }, all);
  assert.deepEqual(attentionOf(entries).map((e) => [e.key, e.count]), [["biz/inbox", 2]]);
  assert.equal(panelPageUrl("http://panel.x.localhost:8520/", "biz", "identity"), "http://panel.x.localhost:8520/#/extensions/biz/identity");
});

test("extensions: a repo source is validated before it reaches a shell", async () => {
  const { validSource, updateLine } = await load("pages/extensions-data.js");
  assert.equal(validSource("fyso-dev/ext"), "gh:fyso-dev/ext");
  assert.equal(validSource("gh:fyso-dev/ext"), "gh:fyso-dev/ext");
  assert.equal(validSource("https://github.com/a/b.git"), "https://github.com/a/b.git");
  for (const bad of ["", "a b", "a/b; rm -rf ~", "$(x)", "https://x.io/a;b", "../x", "/etc/passwd", "gh:a"]) assert.equal(validSource(bad), null, bad);
  assert.deepEqual(updateLine({ changed: true, from: "a", to: "b", commit: "c" }), { key: "done", from: "a", to: "b", commit: "c" });
  assert.deepEqual(updateLine({ changed: false, to: "b" }), { key: "current", to: "b" });
});

test("host CLI: a view reaches only its own extension, its workflows and the panel's access answer", async () => {
  const { permitted, permittedDag, accessFrom } = await load("ext-host.mjs");
  const ok = [["GET", "/api/ext/biz/teams"], ["POST", "/api/ext/biz/work"], ["GET", "/api/ext/biz/context?department=x"], ["GET", "/api/panel-access"],
    ["GET", "/api/omb/bots"], ["POST", "/api/dagu/dags/ext-biz-team/enqueue"], ["GET", "/api/dagu/dag-runs/ext-biz-team/abc/outputs"],
    ["POST", "/api/dagu/dags/fyso-bots-plan/enqueue"], ["GET", "/api/dagu/dag-runs/fyso-bots-apply/abc"]];
  for (const [method, p] of ok) assert.equal(permitted("biz", method, p), true, p);
  const denied = [["GET", "/api/ext/bizx/teams"], ["GET", "/api/ext/other/x"], ["GET", "/api/ext/biz/../other/x"], ["POST", "/api/panel-access"], ["POST", "/api/omb/bots"],
    ["GET", "/api/dagu/dags/ext-other-x/enqueue"], ["POST", "/api/dagu/dags/fyso-update/enqueue"], ["GET", "/api/dagu/dags"], ["POST", "/api/extensions/biz/secrets"],
    ["GET", "/config/extensions.json"], ["GET", "http://evil.test/"], ["GET", "/api/ext/biz/x y"], ["TRACE", "/api/ext/biz/x"], ["GET", "/api/dagu/dags/ext-biz-%2e%2e/x"]];
  for (const [method, p] of denied) assert.equal(permitted("biz", method, p), false, `${method} ${p}`);
  assert.equal(permitted("Biz", "GET", "/api/ext/biz/x"), false);
  assert.equal(permittedDag("biz", "ext-biz-team"), true);
  assert.equal(permittedDag("biz", "ext-biz"), false);
  assert.deepEqual(accessFrom({ status: 204, body: "" }), { state: "unmanaged" });
  assert.equal(accessFrom({ status: 200, body: JSON.stringify({ capabilities: ["a", 3], admin: true }) }).capabilities.length, 1);
  assert.equal(accessFrom({ status: 200, body: "{}" }).state, "no-access");
  assert.equal(accessFrom({ status: 401, body: "" }).state, "signed-out");
  assert.equal(accessFrom({ status: 0, body: "" }).state, "unreachable");
});

test("installer: slot C views are copied only when declared and changed, and removed with their extension", async () => {
  const { sync, herdrKey } = await load("ext-views.mjs");
  assert.equal(herdrKey("name: x\nherdr: herdr/overview # native\n"), "herdr/overview");
  assert.equal(herdrKey("name: x\n# herdr: herdr/overview\n"), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-views-"));
  try {
    const root = path.join(dir, "project"), home = path.join(dir, "home");
    const put = (file, text) => { const p = path.join(root, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    put(".copier-answers.ext-biz.yml", "_commit: v1\n");
    put("extensions/biz/pages/overview.yaml", "name: Biz\nurl: /extensions/biz/panel/index.html\nherdr: herdr/overview\n");
    put("extensions/biz/pages/other.yaml", "name: O\nurl: /x.html\nherdr: herdr/elsewhere\n");
    put("extensions/biz/herdr/overview/mod.json", "{}");
    put("extensions/biz/herdr/overview/main.js", "export default 1;\n");
    put("extensions/biz/herdr/overview/locales/es.json", "{}");
    const first = sync({ root, home, id: "p1" });
    assert.deepEqual(first.views, [{ ext: "biz", page: "overview", mod: "fyso-x-biz-overview", changed: true }]);
    const mod = path.join(home, "mods", "fyso-x-biz-overview");
    assert.ok(fs.existsSync(path.join(mod, "locales", "es.json")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(mod, ".fyso-extension.json"), "utf8")).project, "p1");
    assert.equal(sync({ root, home, id: "p1" }).views[0].changed, false);
    put("extensions/biz/herdr/overview/main.js", "export default 2;\n");
    assert.equal(sync({ root, home, id: "p1" }).views[0].changed, true);
    // Another environment's copies and unrelated mods are never removed.
    fs.mkdirSync(path.join(home, "mods", "fyso-x-other-page"), { recursive: true });
    fs.writeFileSync(path.join(home, "mods", "fyso-x-other-page", ".fyso-extension.json"), JSON.stringify({ project: "p2" }));
    fs.mkdirSync(path.join(home, "mods", "chat"), { recursive: true });
    fs.rmSync(path.join(root, ".copier-answers.ext-biz.yml"));
    const gone = sync({ root, home, id: "p1" });
    assert.deepEqual(gone, { views: [], removed: ["fyso-x-biz-overview"] });
    assert.ok(fs.existsSync(path.join(home, "mods", "fyso-x-other-page")) && fs.existsSync(path.join(home, "mods", "chat")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extensions: locale files match and cover every key the pages use", () => {
  const es = readJson("locales/pages/extensions.es.json"), en = readJson("locales/pages/extensions.en.json");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  const base = { ...readJson("locales/es.json"), ...readJson("locales/pages/setup.es.json") };
  for (const file of ["pages/extensions.js", "pages/extension.js", "pages/extpage.js"]) {
    for (const key of usedKeys(file)) assert.ok(key in es || key in base, `missing key ${key} (${file})`);
  }
  assert.ok(fs.existsSync(path.join(modDir, "icons", "puzzle.svg")));
});
