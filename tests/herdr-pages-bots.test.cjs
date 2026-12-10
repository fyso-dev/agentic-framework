const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const load = () => import(pathToFileURL(path.join(__dirname, "../installer/herdr/mods/fyso/pages/bots-data.js")).href);

test("base64 of UTF-8 text matches Buffer", async () => {
  const { base64Utf8, byteLength } = await load();
  for (const text of ["", "a", "ab", "abc", "Añ€😀 línea\nnueva"]) {
    assert.equal(base64Utf8(text), Buffer.from(text).toString("base64"));
    assert.equal(byteLength(text), Buffer.byteLength(text));
  }
});

const live = [
  { id: "1", name: "Builder", section: "", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" }, busy: true },
  { id: "2", name: "MausBot", chiefOfStaff: true, section: "", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } },
  { id: "3", name: "Soporte", section: "Ventas", title: "Atención", activity: "waiting-on-you" },
  { id: "4", name: "Dup", section: "A" }, { id: "5", name: "Dup", section: "B" },
];

test("roster puts the chief first and groups by department", async () => {
  const { botRoster, groupByTeam, liveState, stateCounts, filterRows, versionStatus } = await load();
  const rows = botRoster(live);
  assert.equal(rows[0].name, "MausBot");
  assert.equal(rows.find((r) => r.id === "5").ambiguous, true);
  assert.deepEqual(groupByTeam(rows).map((g) => g.team), ["", "Ventas", "A", "B"]);
  assert.equal(liveState(rows[1].live), "working");
  assert.equal(stateCounts(rows).blocked, 1);
  assert.equal(filterRows(rows, { query: "atenci" }).length, 1);
  assert.equal(filterRows(rows, { team: "Ventas" })[0].name, "Soporte");
  assert.equal(filterRows(rows, { engine: "claude" }).length, 2);
  const inventory = { commit: "x", bots: [{ name: "Builder", team: "", project: true, snapshot: true }, { name: "Soporte", team: "Ventas", project: false, snapshot: true }] };
  assert.equal(versionStatus(rows.find((r) => r.name === "Builder"), inventory), "project");
  assert.equal(versionStatus(rows.find((r) => r.name === "Soporte"), inventory), "snapshot");
  assert.equal(versionStatus(rows.find((r) => r.id === "4"), inventory), "unknown");
  assert.equal(versionStatus(rows[0], inventory), "chief");
});

test("locks follow the script's guardTarget", async () => {
  const { botRoster, lockOf } = await load();
  const rows = botRoster([...live, { id: "6", name: "Bot Architect" }]);
  const by = (name) => rows.find((r) => r.name === name);
  assert.equal(lockOf(by("Bot Architect"), "update"), "architect");
  assert.equal(lockOf(by("MausBot"), "delete"), "protected");
  assert.equal(lockOf(by("MausBot"), "update"), null);
  assert.equal(lockOf(by("Builder"), "delete"), "protected");
  assert.equal(lockOf(by("Soporte"), "delete"), "busy");
  assert.equal(lockOf(by("Soporte"), "update"), null);
  assert.equal(lockOf(rows.find((r) => r.id === "4"), "update"), "ambiguous");
});

test("the plan patch holds only allowed fields and, on update, only what changed", async () => {
  const { buildPatch, nativeBot } = await load();
  const original = nativeBot({ name: "Run Operator", title: "Watches", model: "claude/claude-haiku-4-5", approval: "ask", soul: "Do it.", team: "Ops" });
  const form = { name: "Run Operator", title: "Watches", model: "claude/claude-haiku-4-5", approval: "ask", soul: "Do it.", team: "Ops", uses: false, scope: undefined, scopeChanged: false };
  assert.deepEqual(buildPatch(form, original), {});
  assert.deepEqual(buildPatch({ ...form, approval: "full", soul: "New.", uses: true, scopeChanged: true, scope: { allow: ["native:*"] } }, original),
    { approval: "full", soul: "New.", cwd: "${FYSO_ROOT}", tools: { allow: ["native:*"] } });
  assert.deepEqual(buildPatch({ ...form, name: "Run Op", team: "Ventas" }, original), { name: "Run Op", team: "Ventas" });
  const create = buildPatch({ name: " Soporte ", title: "", model: "claude/m", approval: "ask", soul: "Hola", team: "", uses: true, scopeChanged: false }, null);
  assert.deepEqual(create, { name: "Soporte", model: "claude/m", approval: "ask", soul: "Hola", cwd: "${FYSO_ROOT}" });
  const allowed = new Set(["name", "title", "description", "model", "soul", "approval", "computer", "cwd", "tools", "team"]);
  assert.ok(Object.keys(buildPatch({ ...form, name: "X", approval: "full" }, original)).every((k) => allowed.has(k)));
});

