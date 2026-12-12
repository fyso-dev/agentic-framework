// Consumo screen (installer/herdr/mods/fyso/pages/usage*.js): pure logic and locale coverage.
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, readJson, usedKeys } = require("./herdr-pages-ops-helpers.cjs");

const usage = (turns, input, output, equiv) => ({ turns, input, output, cachedInput: null, reasoning: null, apiReportedUsd: null,
  subscriptionEquivalentUsd: equiv, estimatedApiUsd: null, unclassifiedUsd: null, missingCost: 0, missingTokens: 0 });
const file = {
  from: "2026-12-01", to: "2026-12-07", collectedAt: "2026-12-07T19:00:00Z", sources: { ledger: "ok" }, warnings: [],
  usage: { totals: usage(5, 100, 10, 0.5) },
  daily: [
    { day: "2026-12-07", bot: "MausBot", model: "m1", engine: "claude", ...usage(3, 60, 6, 0.3) },
    { day: "2026-12-07", bot: "Run", model: "m2", engine: "codex", ...usage(1, 20, 2, null) },
    { day: "2026-12-02", bot: "MausBot", model: "m1", engine: "claude", ...usage(1, 20, 2, 0.2) },
    { day: "bad", bot: "x" },
  ],
  subscription: [
    { instanceId: "claude", engine: "claude", plan: null, window: "fiveHour", usedPercent: null },
    { instanceId: "codex", engine: "codex", plan: "pro", window: "fiveHour", usedPercent: null },
    { instanceId: "codex", engine: "codex", plan: "pro", window: "weekly", usedPercent: 50, resetsAt: "2026-12-10T08:00:00Z" },
  ],
  traces: [{ id: "t1", startedAt: Date.parse("2026-12-07T10:00:00Z"), durationMs: 5000, bots: [{ name: "MausBot" }], steps: 1, tools: 0, errors: 0, usage: usage(1, 5, 1, null) }],
  alerts: [],
};

test("usage: the file is read, invalid rows dropped, unknown files refused", async () => {
  const { parseObservation } = await load("pages/usage-data.js");
  const data = parseObservation(file);
  assert.equal(data.daily.length, 3);
  assert.equal(parseObservation({}), null);
  assert.equal(parseObservation(null), null);
  assert.equal(parseObservation({ from: "x", to: "y" }), null);
});

test("usage: periods are windows inside the file; totals keep unknown as null", async () => {
  const { parseObservation, windowDays, filterRows, total, tokensOf, usdOf } = await load("pages/usage-data.js");
  const data = parseObservation(file);
  assert.equal(windowDays(data, "month").length, 7);
  assert.deepEqual(windowDays(data, "7").length, 7);
  assert.equal(windowDays({ from: "2026-12-05", to: "2026-12-07" }, "30").length, 3);
  const days = windowDays(data, "month");
  const totals = total(filterRows(data.daily, days));
  assert.equal(totals.turns, 5);
  assert.equal(totals.input, 100);
  assert.equal(totals.apiReportedUsd, null);
  assert.equal(totals.subscriptionEquivalentUsd, 0.5);
  assert.equal(tokensOf(totals), 110);
  assert.equal(usdOf({}), null);
  assert.equal(filterRows(data.daily, days, { bot: "Run" }).length, 1);
  assert.equal(filterRows(data.daily, windowDays(data, "7").slice(-1)).length, 2);
});

test("usage: per-day stacks by bot for each metric", async () => {
  const { parseObservation, windowDays, filterRows, stacks } = await load("pages/usage-data.js");
  const data = parseObservation(file);
  const days = windowDays(data, "month");
  const rows = filterRows(data.daily, days);
  const turns = stacks(days, rows, "turns");
  assert.deepEqual(turns.bots, ["MausBot", "Run"]);
  assert.equal(turns.max, 4);
  assert.deepEqual(turns.columns[6].segments, [{ bot: "MausBot", value: 3 }, { bot: "Run", value: 1 }]);
  assert.equal(turns.columns[0].total, 0);
  assert.equal(stacks(days, rows, "tokens").columns[6].total, 88);
  const usd = stacks(days, rows, "usd");
  assert.deepEqual(usd.bots, ["MausBot"]);
  assert.equal(usd.max, 0.3);
  assert.equal(stacks(days, [], "turns").max, 0);
});

