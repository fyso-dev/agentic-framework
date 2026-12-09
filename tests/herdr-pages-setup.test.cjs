// Puesta a punto: pure logic of the native screen (installer/herdr/mods/fyso/pages/setup-data.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const modDir = path.join(__dirname, "..", "installer", "herdr", "mods", "fyso");
const load = () => import(pathToFileURL(path.join(modDir, "pages", "setup-data.js")).href);

const check = (over = {}) => ({
  checkedAt: "2026-12-07T10:00:00Z",
  engines: [{ id: "claude", label: "Claude", kind: "subscription", ok: true }, { id: "pi", label: "pi", kind: "subscription", ok: false, fixHint: "pi auth login openai-codex" }],
  bots: { count: 6, pending: 2, ok: false }, dagu: { ok: true, botsConnected: 6 }, ...over,
});
const ext = { id: "langfuse", secrets: [{ name: "PK", required: true, set: false }, { name: "URL", required: false, set: false }], setup: { title: "Langfuse" }, workflows: [] };

test("steps follow the panel: engines failed, bots pending, git from the snapshot, extensions from the check", async () => {
  const { deriveSteps } = await load();
  const model = deriveSteps({ checkPhase: "ok", check: check({ extensions: [{ id: "langfuse", state: "pending" }] }), snapshotPhase: "ok", extensions: [ext, { id: "plain", secrets: [] }] });
  assert.deepEqual(model.steps.map((s) => [s.id, s.state]), [["engines", "failed"], ["bots", "pending"], ["dagu", "done"], ["git", "done"], ["ext:langfuse", "pending"]]);
  assert.equal(model.done, 2);
  assert.equal(model.total, 5);
  assert.equal(model.pending, 3);
  assert.equal(model.anyFailed, true);
});

test("first run has no data; a failed check without output fails engines and dagu", async () => {
  const { deriveSteps } = await load();
  assert.equal(deriveSteps({}).noData, true);
  const failed = deriveSteps({ checkPhase: "failed", snapshotPhase: "ok" });
  assert.deepEqual(failed.steps.map((s) => s.state), ["failed", "failed", "failed", "done"]);
  assert.equal(failed.noData, false);
  assert.equal(deriveSteps({ loaded: false }).steps[0].state, "loading");
  assert.equal(deriveSteps({ checkPhase: "running", check: check() }).steps[2].state, "checking");
});

test("run phases and outputs", async () => {
  const { runPhase, checkOf, parseOutput } = await load();
  assert.equal(runPhase(null), "never");
  assert.equal(runPhase({ status: "queued" }), "running");
  assert.equal(runPhase({ status: "succeeded" }), "ok");
  assert.equal(runPhase({ status: "aborted" }), "failed");
  assert.deepEqual(checkOf({ check: JSON.stringify(check()) }).bots, { count: 6, pending: 2, ok: false });
  assert.equal(checkOf({ check: "nope" }), undefined);
  assert.equal(parseOutput("plain"), "plain");
});

test("login hints only from the allow-list", async () => {
  const { hintArgv } = await load();
  assert.deepEqual(hintArgv("claude /login"), ["mise", "exec", "--", "claude", "/login"]);
  assert.deepEqual(hintArgv("mise run engine:pi"), ["mise", "run", "engine:pi"]);
  assert.equal(hintArgv("rm -rf /"), null);
  assert.equal(hintArgv(undefined), null);
});

test("the fix is offered only for the project's signed-in engine", async () => {
  const { fixEngine } = await load();
  const engines = check().engines;
  assert.equal(fixEngine("claude", engines).id, "claude");
  assert.equal(fixEngine("pi", engines), null);
  assert.equal(fixEngine("other", engines), null);
  assert.equal(fixEngine(null, engines), null);
});

test("fix parameters carry the step and a base64 UTF-8 context", async () => {
  const { fixParams, base64Utf8 } = await load();
  for (const sample of ["", "a", "ab", "abc", "Puesta a punto ñ € 😀"]) {
    assert.equal(base64Utf8(sample), Buffer.from(sample, "utf8").toString("base64"));
  }
  const params = fixParams({ id: "dagu", title: "T", detail: "d", check: "x".repeat(9000) }, "claude");
  assert.equal(params.STEP, "dagu");
  assert.equal(params.ENGINE, "claude");
  const context = JSON.parse(Buffer.from(params.CONTEXT_B64, "base64").toString("utf8"));
  assert.equal(context.check.length, 8001);
});

test("log lines, report and publish outputs", async () => {
  const { logLines, fixReport, publishResult, reportText, snapshotResult } = await load();
  assert.deepEqual(logLines("a\n\n  \nb\nc", 2), ["b", "c"]);
  const out = fixReport({ report: JSON.stringify({ report: { title: "T", body: "B" }, url: "https://github.com/x", publishable: true, truncated: false, reason: null }) });
  assert.equal(out.report.title, "T");
  assert.equal(out.publishable, true);
  assert.equal(fixReport({ report: JSON.stringify({ report: null }) }).report, null);
  assert.equal(fixReport({}).report, null);
  assert.equal(reportText({ title: "T", body: "B" }), "# T\n\nB");
  assert.deepEqual(publishResult({ result: JSON.stringify({ kind: "published", url: "https://u" }) }), { kind: "published", url: "https://u" });
  assert.equal(publishResult({ result: "{}" }), undefined);
  assert.deepEqual(snapshotResult("committed abc123"), { sha: "abc123" });
  assert.deepEqual(snapshotResult("nothing to commit"), { sha: null });
});

test("extension secrets: empty keeps the value, examples are dropped, outcomes map to messages", async () => {
  const { secretValues, secretsOutcome, missingSecret, safeUrl, hostOf } = await load();
  assert.deepEqual(secretValues(ext.secrets, { PK: " pk-lf-1 ", URL: "" }), { PK: "pk-lf-1" });
  assert.deepEqual(secretValues(ext.secrets, { PK: "pk-lf-…", URL: "<url>" }), {});
  assert.equal(missingSecret(ext), true);
  assert.deepEqual(secretsOutcome({ status: 200, json: { check: "ok", missing: [] } }), { key: "ready", failed: false });
  assert.deepEqual(secretsOutcome({ status: 200, json: { check: "failed" } }), { key: "checkFailed", failed: true });
  assert.deepEqual(secretsOutcome({ status: 200, json: { missing: ["PK"] } }), { key: "stillMissing", failed: true });
  assert.deepEqual(secretsOutcome({ status: 200, json: {} }), { key: "saved", failed: false });
  assert.deepEqual(secretsOutcome({ status: 409, json: { error: "busy" } }), { key: "busy", failed: true });
  assert.deepEqual(secretsOutcome({ status: 500, json: { error: "weird" } }), { key: "saveFailed", failed: true });
  assert.deepEqual(secretsOutcome({ status: 0 }), { key: "unavailable", failed: true });
  assert.equal(safeUrl("http://x"), null);
  assert.equal(hostOf("https://cloud.langfuse.com/keys"), "cloud.langfuse.com");
});

test("locales: same keys in es and en", () => {
  const read = (lang) => JSON.parse(fs.readFileSync(path.join(modDir, "locales", "pages", `setup.${lang}.json`), "utf8"));
  assert.deepEqual(Object.keys(read("es")).sort(), Object.keys(read("en")).sort());
});
