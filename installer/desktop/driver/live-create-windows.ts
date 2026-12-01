// A local environment created end to end on Windows from the installed app, natively (no WSL):
// the app's form runs the framework owner's scripts and the project's own `up` and `doctor`
// (doctor checks no engine sign-in on Windows, so the create must finish). Then the
// authenticated panel through the gateway, and from the list: Stop, Start, Stop. The whole time,
// no window of the environment may show (windows-watch.ts, compared with the desktop before the
// app started); one that does is closed as a person would, recording what that stopped. Used by
// .github/workflows/desktop.yml on windows-2025 (x64).
//
//   FYSO_LIVE_APP      the installed fyso.exe
//   FYSO_SMOKE_DIR     an empty folder for this run's app data and evidence
//   FYSO_LIVE_PORT     the port block to ask for (a multiple of 10)
//
// The project goes to %USERPROFILE%\Fyso (the form's default; a native folder dialog is not
// driven) from the template revision the app pins (create/native-install.ts). Evidence:
// <FYSO_SMOKE_DIR>/evidence/create-windows.json and .png files.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { readPending } from "../src/create/pending.ts";
import { askSupervisor } from "../src/environments/windows-native.ts";
import { readRegistry } from "../src/registry/store.ts";
import { panelBehindLogin, row, sleep, waitState } from "./helpers.ts";
import { fromEnvironment, visibleWindows, watchWindows, type ShownWindow } from "./windows-watch.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see the header of driver/live-create-windows.ts)`);
  return value;
}

const executablePath = required("FYSO_LIVE_APP");
const dir = required("FYSO_SMOKE_DIR");
const port = required("FYSO_LIVE_PORT");
const evidence = join(dir, "evidence");
const home = join(dir, "create-home");
const PASSWORD = "una clave de prueba larga";
const ADMIN = "ana";
await mkdir(evidence, { recursive: true });
const env: Record<string, string> = { ...(process.env as Record<string, string>), FYSO_HOME: home, FYSO_LANG: "es" };
delete env.ELECTRON_RUN_AS_NODE;
// The app must generate from the revision it pins, as for a person.
delete env.FYSO_SOURCE;
delete env.FYSO_REF;

const result: Record<string, unknown> = { platform: process.platform, arch: process.arch };
const save = () => writeFile(join(evidence, "create-windows.json"), JSON.stringify(result, null, 2) + "\n");

// The desktop before the app starts: what is there already (the WSL step's window, Explorer) is not the environment's.
const DRIVER_START = new Date();
const baseline = await visibleWindows();
// An empty desktop means the enumeration itself failed (Explorer always has a window): no vacuous pass.
assert.ok(baseline.length > 0, "no visible window enumerated on the desktop");
result.windowsBefore = baseline.map((w) => `${w.process}: ${w.title}`);
const watch = watchWindows(baseline);
const shownNow = async (): Promise<ShownWindow[]> => {
  const before = new Set(baseline.map((w) => `${w.process}|${w.className}|${w.title}`));
  return (await visibleWindows()).filter((w) => !before.has(`${w.process}|${w.className}|${w.title}`) && fromEnvironment(w));
};

/** The environment's processes as its supervisor reports them: name -> status (restarts). */
async function supervisorStates(folder: string): Promise<Record<string, string> | string> {
  const asked = await askSupervisor(folder, "/processes", 5000);
  if (asked.kind !== "json") return asked.kind;
  const data = (asked.body as { data?: { name: string; status: string; restarts?: number; is_ready?: string }[] }).data ?? [];
  return Object.fromEntries(data.map((p) => [p.name, `${p.status}${p.is_ready && p.is_ready !== "-" ? ` ${p.is_ready}` : ""}${p.restarts ? ` (${p.restarts} restarts)` : ""}`]));
}

/** Which of the environment's programs are running, by name (pids). */
async function running(): Promise<Record<string, number>> {
  const script = "Get-Process caddy,dagu,process-compose,tinyauth,node,mise,powershell,WindowsTerminal,OpenConsole -ErrorAction SilentlyContinue | Group-Object ProcessName | ForEach-Object { \"$($_.Name)=$($_.Count)\" }; exit 0";
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
  return Object.fromEntries(stdout.split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.split("=")[0]!, Number(l.split("=")[1])]));
}

/**
 * A person who sees the environment's console tabs closes them. Measure what that does: the
 * supervisor's processes, the programs running and the signed-in panel before, then the tabs'
 * close, then the same 15 seconds later. Closing a Windows Terminal tab ends its console host
 * (OpenConsole), which sends the programs attached to it CTRL_CLOSE_EVENT; that is what this does,
 * to the hosts started since the driver began. Never the whole window: the runner's own agent is
 * a tab of the same Windows Terminal (closing it ended run 46642610000).
 */
