const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const modDir = path.resolve(__dirname, "../installer/herdr/mods/fyso");

test("every page string file exists in es and en with the same keys and plural bases", () => {
  const dir = path.join(modDir, "locales", "pages");
  const names = new Set(fs.readdirSync(dir).map((file) => file.replace(/\.(es|en)\.json$/, "")));
  for (const name of names) {
    const es = JSON.parse(fs.readFileSync(path.join(dir, `${name}.es.json`), "utf8"));
    const en = JSON.parse(fs.readFileSync(path.join(dir, `${name}.en.json`), "utf8"));
    assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort(), `${name}: es and en keys differ`);
    for (const key of Object.keys(es).filter((k) => k.endsWith(".one"))) {
      assert.ok(key.slice(0, -4) in es, `${name}: ${key} has no plural base`);
    }
  }
});

test("pages are registered with the contract: id, label, access and render", () => {
  const source = fs.readFileSync(path.join(modDir, "pages/index.js"), "utf8");
  const files = [...source.matchAll(/^import (\w+) from "\.\/([\w-]+)\.js";/gm)].map((m) => m[2]);
  assert.ok(files.length >= 10);
  for (const file of files) {
    const page = fs.readFileSync(path.join(modDir, "pages", `${file}.js`), "utf8");
    assert.match(page, /export default/);
    assert.match(page, /\bid: "[\w-]+"/, `${file}: no id`);
    assert.match(page, /\baccess\b/, `${file}: no access gate`);
    assert.match(page, /\brender\b/, `${file}: no render`);
  }
});

test("InputState and ScrollHandle are never created while rendering (Herdr refuses)", () => {
  for (const file of fs.readdirSync(path.join(modDir, "pages")).filter((f) => f.endsWith(".js"))) {
    const text = fs.readFileSync(path.join(modDir, "pages", file), "utf8");
    assert.ok(!/ScrollHandle\.new\(/.test(text), `${file} creates a ScrollHandle`);
    assert.ok(!/InputState\.new\(/.test(text), `${file} creates an InputState: use view.field`);
  }
});

test("dag client: start picks enqueue or start, wraps params, maps runs", async () => {
  const { dagClient, toRun, finished } = await import(pathToFileURL(path.join(modDir, "dag.js")).href);
  const calls = [];
  const dag = dagClient(async (method, p, body) => {
    calls.push([method, p, body]);
    if (p.endsWith("/dags/a")) return { status: 200, json: { dag: { maxActiveRuns: 1 } } };
    if (p.endsWith("/dags/b")) return { status: 200, json: { dag: { maxActiveRuns: 3 } } };
    return { status: 200, json: { dagRunId: "r1" } };
  });
  assert.equal(await dag.start("a", { X: "1" }), "r1");
  assert.deepEqual(calls.at(-1), ["POST", "/api/dagu/dags/a/enqueue", { params: JSON.stringify({ X: "1" }) }]);
  await dag.start("b");
  assert.equal(calls.at(-1)[1], "/api/dagu/dags/b/start");
  const denied = dagClient(async () => ({ status: 403 }));
  await assert.rejects(denied.run("a", "1"), (error) => error.status === 403);
  const run = toRun({ dagRunId: "x", statusLabel: "failed", startedAt: "-", nodes: [{ step: { name: "s" }, statusLabel: "failed", error: "boom" }] });
  assert.equal(run.error, "boom");
  assert.equal(run.startedAt, undefined);
  assert.ok(finished("failed") && !finished("running"));
});

test("gateway api action only reaches /api and /config paths with a private body file", () => {
  const text = fs.readFileSync(path.join(modDir, "services.mjs"), "utf8");
  assert.match(text, /case "api"/);
  assert.match(text, /\(api\|config\)/);
  assert.match(text, /"fyso", "tmp"/);
  const project = fs.readFileSync(path.join(modDir, "project.js"), "utf8");
  assert.match(project, /mkdir", \["-p", "-m", "700"/);
});
