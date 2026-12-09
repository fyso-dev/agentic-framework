// Procesos screen (installer/herdr/mods/fyso/pages/processes*.js): pure logic and locale coverage.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, readJson, usedKeys } = require("./herdr-pages-ops-helpers.cjs");

const sample = [
  { name: "dagu", status: "Running", is_ready: "Ready", pid: 52877, restarts: 3, exit_code: 0, age: 18 * 60 * 1e9, is_running: true, process_start_time: "2026-12-07T11:32:00-03:00" },
  { name: "caddy", status: "Running", is_ready: "Ready", has_ready_probe: true, pid: 41022, restarts: 0, exit_code: 0, age: (2 * 3600 + 14 * 60) * 1e9, is_running: true },
  { name: "web-auth", status: "Completed", exit_code: 2, pid: 0, restarts: 0, is_running: false },
  { name: "slow", status: "Running", is_ready: "Not Ready", has_ready_probe: true, restarts: 0 },
  { notAProcess: true },
];

test("processes: rows keep the facts process-compose reports, sorted by name", async () => {
  const { processRows } = await load("pages/processes-data.js");
  const rows = processRows(sample);
  assert.deepEqual(rows.map((r) => r.name), ["caddy", "dagu", "slow", "web-auth"]);
  const dagu = rows.find((r) => r.name === "dagu");
  assert.equal(dagu.state, "running");
  assert.equal(dagu.pid, 52877);
  assert.equal(dagu.restarts, 3);
  assert.equal(dagu.age, 1080);
  assert.equal(rows.find((r) => r.name === "web-auth").state, "failed");
  assert.equal(rows.find((r) => r.name === "web-auth").pid, null);
  assert.equal(rows.find((r) => r.name === "slow").state, "starting");
  assert.equal(rows.find((r) => r.name === "slow").age, null);
});

test("processes: summary, age text and safe restart names", async () => {
  const { processRows, summarize, formatAge, restartable, tone } = await load("pages/processes-data.js");
  const sum = summarize(processRows(sample));
  assert.equal(sum.total, 4);
  assert.equal(sum.running, 2);
  assert.equal(sum.failed, 1);
  assert.equal(sum.restarts, 3);
  assert.deepEqual(sum.restarted, ["dagu"]);
  assert.equal(sum.oldest.name, "caddy");
  assert.equal(formatAge(40), "40 s");
  assert.equal(formatAge(18 * 60), "18 min");
  assert.equal(formatAge(2 * 3600 + 14 * 60), "2 h 14 min");
  assert.equal(formatAge(27 * 3600), "1 d 3 h");
  assert.equal(formatAge(null), "—");
  assert.equal(restartable("ext-biz-login"), true);
  assert.equal(restartable("a b"), false);
  assert.equal(restartable("../x"), false);
  assert.equal(tone("failed"), "danger");
});

test("processes: locale files carry the same keys and every key the page uses", () => {
  const es = readJson("locales/pages/processes.es.json");
  const en = readJson("locales/pages/processes.en.json");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  const base = readJson("locales/es.json");
  for (const key of usedKeys("pages/processes.js")) assert.ok(key in es || key in base, `missing key ${key}`);
});