test("usage: subscription accounts split by whether a percentage is reported", async () => {
  const { parseObservation, accounts } = await load("pages/usage-data.js");
  const { known, unknown } = accounts(parseObservation(file).subscription);
  assert.deepEqual(known.map((a) => a.id), ["codex"]);
  assert.equal(known[0].weekly.usedPercent, 50);
  assert.equal(known[0].plan, "pro");
  assert.deepEqual(unknown.map((a) => a.id), ["claude"]);
});

test("usage: groups, labels and number text", async () => {
  const { parseObservation, groups, formatUsd, compact, dayLabel, amount, stale, recentTraces } = await load("pages/usage-data.js");
  const data = parseObservation(file);
  const list = groups(data.daily);
  assert.equal(list[0].bot, "MausBot");
  assert.equal(list[0].turns, 4);
  assert.equal(formatUsd(0.83, "es"), "USD 0,83");
  assert.equal(formatUsd(12.5, "en"), "USD 12.50");
  assert.equal(formatUsd(null), "—");
  assert.equal(compact(1162856, "es"), "1,2 M");
  assert.equal(compact(950, "es"), "950");
  assert.equal(dayLabel("2026-12-01", "es"), "1 dic");
  assert.equal(dayLabel("2026-12-01", "en"), "Dec 1");
  assert.equal(amount(1162856, "es"), "1.162.856");
  assert.equal(amount(null), "—");
  assert.equal(stale("2026-12-07T19:00:00Z", Date.parse("2026-12-07T19:10:00Z")), true);
  assert.equal(stale("2026-12-07T19:00:00Z", Date.parse("2026-12-07T19:02:00Z")), false);
  assert.equal(recentTraces(data.traces, ["2026-12-07"], "MausBot").length, 1);
  assert.equal(recentTraces(data.traces, ["2026-12-07"], "Run").length, 0);
});

const pooled = {
  ...file,
  usage: { totals: usage(5, 100, 10, 0.5), byAccount: { "work-claude": usage(4, 80, 8, 0.4), "api-codex": usage(1, 20, 2, null) } },
  accounts: [
    { id: "api-codex", engine: "codex", kind: "api", origin: "biz", priority: 2, status: "overCap", fiveHour: null, weekly: null,
      monthUsd: 10, cap: { monthlyUsd: 10 }, resetsAt: null, token: "sk-secret" },
    { id: "home-claude", engine: "claude", kind: "subscription", origin: "default", priority: 2, status: "backup",
      fiveHour: { usedPercent: 85, resetsAt: "2026-12-07T21:00:00Z" }, weekly: null, monthUsd: null, cap: { fiveHour: 80 }, resetsAt: "2026-12-07T21:00:00Z" },
    { id: "work-claude", engine: "claude", kind: "subscription", origin: "local", priority: 1, status: "active",
      fiveHour: { usedPercent: 30, resetsAt: "2026-12-07T21:00:00Z" }, weekly: { usedPercent: 72, resetsAt: "2026-12-10T08:00:00Z" },
      monthUsd: null, cap: { fiveHour: 80, weekly: 90 }, resetsAt: "2026-12-07T21:00:00Z" },
    { id: "biz-extra", engine: null, kind: null, origin: "biz", priority: null, status: "unknown", fiveHour: null, weekly: null, monthUsd: null, cap: {}, resetsAt: null },
    { engine: "claude" },
  ],
  alerts: [
    { kind: "subscription", value: 85, limit: 80, engine: "claude", window: "fiveHour", account: "home-claude" },
    { kind: "subscription", value: 75, limit: 70, engine: "codex", window: "weekly" },
    { kind: "accountApiBudget", account: "api-codex", value: 10, limit: 10 },
    { kind: "accountsAllOverCap", engine: "codex" },
  ],
};