async function closeEnvironmentWindows(environment: { folder: string; port: number }, shown: ShownWindow[], panel: () => Promise<unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { windows: shown.map((w) => `${w.process} [${w.className}]: ${w.title}`) };
  out.before = { supervisor: await supervisorStates(environment.folder), running: await running(), panel: await panel().catch((e: Error) => e.message) };
  const since = DRIVER_START.toISOString();
  const close = `$since = [DateTime]::Parse('${since}').ToLocalTime(); Get-CimInstance Win32_Process -Filter \"Name='OpenConsole.exe'\" | Where-Object { $_.CreationDate -gt $since } | ForEach-Object { \"ended console host $($_.ProcessId) (parent $($_.ParentProcessId))\"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; exit 0`;
  out.close = (await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", close], { windowsHide: true })).stdout.split(/\r?\n/).filter(Boolean);
  await sleep(15_000);
  out.after = { supervisor: await supervisorStates(environment.folder), running: await running(), panel: await panel().catch((e: Error) => e.message), windows: (await shownNow()).map((w) => `${w.process}: ${w.title}`) };
  return out;
}

/**
 * Quit the app and wait for its process, not its output: a stack it started inherits the app's
 * stdout (Windows passes inheritable handles to children), so Playwright's close() would wait
 * for that pipe as long as the stack runs. The app alone is killed if it does not exit.
 */
async function quit(app: ElectronApplication): Promise<void> {
  const child = app.process();
  const exited = child.exitCode !== null ? Promise.resolve() : new Promise<void>((r) => child.once("exit", () => r()));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  const ok = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 20_000))]);
  if (!ok && child.pid) await promisify(execFile)("taskkill.exe", ["/PID", String(child.pid), "/F"], { windowsHide: true }).catch(() => {});
  result.quitCleanly = { ...(result.quitCleanly as object), [String(child.pid)]: ok };
}

/** Every process with its parent and command line, and the project's own logs: where a step hangs. */
async function diagnose(): Promise<void> {
  const script = "Get-CimInstance Win32_Process | Sort-Object ProcessId | ForEach-Object { \"$($_.ProcessId) <- $($_.ParentProcessId) $($_.Name): $($_.CommandLine)\" }";
  result.processes = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, maxBuffer: 16 << 20 })
    .then(({ stdout }) => stdout.split(/\r?\n/).filter((l) => /node|mise|powershell|process-compose|caddy|dagu|tinyauth|git|curl|fyso/i.test(l)))
    .catch((e: Error) => [`error: ${e.message}`]);
  const projects = join(process.env.USERPROFILE ?? "", "Fyso");
  const logs: Record<string, string[]> = {};
  for (const project of await readdir(projects).catch(() => [] as string[])) {
    for (const sub of ["logs", "windows-supervisor"]) {
      const folder = join(projects, project, ".data", sub);
      for (const file of await readdir(folder).catch(() => [] as string[])) {
        if (/token|stack\.yaml/i.test(file)) continue; // credentials
        logs[`${project}/${sub}/${file}`] = (await readFile(join(folder, file), "utf8").catch(() => "")).split("\n").slice(-60);
      }
    }
  }
  result.projectLogs = logs;
}

/**
 * After a failed start: the supervisor launch replayed inside the project's environment (does the
 * executable exist, does FYSO_ROOT, what does spawn say), then `mise run up` outside the app.
 */
