// Flujos screen (installer/herdr/mods/fyso/pages/flows*.js): pure logic and locale coverage.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, readJson, usedKeys } = require("./herdr-pages-ops-helpers.cjs");

test("flows: groups follow the framework's naming", async () => {
  const { groupOf, groupCounts } = await load("pages/flows-data.js");
  assert.equal(groupOf("hello"), "project");
  assert.equal(groupOf("ext-biz-sync"), "ext");
  assert.equal(groupOf("fyso-snapshot"), "system");
  const items = ["hello", "ext-a", "fyso-a", "fyso-b"].map((name) => ({ group: groupOf(name) }));
  assert.deepEqual(groupCounts(items), { all: 4, project: 1, ext: 1, system: 2 });
});

test("flows: a Dagu list entry becomes a row; pagination is read", async () => {
  const { parseDag, hasNextPage } = await load("pages/flows-data.js");
  const row = parseDag({
    dag: { name: "fyso-snapshot", description: "Save", schedule: [{ expression: "0 * * * *", kind: "cron" }] },
    latestDAGRun: { dagRunId: "r1", statusLabel: "succeeded", startedAt: "2026-12-07T16:00:00-03:00", finishedAt: "2026-12-07T16:00:03-03:00", triggerType: "scheduler" },
    nextRun: "2026-12-07T17:00:00-03:00",
  });
  assert.equal(row.group, "system");
  assert.deepEqual(row.schedules, ["0 * * * *"]);
  assert.equal(row.last.trigger, "scheduler");
  const never = parseDag({ dag: { name: "x" }, latestDAGRun: { dagRunId: "", statusLabel: "not_started", startedAt: "", finishedAt: "-" } });
  assert.equal(never.last, null);
  assert.equal(parseDag({}), null);
  assert.equal(hasNextPage({ pagination: { currentPage: 1, hasNextPage: true, nextPage: 2 } }), true);
  assert.equal(hasNextPage({ pagination: { currentPage: 1, hasNextPage: false, nextPage: 1 } }), false);
});

test("flows: cron expressions become descriptions", async () => {
  const { cronKind } = await load("pages/flows-data.js");
  assert.deepEqual(cronKind("* * * * *"), { kind: "minute" });
  assert.deepEqual(cronKind("*/5 * * * *"), { kind: "everyMinutes", count: 5 });
  assert.deepEqual(cronKind("0 * * * *"), { kind: "hourly", minute: 0 });
  assert.deepEqual(cronKind("15 */2 * * *"), { kind: "everyHours", count: 2, minute: 15 });
  assert.deepEqual(cronKind("30 8 * * *"), { kind: "daily", at: "08:30" });
  assert.deepEqual(cronKind("0 9 * * 1"), { kind: "weekly", day: 1, at: "09:00" });
  assert.deepEqual(cronKind("0 9 * * 7"), { kind: "weekly", day: 0, at: "09:00" });
  assert.deepEqual(cronKind("0 6 1 * *"), { kind: "monthly", day: 1, at: "06:00" });
  assert.equal(cronKind("0 6 1 3 *").kind, "custom");
  assert.equal(cronKind("1-5 * * * *").kind, "custom");
  assert.equal(cronKind("nonsense").kind, "custom");
});

test("flows: parameters come from Dagu's definitions, else its params list", async () => {
  const { paramsOf, paramsSummary, isSecretName, buildParams } = await load("pages/flows-data.js");
  const defs = paramsOf({ dag: { paramDefs: [{ name: "TASK", default: "", type: "string" }, { name: "N", default: 3, type: "integer" },
    { name: "MODE", default: "a", type: "string", enum: ["a", "b"] }] } });
  assert.deepEqual(defs.map((d) => d.name), ["TASK", "N", "MODE"]);
  assert.equal(defs[1].default, "3");
  assert.deepEqual(defs[2].options, ["a", "b"]);
  assert.deepEqual(paramsOf({ dag: { params: ["NAME=world", "X="] } }).map((d) => [d.name, d.default]), [["NAME", "world"], ["X", ""]]);
  assert.deepEqual(paramsOf({ dag: {} }), []);
  assert.equal(paramsSummary(Array.from({ length: 6 }, (_, i) => ({ name: `P${i}` }))), "P0, P1 +4");
  assert.equal(isSecretName("API_TOKEN"), true);
  assert.equal(isSecretName("BRANCH"), false);
  assert.deepEqual(buildParams(defs, { TASK: "x" }).body, { TASK: "x", N: "3", MODE: "a" });
  assert.deepEqual(buildParams(defs, { N: "abc" }).error, { name: "N", reason: "integer" });
  assert.deepEqual(buildParams(defs, { MODE: "z" }).error, { name: "MODE", reason: "option" });
});

test("flows: a run keeps its steps, command, output variable and trigger", async () => {
  const { parseRun, stepOutput, otherOutputs, seconds, duration, historySummary } = await load("pages/flows-data.js");
  const run = parseRun({
    dagRunId: "r", statusLabel: "succeeded", triggerType: "scheduler", autoRetryCount: 1, startedAt: "2026-12-07T16:00:00-03:00", finishedAt: "2026-12-07T16:00:08-03:00",
    nodes: [{ statusLabel: "succeeded", step: { name: "commit", output: "RESULT", commands: [{ command: "snapshot.sh", args: ["commit"] }] }, startedAt: "2026-12-07T16:00:03-03:00", finishedAt: "2026-12-07T16:00:06-03:00" }],
  });
  assert.equal(run.retries, 1);
  assert.equal(run.steps[0].command, "snapshot.sh commit");
  assert.equal(stepOutput(run.steps[0], { result: "committed abc" }), "committed abc");
  assert.deepEqual(otherOutputs(run.steps, { result: "x", other: 1 }), [["other", "1"]]);
  assert.equal(seconds(run.startedAt, run.finishedAt), 8);
  assert.equal(duration(8), "8 s");
  assert.equal(duration(240), "4 min");
  assert.equal(duration(3900), "1 h 5 min");
  assert.equal(duration(null), "—");
  assert.deepEqual(historySummary([{ status: "succeeded" }, { status: "failed" }, { status: "running" }]), { ok: 1, failed: 1 });
});

test("flows: filters by group, status, schedule and text", async () => {
  const { filterFlows } = await load("pages/flows-data.js");
  const items = [
    { name: "hello", group: "project", schedules: [], last: { status: "succeeded" }, description: "Says hello" },
    { name: "ext-biz-sync", group: "ext", schedules: ["*/15 * * * *"], last: { status: "failed" } },
    { name: "fyso-x", group: "system", schedules: [], last: null },
  ];
  assert.equal(filterFlows(items, { group: "ext" }).length, 1);
  assert.deepEqual(filterFlows(items, { status: "failed" }).map((i) => i.name), ["ext-biz-sync"]);
  assert.deepEqual(filterFlows(items, { status: "never" }).map((i) => i.name), ["fyso-x"]);
  assert.deepEqual(filterFlows(items, { schedule: "scheduled" }).map((i) => i.name), ["ext-biz-sync"]);
  assert.deepEqual(filterFlows(items, { query: "says" }).map((i) => i.name), ["hello"]);
  assert.deepEqual(filterFlows(items, { status: "running" }, (name) => name === "hello").map((i) => i.name), ["hello"]);
});

test("flows: locale files carry the same keys and every key the page uses", () => {
  const es = readJson("locales/pages/flows.es.json");
  const en = readJson("locales/pages/flows.en.json");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  const base = readJson("locales/es.json");
  for (const key of usedKeys("pages/flows.js")) assert.ok(key in es || key in base, `missing key ${key}`);
});
