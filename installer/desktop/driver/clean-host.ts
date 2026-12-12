// Live checks for plan step F6: the packaged app on a "clean" account, approximated on one
// machine. The app gets a fresh HOME (so no ~/.local/bin/mise, no shell profile, no mise data
// or cache), fresh XDG folders, PATH=/usr/bin:/bin and only the desktop session's variables:
// nothing of this checkout, its node_modules or its mise shims is reachable. It records what
// a person sees on first launch, and what starting an environment says when mise is missing.
// Results: artifacts/delivery-evidence/desktop-app/packaged/f6-clean-host.json, paths scrubbed.
//
//   FYSO_LIVE_APP         the packaged executable (the AppImage)
//   FYSO_LIVE_WORKSPACE   disposable workspace (a run folder f6-clean-<time> is made inside)
//   FYSO_LIVE_START       an existing, stopped project folder to try to start without mise
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { readRegistry } from "../src/registry/store.ts";
import { appLaunch, chromiumSandboxProof, evidence, exists, log, packagedApp, passEngineStep, required, row, scrubber, waitState } from "./helpers.ts";

assert.ok(packagedApp, "FYSO_LIVE_APP is required (see the header of driver/clean-host.ts)");
const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/clean-host.ts"));
const startFolder = await realpath(required("FYSO_LIVE_START", "driver/clean-host.ts"));
const runDir = join(workspace, `f6-clean-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const home = join(runDir, "person");
const desktop = ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "LANG"];
const env: Record<string, string> = { HOME: home, PATH: "/usr/bin:/bin", SHELL: "/bin/bash", FYSO_LANG: "es" };
for (const name of desktop) if (process.env[name]) env[name] = process.env[name]!;
const result: Record<string, unknown> = { startedAt: new Date().toISOString(), env: Object.keys(env).sort(), path: env.PATH };
const scrub = scrubber({ [runDir]: "<run>", [workspace]: "<spike-workspace>", [packagedApp]: "<appimage>" });
const failures: string[] = [];

async function check(name: string, body: () => Promise<unknown>): Promise<void> {
  try {
    result[name] = (await body()) ?? "ok";
    log(`PASS ${name}`);
  } catch (error) {
    result[name] = { failed: (error as Error).message };
    failures.push(name);
    log(`FAIL ${name}: ${(error as Error).message}`);
  }
}

await mkdir(join(home, "Downloads"), { recursive: true });
await mkdir(evidence, { recursive: true });
log(`run folder ${runDir}`);

await check("firstLaunch", async () => {
  const t0 = performance.now();
  const app = await electron.launch({ ...appLaunch([]), cwd: join(home, "Downloads"), env, timeout: 30_000 });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])", { timeout: 15_000 });
    const launchToEngineMs = Math.round(performance.now() - t0);
    await page.screenshot({ path: join(evidence, "f6-clean-first-launch-engines.png") });
    await passEngineStep(page);
    const launchToChoiceMs = Math.round(performance.now() - t0);
    await page.screenshot({ path: join(evidence, "f6-clean-first-launch.png") });
    const appEnv = await app.evaluate(({ app }) => ({ home: process.env.HOME, userData: app.getPath("userData") }));
    return {
      launchToEngineMs,
      launchToChoiceMs,
      listHidden: await page.locator("#list").isHidden(),
      chromiumSandbox: await chromiumSandboxProof(app.process().pid!),
      dataFolder: join(home, ".config", "Fyso"),
      dataFolderExists: await exists(join(home, ".config", "Fyso")),
      appEnv,
    };
  } finally {
    await app.close();
  }
});

await check("startWithoutMise", async () => {
  // A registry entry the person already has (reconciled from install.py's projects.txt), and no mise anywhere.
  const state = join(runDir, "state");
  await mkdir(join(state, "fyso"), { recursive: true });
  await writeFile(join(state, "fyso", "projects.txt"), `${startFolder}\n`);
  assert.equal(await exists(join(home, ".local", "bin", "mise")), false);
  const app = await electron.launch({ ...appLaunch([]), cwd: join(home, "Downloads"), env: { ...env, XDG_STATE_HOME: state }, timeout: 30_000 });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('#list[data-ready="true"] article.environment', { timeout: 15_000 });
    const environment = (await readRegistry(join(home, ".config", "Fyso"))).environments[0]!;
    await row(page, environment.id).locator('button[data-action="start"]').click();
    const waited = await waitState(page, environment.id, "failed", 30_000).catch((error: Error) => ({ error: error.message }));
    const hint = await row(page, environment.id).locator(".hint").textContent();
    await page.screenshot({ path: join(evidence, "f6-clean-no-mise.png") });
    assert.match(hint ?? "", /No se encontró mise/);
    const desktopLog = await readFile(join(startFolder, ".data", "logs", "desktop.log"), "utf8").catch(() => "");
    return { waited, hint, logTail: desktopLog.trim().split("\n").slice(-2) };
  } finally {
    await app.close();
  }
});

result.finishedAt = new Date().toISOString();
result.failures = failures;
await writeFile(join(evidence, "f6-clean-host.json"), JSON.stringify(scrub(result), null, 2) + "\n");
log(failures.length ? `FAILED: ${failures.join(", ")}` : "all checks passed");
process.exitCode = failures.length ? 1 : 0;