async function probeStart(log: string): Promise<void> {
  const text = await readFile(log, "utf8").catch(() => "");
  const mise = /\[start\] \$ (.+?mise\.exe) run up/.exec(text)?.[1];
  const folder = join(process.env.USERPROFILE ?? "", "Fyso", "ci-windows");
  if (!mise) return;
  const exec = promisify(execFile);
  const env = { ...process.env, MISE_SOPS_ROPS: "false", MISE_YES: "1", Path: `${join(mise, "..")};${process.env.SystemRoot}\\System32;${process.env.PATH ?? process.env.Path ?? ""}` };
  const replay = `
    const fs = require("fs"), cp = require("child_process"), path = require("path");
    const exe = cp.execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Command process-compose.exe -CommandType Application | Select-Object -First 1).Source"], { encoding: "utf8" }).trim();
    const root = process.env.FYSO_ROOT;
    const dir = path.dirname(exe);
    console.log(JSON.stringify({ exe, root, rootExists: !!root && fs.existsSync(root), lstat: (() => { try { const s = fs.lstatSync(exe); return { size: s.size, link: s.isSymbolicLink() }; } catch (e) { return e.code; } })(), real: (() => { try { return fs.realpathSync(exe); } catch (e) { return e.code; } })() }));
    console.log(cp.execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-ChildItem -Force -LiteralPath '" + dir + "' | ForEach-Object { $_.Name + ' ' + $_.Length + ' ' + $_.LinkType + ' ' + ($_.Target -join ',') + ' ' + $_.Attributes }; Get-Item -Force -LiteralPath '" + dir + "' | ForEach-Object { 'DIR ' + $_.LinkType + ' ' + ($_.Target -join ',') }"], { encoding: "utf8" }));
    const tries = { plain: {}, cwd: { cwd: root }, env: { env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } }, detached: { detached: true }, all: { cwd: root, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH }, detached: true, windowsHide: true } };
    for (const [name, o] of Object.entries(tries)) {
      try { console.log(name, "ok", cp.execFileSync(exe, ["version"], { ...o, encoding: "utf8", timeout: 20000 }).trim().split("\\n")[0]); }
      catch (e) { console.log(name, "error", e.code, e.message.split("\\n")[0]); }
    }`;
  const runIt = (args: string[]) =>
    exec(mise, args, { cwd: folder, env, windowsHide: true, timeout: 5 * 60_000, maxBuffer: 16 << 20 }).then(
      ({ stdout, stderr }) => `${stdout}\n${stderr}`,
      (e: { stdout?: string; stderr?: string; message: string }) => `${e.message}\n${e.stdout ?? ""}\n${e.stderr ?? ""}`,
    );
  result.startReplay = (await runIt(["exec", "--", "node", "-e", replay])).split(/\r?\n/).filter(Boolean).slice(-30);
  result.upOutsideApp = (await runIt(["run", "up"])).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).filter(Boolean).slice(-40);
  await runIt(["run", "down"]);
}

