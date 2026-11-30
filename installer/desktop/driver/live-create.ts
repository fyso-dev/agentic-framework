// A local environment created end to end from the packaged app on a machine with no coding
// engine signed in (a CI runner): the install workflow generates, starts and checks the
// project, and doctor's only failures must be the missing engine sign-in. The app then
// leaves a stopped partial install to resume after signing in. Used on macOS and on Windows
// (inside WSL2) by .github/workflows/desktop.yml; it runs on any system whose preflight passes.
//
//   FYSO_LIVE_APP      the packaged executable
//   FYSO_SMOKE_DIR     an empty folder for this run's app data and evidence
//   FYSO_LIVE_PORT     the port block to ask for (a multiple of 10)
//
// The project goes to ~/Fyso (the form's default, inside WSL on Windows: a native folder dialog
// is not driven), from FYSO_SOURCE/FYSO_REF when set. Evidence: <FYSO_SMOKE_DIR>/evidence/create.json and .png.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { readPending } from "../src/create/pending.ts";
import { readRegistry } from "../src/registry/store.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see the header of driver/live-create.ts)`);
  return value;
}

const executablePath = required("FYSO_LIVE_APP");
const dir = required("FYSO_SMOKE_DIR");
const port = required("FYSO_LIVE_PORT");
const evidence = join(dir, "evidence");
const home = join(dir, "create-home");
await mkdir(evidence, { recursive: true });
const env: Record<string, string> = { ...(process.env as Record<string, string>), FYSO_HOME: home, FYSO_LANG: "en" };
delete env.ELECTRON_RUN_AS_NODE;

const result: Record<string, unknown> = { platform: process.platform, arch: process.arch };
const app = await electron.launch({ executablePath, args: [], env, chromiumSandbox: true, timeout: 60_000 });
try {
  const page = await app.firstWindow();
  await page.waitForSelector("#new-view:not([hidden]) #new-choice:not([hidden])", { timeout: 30_000 });
  await page.click("#choose-local");
  await page.waitForSelector('#create-local[data-create="form"]', { timeout: 5000 });
  await page.fill('input[name="name"]', "CI Create");
  await page.check('input[name="engine"][value="claude"]');
  await page.fill('input[name="admin"]', "admin");
  await page.fill('input[name="password"]', "una clave de prueba larga");
  await page.fill('input[name="port"]', port);
  const t0 = performance.now();
  await page.click("#create-submit");
  const stages: { stage: string; atS: number }[] = [];
  let seenRunning = false;
  for (;;) {
    const state = await page.getAttribute("#create-local", "data-create");
    const stage = await page.locator("#create-stages li.now").getAttribute("data-stage", { timeout: 1000 }).catch(() => null);
    const atS = Math.round((performance.now() - t0) / 1000);
    if (stage && stages.at(-1)?.stage !== stage) {
      stages.push({ stage, atS });
      console.log(`stage ${stage} at ${atS} s`);
    }
    seenRunning ||= state === "running";
    if (state !== "running" && (seenRunning || atS > 10)) {
      result.final = state;
      break;
    }
    assert.ok(atS < 50 * 60, "the create still runs after 50 minutes");
    await new Promise((r) => setTimeout(r, 1000));
  }
  result.stages = stages;
  result.seconds = Math.round((performance.now() - t0) / 1000);
  await page.screenshot({ path: join(evidence, "create.png") });
  result.view = (await page.locator("#create-local").innerText()).split("\n").filter(Boolean).slice(0, 40);
  const pending = await readPending(home);
  result.pending = pending && { outcome: pending.outcome, phase: pending.phase, failedStep: pending.failedStep, checks: pending.checks ?? [] };
  result.registered = (await readRegistry(home)).environments.length;
  const logs = join(home, "logs");
  const newest = (await readdir(logs).catch(() => [] as string[])).filter((f) => f.startsWith("create-")).sort().at(-1);
  const log = pending?.log ?? (newest ? join(logs, newest) : null);
  if (log) result.logTail = (await readFile(log, "utf8").catch(() => "")).split("\n").slice(-60);
  // Expected on a machine with no signed-in engine: everything up to doctor worked, and doctor
  // failed only on the engine sign-in.
  assert.equal(result.final, "partial", `the create ended as ${String(result.final)}`);
  assert.ok(pending, "no partial install was recorded");
  assert.equal(pending.phase, "doctor", `it stopped before doctor, at ${pending.phase}`);
  const checks = pending.checks ?? [];
  assert.ok(checks.length > 0, "doctor reported no failed check");
  assert.deepEqual(checks.filter((c) => !/signed in/.test(c)), [], "doctor failed on something other than the engine sign-in");
  assert.equal(result.registered, 0, "a partial install was registered");
} finally {
  await writeFile(join(evidence, "create.json"), JSON.stringify(result, null, 2) + "\n");
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await app.close().catch(() => {});
}
console.log(`create: ${String(result.final)} after ${String(result.seconds)} s, doctor checks ${JSON.stringify((result.pending as { checks?: unknown } | null)?.checks)}`);
