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
  const owned = new Set(["ext-biz-team"]);
  for (const [method, p] of ok) assert.equal(permitted("biz", method, p, owned), true, p);
  const denied = [["GET", "/api/ext/bizx/teams"], ["GET", "/api/ext/other/x"], ["GET", "/api/ext/biz/../other/x"], ["POST", "/api/panel-access"], ["POST", "/api/omb/bots"],
    ["GET", "/api/dagu/dags/ext-other-x/enqueue"], ["POST", "/api/dagu/dags/fyso-update/enqueue"], ["GET", "/api/dagu/dags"], ["POST", "/api/extensions/biz/secrets"],
    ["GET", "/config/extensions.json"], ["GET", "http://evil.test/"], ["GET", "/api/ext/biz/x y"], ["TRACE", "/api/ext/biz/x"], ["GET", "/api/dagu/dags/ext-biz-%2e%2e/x"]];
  for (const [method, p] of denied) assert.equal(permitted("biz", method, p, owned), false, `${method} ${p}`);
  assert.equal(permitted("Biz", "GET", "/api/ext/biz/x", owned), false);
  assert.equal(permittedDag("biz", "ext-biz-team", owned), true);
  assert.equal(permittedDag("biz", "ext-biz", owned), false);
  // Ownership is the inventory's exact list, never the name prefix.
  assert.equal(permittedDag("biz", "ext-biz-other", owned), false);
  assert.equal(permittedDag("biz", "ext-biz-team"), false);
  assert.equal(permittedDag("biz", "ext-other-team", new Set(["ext-other-team"])), false);
  assert.deepEqual(accessFrom({ status: 204, body: "" }), { state: "unmanaged" });
  assert.equal(accessFrom({ status: 200, body: JSON.stringify({ capabilities: ["a", 3], admin: true }) }).capabilities.length, 1);
  assert.equal(accessFrom({ status: 200, body: "{}" }).state, "no-access");
  assert.equal(accessFrom({ status: 401, body: "" }).state, "signed-out");
  assert.equal(accessFrom({ status: 0, body: "" }).state, "unreachable");
});