/** Follow the create view to its end, noting when each stage starts and what the window says. */
async function follow(page: Page, t0: number): Promise<void> {
  const stages: { stage: string; atS: number }[] = [];
  result.stages = stages;
  let seenRunning = false;
  let windowsSeen = false;
  for (;;) {
    const state = await page.getAttribute("#create-local", "data-create");
    const stage = await page.locator("#create-stages li.now").getAttribute("data-stage", { timeout: 1000 }).catch(() => null);
    const atS = Math.round((performance.now() - t0) / 1000);
    if (stage && stages.at(-1)?.stage !== stage) {
      stages.push({ stage, atS });
      console.log(`stage ${stage} at ${atS} s`);
      watch.mark(`create: ${stage}`);
      if (stage === "checking" && !windowsSeen) {
        windowsSeen = true;
        result.windowsWhileRunning = (await shownNow().catch(() => [])).map((w) => `${w.process}: ${w.title}`);
        await page.screenshot({ path: join(evidence, "create-windows-running.png") });
      }
    }
    seenRunning ||= state === "running";
    if (state !== "running" && (seenRunning || atS > 10)) {
      result.final = state;
      result.seconds = atS;
      return;
    }
    const starting = stages.find((s) => s.stage === "starting");
    // Before the app's own limit on `up` (15 minutes) stops what hangs, so it can still be seen.
    if (state === "running" && starting && atS - starting.atS > 12 * 60) {
      await diagnose();
      await page.screenshot({ path: join(evidence, "create-windows-stuck.png") });
      result.final = "stuck";
      result.seconds = atS;
      return;
    }
    assert.ok(atS < 100 * 60, "the create still runs after 100 minutes");
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const app = await launchApp();
function launchApp(): Promise<ElectronApplication> {
  return electron.launch({ executablePath, args: [], env, chromiumSandbox: true, timeout: 60_000 });
}
try {
  const page = await app.firstWindow();
  // The same choice as elsewhere (Fyso Business too, natively since D99's Biz support), then the
  // local form with the two Windows notices.
  await page.waitForSelector("#new-view:not([hidden]) #new-choice:not([hidden])", { timeout: 30_000 });
  result.choiceOffered = await page.locator("#choose-biz").isVisible();
  await page.click("#choose-local");
  await page.waitForSelector('#create-local[data-create="form"]:not([hidden])', { timeout: 5000 });
  result.notice = (await page.locator("#create-windows").innerText()).split("\n").filter(Boolean);
  await page.screenshot({ path: join(evidence, "create-windows-form.png") });
  await page.fill('input[name="name"]', "CI Windows");
  await page.check('input[name="engine"][value="claude"]');
  await page.fill('input[name="admin"]', ADMIN);
  await page.fill('input[name="password"]', PASSWORD);
  await page.fill('input[name="port"]', port);
  const t0 = performance.now();
  await page.click("#create-submit");
  await follow(page, t0);
  await page.screenshot({ path: join(evidence, "create-windows-end.png") });
  result.view = (await page.locator("#create-local").innerText()).split("\n").filter(Boolean).slice(0, 40);
  const pending = await readPending(home);
  result.pending = pending && { outcome: pending.outcome, phase: pending.phase, failedStep: pending.failedStep, checks: pending.checks ?? [] };
  const logs = join(home, "logs");
  const newest = (await readdir(logs).catch(() => [] as string[])).filter((f) => f.startsWith("create-")).sort().at(-1);
  const log = pending?.log ?? (newest ? join(logs, newest) : null);
  if (log) result.logTail = (await readFile(log, "utf8").catch(() => "")).split("\n").slice(-80);
  // The whole create log and the project's own logs (a test password only), for diagnosis.
  if (log) await cp(log, join(evidence, "create.log")).catch(() => {});
  const project = join(process.env.USERPROFILE ?? "", "Fyso", "ci-windows", ".data", "logs");
  await cp(project, join(evidence, "project-logs"), { recursive: true }).catch(() => {});
  if (result.final !== "done" && !result.processes) await diagnose();
  if (result.final !== "done" && log) await probeStart(log).catch((e: Error) => (result.startReplay = [`error: ${e.message}`]));
  assert.equal(result.final, "done", `the create ended as ${String(result.final)}`);
  assert.equal(result.choiceOffered, true, "Windows did not offer the Fyso Business choice");
} finally {
  await save();
  await quit(app);
}

// The environment the create registered, natively: the panel behind its login, then the list.
const [environment] = (await readRegistry(home)).environments;
assert.ok(environment, "nothing was registered");
assert.equal(environment.distribution, undefined, "registered inside WSL");
const list: Record<string, unknown> = { folder: environment.folder, port: environment.port };
result.list = list;
const listed = await launchApp();
try {
  const page = await listed.firstWindow({ timeout: 60_000 });
  await page.waitForSelector(`#list[data-ready="true"] article[data-env-id="${environment.id}"]`, { timeout: 30_000 });
  // The create's own `up` left it running.
  list.afterCreate = await waitState(page, environment.id, "running", 60_000);
  list.panel = await panelBehindLogin(environment, PASSWORD);
  await page.screenshot({ path: join(evidence, "list-windows-running.png") });
  await row(page, environment.id).locator('button[data-action="stop"]').click();
  list.stop = await waitState(page, environment.id, "stopped", 3 * 60_000);
  await row(page, environment.id).locator('button[data-action="start"]').click();
  list.start = await waitState(page, environment.id, "running", 5 * 60_000);
  list.panelAgain = await panelBehindLogin(environment, PASSWORD);
  watch.mark("list: running after Start");
  await watch.sample();
  const shown = await shownNow();
  list.windowsWhileRunning = shown.map((w) => `${w.process} [${w.className}]: ${w.title}`);
  if (shown.length) {
    await page.screenshot({ path: join(evidence, "list-windows-console.png") });
    list.closeWindow = await closeEnvironmentWindows(environment, shown, () => panelBehindLogin(environment, PASSWORD)).catch((e: Error) => ({ error: e.message }));
  }
  await row(page, environment.id).locator('button[data-action="stop"]').click();
  list.stopAgain = await waitState(page, environment.id, "stopped", 3 * 60_000).catch((e: Error) => e.message);
  assert.equal(typeof list.stopAgain, "object", `the last Stop: ${String(list.stopAgain)}`);
  for (const key of ["panel", "panelAgain"] as const) {
    const panel = list[key] as { anonymousStatus: number; loginStatus: number; signedInStatus: number };
    assert.ok([301, 302, 303, 307, 401, 403].includes(panel.anonymousStatus), `${key}: an anonymous browser got ${panel.anonymousStatus}`);
    assert.equal(panel.loginStatus, 200, `${key}: the sign-in answered ${panel.loginStatus}`);
    assert.equal(panel.signedInStatus, 200, `${key}: the signed-in panel answered ${panel.signedInStatus}`);
  }
} finally {
  const watched = await watch.stop();
  result.windowsSeen = watched;
  await save();
  await quit(listed);
}
console.log(`create: ${String(result.final)} after ${String(result.seconds)} s`);
console.log(`list: ${JSON.stringify(list)}`);
const environmentWindows = (result.windowsSeen as { seen: (ShownWindow & { at: string })[] }).seen.filter(fromEnvironment);
assert.deepEqual(environmentWindows.map((w) => `${w.at}: ${w.process} [${w.className}] ${w.title}`), [], "a window of the environment showed");