test("form validation with the script's rules", async () => {
  const { validateForm, botRoster, SOUL_MAX_BYTES } = await load();
  const roster = botRoster(live);
  const ok = { name: "Nuevo", model: "claude/m", soul: "x", team: "" };
  const run = (form, extra = {}) => validateForm({ ...ok, ...form }, { roster, selfId: null, creating: true, ...extra });
  assert.deepEqual(run({}), {});
  assert.equal(run({ name: "builder" }).name, "edit.errNameDup");
  assert.equal(run({ name: " " }).name, "edit.errNameRequired");
  assert.equal(run({ name: "-x" }).name, "edit.errNameInvalid");
  assert.equal(run({ model: "nomodel" }).model, "edit.errModel");
  assert.equal(run({ soul: "" }).soul, "edit.errSoulRequired");
  assert.equal(run({ soul: "x".repeat(SOUL_MAX_BYTES + 1) }).soul, "edit.errSoulLong");
  const original = { name: "Soporte", team: "Ventas", soul: { kind: "inline", text: "a" } };
  assert.equal(validateForm({ ...ok, name: "Soporte", team: "" }, { roster, selfId: "3", creating: false, original }).team, "edit.teamLeave");
  assert.equal(validateForm({ ...ok, name: "Otro", team: "Ventas", chief: false }, { roster, selfId: "1", creating: false, original: { ...original, name: "Builder" } }).name, "edit.errProtectedRename");
});

test("connector scope, native entry, activity and plan helpers", async () => {
  const { accessFor, selectServer, scopeServers, nativeBot, botActivity, planMarker } = await load();
  assert.equal(accessFor({ allow: ["native:*", "mcp:dagu:*"] }, "dagu"), "all");
  assert.equal(accessFor(selectServer({ allow: ["mcp:dagu:*"] }, "dagu", false), "dagu"), "none");
  assert.deepEqual(scopeServers({ allow: ["mcp:dagu:*"], deny: ["mcp:gmail:*"] }).sort(), ["dagu", "gmail"]);
  const entry = nativeBot({ name: "A", model: "claude/m", soul: { file: "${FYSO_ROOT}/x.md" }, cwd: "${FYSO_ROOT}", approval: "full" });
  assert.equal(entry.soul.kind, "file");
  assert.equal(entry.usesWorkflows, true);
  assert.equal(entry.engine, "claude");
  const data = { traces: [{ bots: [{ name: "Builder" }], tools: 3, errors: 1 }], usage: { groups: [{ bot: "Builder", apiReportedUsd: 1.5 }] } };
  assert.deepEqual(botActivity(data, { name: "Builder" }), { conversations: 1, tools: 3, failed: 1, usd: 1.5 });
  assert.equal(botActivity(null, { name: "x" }), null);
  assert.equal(planMarker("bot A: create"), "+");
});

test("the screen reads no team.yaml: only the architect workflow and the roster", () => {
  const dir = path.join(__dirname, "../installer/herdr/mods/fyso/pages");
  const source = ["bots.js", "bots-edit.js", "bots-data.js"].map((f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\/\/.*$/gm, "")).join("\n");
  assert.ok(!/team\.yaml|parseYaml|readTeam|TEAM_B64|fyso-bots-plan|fyso-bots-apply/.test(source));
  assert.ok(/fyso-bot-architect/.test(source) && /OP: "plan"/.test(source) && /OP: "apply"/.test(source) && /OP: "read"/.test(source));
});

test("page locale files have the same keys in es and en", () => {
  const dir = path.join(__dirname, "../installer/herdr/mods/fyso/locales/pages");
  const es = JSON.parse(fs.readFileSync(path.join(dir, "bots.es.json"), "utf8"));
  const en = JSON.parse(fs.readFileSync(path.join(dir, "bots.en.json"), "utf8"));
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
});