test("usage: accounts are read without anything beyond the public fields; no accounts stays empty", async () => {
  const { parseObservation } = await load("pages/usage-data.js");
  const plain = parseObservation(file);
  assert.deepEqual(plain.accounts, []);
  assert.deepEqual(plain.byAccount, {});
  const data = parseObservation(pooled);
  assert.equal(data.accounts.length, 4);
  assert.equal(JSON.stringify(data.accounts).includes("sk-secret"), false);
  assert.equal(data.byAccount["work-claude"].turns, 4);
  assert.equal(data.accounts.find((a) => a.id === "biz-extra").priority, null);
});

test("usage: accounts grouped by engine, ordered by priority, with caps, usage and the all-over-cap flag", async () => {
  const { parseObservation, accountGroups } = await load("pages/usage-data.js");
  const data = parseObservation(pooled);
  const list = accountGroups(data);
  assert.deepEqual(list.map((g) => g.engine), ["claude", "codex", null]);
  assert.deepEqual(list[0].accounts.map((a) => a.id), ["work-claude", "home-claude"]);
  assert.equal(list[0].allOverCap, false);
  assert.equal(list[1].allOverCap, true);
  const work = list[0].accounts[0];
  assert.deepEqual(work.windows.map((w) => [w.name, w.used, w.cap, w.level]), [["fiveHour", 30, 80, "ok"], ["weekly", 72, 90, "ok"]]);
  assert.equal(work.usage.turns, 4);
  const home = list[0].accounts[1];
  assert.equal(home.windows[0].level, "over");
  assert.equal(home.windows[1].used, null);
  assert.equal(home.windows[1].level, "unknown");
  assert.equal(home.usage, null);
  const api = list[1].accounts[0];
  assert.equal(api.windows.length, 0);
  assert.deepEqual([api.budget.used, api.budget.cap, api.budget.level], [10, 10, "over"]);
  const extra = list[2].accounts[0];
  assert.equal(extra.budget, null);
  assert.equal(extra.windows.every((w) => w.used === null), true);
});

test("usage: meter levels follow the cap when there is one, the plain thresholds otherwise", async () => {
  const { capLevel } = await load("pages/usage-data.js");
  assert.equal(capLevel(null, 80), "unknown");
  assert.equal(capLevel(80, 80), "over");
  assert.equal(capLevel(70, 80), "warn");
  assert.equal(capLevel(50, 80), "ok");
  assert.equal(capLevel(95, null), "danger");
  assert.equal(capLevel(75, null), "warn");
  assert.equal(capLevel(10, null), "ok");
});

test("usage: plain windows stay only for engines without accounts; alerts pick account-aware texts", async () => {
  const { parseObservation, uncoveredSubscription, alertKey } = await load("pages/usage-data.js");
  const data = parseObservation(pooled);
  assert.deepEqual(uncoveredSubscription(data.subscription, data.accounts), []);
  const claudeOnly = data.accounts.filter((a) => a.engine === "claude");
  assert.deepEqual(uncoveredSubscription(data.subscription, claudeOnly).map((w) => w.instanceId), ["codex", "codex"]);
  assert.equal(uncoveredSubscription(data.subscription, []).length, 3);
  assert.deepEqual(data.alerts.map(alertKey), ["subscriptionAccount", "subscription", "accountApiBudget", "accountsAllOverCap"]);
});

test("usage: locale files carry the same keys and every key the page uses", () => {
  const es = readJson("locales/pages/usage.es.json");
  const en = readJson("locales/pages/usage.en.json");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  const base = readJson("locales/es.json");
  for (const key of usedKeys("pages/usage.js")) assert.ok(key in es || key in base, `missing key ${key}`);
  const dynamic = [
    ...["active", "backup", "overCap", "signedOut", "unknown"].map((k) => `usage.account.status.${k}`),
    ...["local", "biz", "default"].map((k) => `usage.account.origin.${k}`),
    ...["subscription", "api"].map((k) => `usage.account.kind.${k}`),
    ...["subscriptionAccount", "accountApiBudget", "accountsAllOverCap"].map((k) => `usage.alert.${k}`),
  ];
  for (const key of dynamic) assert.ok(key in es, `missing key ${key}`);
});
