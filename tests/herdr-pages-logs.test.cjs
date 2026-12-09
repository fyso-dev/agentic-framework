// Registros screen (installer/herdr/mods/fyso/pages/logs*.js): pure logic and locale coverage.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, readJson, usedKeys } = require("./herdr-pages-ops-helpers.cjs");

test("logs: logfmt, JSON and plain lines get a level, a time and a message", async () => {
  const { parseLine } = await load("pages/logs-data.js");
  const a = parseLine('time=2026-12-07T16:23:56.297-03:00 level=INFO msg="DAG run has started" queue=q', "dagu");
  assert.equal(a.level, "info");
  assert.equal(a.msg, "DAG run has started queue=q");
  assert.equal(a.source, "dagu");
  assert.match(a.time, /^\d\d:\d\d:\d\d$/);
  assert.equal(parseLine("time=2026-12-07T16:23:56Z level=WARN msg=slow", "dagu").level, "warn");
  assert.equal(parseLine("time=2026-12-07T16:23:56Z level=error msg=boom", "dagu").level, "error");
  const j = parseLine('{"level":"error","ts":1796670358.1,"msg":"upstream 502","status":502}', "caddy");
  assert.equal(j.level, "error");
  assert.equal(j.msg, "upstream 502 status=502");
  assert.equal(parseLine("2026-12-07 10:00:00 WARN worker slow", "x").level, "warn");
  assert.equal(parseLine("something ERROR happened", "x").level, "error");
  assert.equal(parseLine("plain text", "x").level, "info");
  assert.equal(parseLine("\u001b[31mred ERROR\u001b[0m", "x").msg, "red ERROR");
});

test("logs: merging orders by time, keeps the last lines and counts levels", async () => {
  const { merge, counts, filterLines, asText } = await load("pages/logs-data.js");
  const by = {
    dagu: ["time=2026-12-07T16:00:02Z level=WARN msg=late", "time=2026-12-07T16:00:00Z level=INFO msg=first"],
    omb: ["time=2026-12-07T16:00:01Z level=ERROR msg=tool failed", "no time follows"],
  };
  const lines = merge(by);
  assert.equal(lines[0].msg, "first");
  assert.equal(lines[1].msg, "tool failed");
  assert.equal(lines[2].msg, "no time follows");
  assert.equal(merge(by, 2).length, 2);
  assert.deepEqual(counts(by), { dagu: { warn: 1, error: 0 }, omb: { warn: 0, error: 1 } });
  assert.deepEqual(filterLines(lines, { source: "omb" }).map((l) => l.msg), ["tool failed", "no time follows"]);
  assert.deepEqual(filterLines(lines, { level: "warn" }).map((l) => l.msg), ["late"]);
  assert.deepEqual(filterLines(lines, { query: "TOOL fail" }).map((l) => l.msg), ["tool failed"]);
  assert.match(asText(filterLines(lines, { level: "error" })), /omb ERROR tool failed$/);
});

test("logs: only plain process names are asked of the service", async () => {
  const { validSource } = await load("pages/logs-data.js");
  assert.equal(validSource("ext-biz-login"), true);
  assert.equal(validSource("a/b"), false);
  assert.equal(validSource(""), false);
});

test("logs: locale files carry the same keys and every key the page uses", () => {
  const es = readJson("locales/pages/logs.es.json");
  const en = readJson("locales/pages/logs.en.json");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  const base = readJson("locales/es.json");
  for (const key of usedKeys("pages/logs.js")) assert.ok(key in es || key in base, `missing key ${key}`);
});