test("installer: slot C views are copied only when declared and changed, kept per environment and removed with their extension", async () => {
  const { sync, modName } = await load("ext-views.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-views-"));
  const project = (name) => {
    const root = path.join(dir, name);
    const put = (file, text) => { const p = path.join(root, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    for (const file of ["extensions.cjs", "which.cjs"]) put(`framework/scripts/${file}`, fs.readFileSync(path.join(__dirname, "..", "template", "framework", "scripts", file)));
    put(".copier-answers.ext-biz.yml", "_commit: v1\n");
    put("extensions/biz/panel/index.html", "<p>biz</p>\n");
    put("extensions/biz/panel/other.html", "<p>other</p>\n");
    // Quoted, as the inventory's YAML parser accepts it.
    put("extensions/biz/pages/overview.yaml", "name: Biz\nurl: /extensions/biz/panel/index.html\nherdr: \"herdr/overview\"\n");
    put("extensions/biz/pages/other.yaml", "name: O\nurl: /extensions/biz/panel/other.html\n");
    put("extensions/biz/herdr/overview/mod.json", "{}");
    put("extensions/biz/herdr/overview/main.js", "export default 1;\n");
    put("extensions/biz/herdr/overview/locales/es.json", "{}");
    return { root, put };
  };
  try {
    const home = path.join(dir, "Herdr App");
    const p1 = project("one"), p2 = project("two");
    const mod1 = modName("p1", "biz", "overview"), mod2 = modName("p2", "biz", "overview");
    assert.notEqual(mod1, mod2);
    const first = sync({ root: p1.root, home, id: "p1" });
    assert.deepEqual(first.views, [{ ext: "biz", page: "overview", mod: mod1, changed: true }]);
    assert.equal(sync({ root: p2.root, home, id: "p2" }).views[0].mod, mod2);
    const copy = (mod) => path.join(home, "mods", mod);
    assert.ok(fs.existsSync(path.join(copy(mod1), "locales", "es.json")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(copy(mod1), ".fyso-extension.json"), "utf8")).project, "p1");
    assert.equal(sync({ root: p1.root, home, id: "p1" }).views[0].changed, false);
    // Updating one environment's view leaves the other environment's copy as it was.
    p2.put("extensions/biz/herdr/overview/main.js", "export default 2;\n");
    assert.equal(sync({ root: p2.root, home, id: "p2" }).views[0].changed, true);
    assert.equal(fs.readFileSync(path.join(copy(mod2), "main.js"), "utf8"), "export default 2;\n");
    assert.equal(fs.readFileSync(path.join(copy(mod1), "main.js"), "utf8"), "export default 1;\n");
    assert.equal(sync({ root: p1.root, home, id: "p1" }).views[0].changed, false);
    // A page the inventory rejects hides the extension's views, as the inventory does.
    p1.put("extensions/biz/pages/broken.yaml", "name: X\nurl: /x.html\n");
    assert.deepEqual(sync({ root: p1.root, home, id: "p1" }), { views: [], removed: [mod1] });
    fs.rmSync(path.join(p1.root, "extensions/biz/pages/broken.yaml"));
    assert.equal(sync({ root: p1.root, home, id: "p1" }).views[0].changed, true);
    // Uninstalling in one environment removes only its own copies; unrelated mods stay.
    fs.mkdirSync(copy("chat"), { recursive: true });
    fs.rmSync(path.join(p1.root, ".copier-answers.ext-biz.yml"));
    assert.deepEqual(sync({ root: p1.root, home, id: "p1" }), { views: [], removed: [mod1] });
    assert.ok(fs.existsSync(path.join(copy(mod2), "main.js")) && fs.existsSync(copy("chat")));
    // Run as a program from a folder with a space (the Herdr app home), it still answers JSON.
    const mods = path.join(home, "mods", "fyso");
    fs.mkdirSync(mods, { recursive: true });
    for (const file of ["ext-views.mjs", "ext-host.mjs", "gateway.mjs"]) fs.copyFileSync(path.join(modDir, file), path.join(mods, file));
    const { spawnSync } = require("node:child_process");
    const env = { ...process.env, FYSO_HERDR_HOME: home, FYSO_HERDR_ENV: "p2" };
    const cli = spawnSync(process.execPath, [path.join(mods, "ext-views.mjs"), "sync"], { cwd: p2.root, env, encoding: "utf8" });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).views, [{ ext: "biz", page: "overview", mod: mod2, changed: false }]);
    // The host CLI runs too: a malformed call fails instead of exiting 0 without an answer.
    assert.equal(spawnSync(process.execPath, [path.join(mods, "ext-host.mjs"), "../evil", "access"], { env, encoding: "utf8" }).status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A project folder with the framework's real inventory script, for the inventory-backed tests.
function fixtureProject(root) {
  const put = (file, text) => { const p = path.join(root, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  for (const file of ["extensions.cjs", "which.cjs"]) put(`framework/scripts/${file}`, fs.readFileSync(path.join(__dirname, "..", "template", "framework", "scripts", file)));
  return put;
}

test("host CLI: `api` and `run` take workflow ownership from the inventory, not from a shared id prefix", async () => {
  const { perform, ownedWorkflows } = await load("ext-host.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-host-"));
  try {
    const put = fixtureProject(dir);
    for (const ext of ["sales", "sales-ops"]) put(`.copier-answers.ext-${ext}.yml`, "_commit: v1\n");
    put("project/workflows/ext-sales-report.yaml", "steps: []\n");
    put("project/workflows/ext-sales-ops-sync.yaml", "steps: []\n");
    assert.deepEqual([...ownedWorkflows(dir, "sales")], ["ext-sales-report"]);
    assert.deepEqual([...ownedWorkflows(dir, "sales-ops")], ["ext-sales-ops-sync"]);
    const calls = [];
    const client = { request: async (method, p) => {
      calls.push(`${method} ${p}`);
      if (p.includes("/enqueue")) return { status: 200, body: JSON.stringify({ dagRunId: "r1" }) };
      if (p.endsWith("/outputs")) return { status: 200, body: JSON.stringify({ outputs: { result: "{\"ok\":true}" } }) };
      if (p.includes("/dag-runs/")) return { status: 200, body: JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }) };
      return { status: 200, body: "{}" };
    } };
    const call = (args) => perform({}, args, { root: dir, client });
    // `run`: own workflow and shared workflow pass; the other extension's never reaches the gateway.
    assert.deepEqual(await call(["sales", "run", "ext-sales-report", "result"]), { status: "succeeded", id: "r1", output: { ok: true } });
    assert.equal((await call(["sales", "run", "fyso-bots-plan", "result"])).status, "succeeded");
    calls.length = 0;
    await assert.rejects(call(["sales", "run", "ext-sales-ops-sync", "result"]), /workflow/);
    await assert.rejects(call(["sales", "run", "ext-sales-unknown", "result"]), /workflow/);
    // `api`: the same rule on the Dagu paths.
    await assert.rejects(call(["sales", "api", "POST", "/api/dagu/dags/ext-sales-ops-sync/enqueue"]), /path/);
    await assert.rejects(call(["sales", "api", "GET", "/api/dagu/dag-runs/ext-sales-ops-sync/r1"]), /path/);
    assert.deepEqual(calls, []);
    assert.equal((await call(["sales", "api", "GET", "/api/dagu/dag-runs/ext-sales-report/r1"])).status, 200);
    assert.equal((await call(["sales-ops", "api", "POST", "/api/dagu/dags/ext-sales-ops-sync/enqueue"])).status, 200);
    assert.equal((await call(["sales-ops", "api", "POST", "/api/dagu/dags/fyso-bots-apply/enqueue"])).status, 200);
    await assert.rejects(call(["sales-ops", "run", "ext-sales-report", "result"]), /workflow/);
    // Without a readable inventory only the shared workflows remain.
    assert.deepEqual([...ownedWorkflows(path.join(dir, "missing"), "sales")], []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("installer: views whose ids share a dash-joined label keep separate mod folders", async () => {
  const { sync, modName } = await load("ext-views.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-views-"));
  try {
    const root = path.join(dir, "project"), home = path.join(dir, "home");
    const put = fixtureProject(root);
    const view = (ext, page, body) => {
      put(`.copier-answers.ext-${ext}.yml`, "_commit: v1\n");
      put(`extensions/${ext}/panel/${page}.html`, "<p></p>\n");
      put(`extensions/${ext}/pages/${page}.yaml`, `name: X\nurl: /extensions/${ext}/panel/${page}.html\nherdr: "herdr/${page}"\n`);
      put(`extensions/${ext}/herdr/${page}/mod.json`, "{}");
      put(`extensions/${ext}/herdr/${page}/main.js`, body);
    };
    view("sales", "ops-board", "export default 'sales';\n");
    view("sales-ops", "board", "export default 'sales-ops';\n");
    assert.notEqual(modName("p1", "sales", "ops-board"), modName("p1", "sales-ops", "board"));
    const { views } = sync({ root, home, id: "p1" });
    assert.equal(views.length, 2);
    assert.equal(new Set(views.map((v) => v.mod)).size, 2);
    for (const { ext, mod } of views) {
      assert.equal(fs.readFileSync(path.join(home, "mods", mod, "main.js"), "utf8"), `export default '${ext}';\n`);
    }
    // A second read keeps both, unchanged, and removes neither.
    assert.deepEqual(sync({ root, home, id: "p1" }).views.map((v) => v.changed), [false, false]);
    assert.equal(fs.readdirSync(path.join(home, "mods")).length, 2);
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
