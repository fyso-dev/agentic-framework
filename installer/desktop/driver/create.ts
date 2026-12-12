// Live checks for plan step F3: creating a local environment from the app's form, driven
// through Playwright's Electron support. Every run gets its own folder in a disposable
// workspace with a fresh FYSO_HOME (the app's registry and Chromium profile), XDG_STATE_HOME
// (install.py's registry, lock and Dagu home; mise's trust store) and project folder, and an
// explicit port block, so nothing touches the person's environments or the spike projects.
// The framework comes from this checkout's HEAD (FYSO_SOURCE/FYSO_REF, the Qt wizard's own
// overrides). Results: artifacts/delivery-evidence/desktop-app/f3-live.json, paths scrubbed.
//
//   FYSO_LIVE_WORKSPACE   disposable workspace (a run folder f3-<time> is made inside)
//   FYSO_LIVE_PORT        first port block to use (default 8600; each install takes the next 20)
//   FYSO_LIVE_SCENARIOS   comma list of confinement,create,chosen,legacy,cancel,failure,perf
//                         (default create,chosen,legacy,cancel; with FYSO_LIVE_CONFINE=off all but perf)
//   FYSO_LIVE_PERF_RUNS   app and direct install.py runs each, interleaved (default 3)
//   FYSO_LIVE_CONFINE     on (default) or off; see confineMode in driver/helpers.ts
//
// The confinement and failure scenarios need a host WITHOUT the confinement prerequisites:
// they prove the preflight refuses, and that `up` stops at the confine check when the
// preflight is skipped. With FYSO_LIVE_CONFINE=off (development only, said in the evidence)
// the other scenarios skip the preflight and write FYSO_CONFINE=off into the new project.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Locator, type Page } from "playwright-core";
import { readPending } from "../src/create/pending.ts";
import { requestLine } from "../src/create/request.ts";
import { answers } from "../src/registry/legacy.ts";
import { readRegistry } from "../src/registry/store.ts";
import type { Environment } from "../src/registry/model.ts";
import {
  appLaunch,
  chromiumSandboxProof,
  appRoot,
  confineMode,
  confineOff,
  confinementProof,
  executablePath,
  exists,
  listeners,
  log,
  packagedApp,
  panelBehindLogin,
  passEngineStep,
  repo,
  required,
  row,
  run,
  runEvidence as evidence,
  sandboxFlags,
  scrubber,
  sleep,
  waitState,
} from "./helpers.ts";

const resources = join(appRoot, ".data", "installer", "package", "packages", "dev.fyso.setup", "data");
const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/create.ts"));
const firstPort = Number(process.env.FYSO_LIVE_PORT || 8600);
const scenarios = new Set((process.env.FYSO_LIVE_SCENARIOS || (confineMode === "on" ? "create,chosen,legacy,cancel" : "confinement,create,chosen,legacy,cancel,failure")).split(","));
const perfRuns = Number(process.env.FYSO_LIVE_PERF_RUNS || 3);
const runDir = join(workspace, `f3-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const ref = (await run("git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
const described = (await run("git", ["-C", repo, "describe", "--tags", "--always", ref])).stdout.trim();
const dirty = (await run("git", ["-C", repo, "status", "--porcelain", "--untracked-files=no"])).stdout.trim();
// The app generates each panel password; this one is typed into install.py directly, as the
// form did before (the legacy and perf scenarios). In memory only, scrubbed from the evidence.
// FYSO_LIVE_PASSWORD_FILE keeps it in a file of the caller's, so driver/live.ts can sign in later.
const password = process.env.FYSO_LIVE_PASSWORD_FILE
  ? (await readFile(process.env.FYSO_LIVE_PASSWORD_FILE, "utf8")).trim()
  : randomBytes(18).toString("base64url");
const sandbox = await sandboxFlags();
// The dev-only preflight skip goes with FYSO_LIVE_CONFINE=off; the failure scenario skips it on purpose.
const devSkip = confineMode === "off";
let nextPort = firstPort;
const takePort = () => {
  const port = nextPort;
  nextPort += 20;
  return port;
};

const result: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  source: { source: "<repo>", ref, described, uncommittedTrackedChanges: dirty !== "" },
  chromiumOsSandbox: sandbox.label,
  confine: confineMode,
  devOnly: confineMode === "on" ? "none in create, cancel and perf; failure skips the preflight" : "FYSO_DESKTOP_SKIP_PREFLIGHT=1 and FYSO_CONFINE=off written by the driver, except in the confinement scenario",
};
const replacements: Record<string, string> = { [runDir]: "<run>", [workspace]: "<spike-workspace>", [repo]: "<repo>", [password]: "<password>" };
const scrub = (value: unknown) => scrubber(replacements)(value);
const failures: string[] = [];
const started: { folder: string; state: string; port: number }[] = [];

type Run = { home: string; state: string; projects: string };

async function newRun(name: string): Promise<Run> {
  const base = join(runDir, name);
  const r = { home: join(base, "home"), state: join(base, "state"), projects: join(base, "projects") };
  await mkdir(base, { recursive: true });
  // `<run>/x/home/…` would read as a home directory to scripts/check-paths.sh.
  replacements[r.home] = `<run>/${name}/<fyso-home>`;
  return r;
}

/**
 * The command lines of this user's processes, sampled while installing and kept in memory, so
 * a password the app generates can be looked for once "Copy password" gives it.
 */
function argvWatch(): { stop: () => Promise<{ samples: number; leaksOf: (secret: string) => string[] }> } {
  let stopped = false;
  let samples = 0;
  const seen = new Set<string>();
  const loop = (async () => {
    while (!stopped) {
      for (const pid of await readdir("/proc").catch(() => [])) {
        if (!/^\d+$/.test(pid)) continue;
        seen.add(await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => ""));
      }
      samples++;
      await sleep(200);
    }
  })();
  const leaksOf = (secret: string) => [...new Set([...seen].filter((c) => c.includes(secret)).map((c) => c.split("\0")[0] ?? "?"))];
  return { stop: async () => ((stopped = true), await loop, { samples, leaksOf }) };
}

/**
 * Click a "Copy password" button and return what it put in the clipboard. The window only says
 * it was copied (`note[data-copy]`); the password itself never reaches the page.
 */
async function copyPassword(app: ElectronApplication, page: Page, button: Locator, note: string): Promise<string> {
  await app.evaluate(({ clipboard }) => clipboard.writeText(""));
  await button.click();
  // An earlier copy's note may still show: the clipboard filling is what says this one is done.
  let copied = "";
  for (const deadline = Date.now() + 60_000; !copied && Date.now() < deadline; await sleep(200)) copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  await page.waitForSelector(note, { timeout: 5000 });
  assert.equal(await page.getAttribute(note, "data-copy"), "copied", await page.locator(note).innerText());
  assert.ok(copied.length >= 12, "the clipboard holds a password");
  assert.equal((await page.content()).includes(copied), false, "the password is in the page");
  replacements[copied] = "<password>";
  return copied;
}

// --- The app ---

async function launch(r: Run, skipPreflight: boolean): Promise<{ app: ElectronApplication; page: Page; output: string[] }> {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    FYSO_HOME: r.home,
    XDG_STATE_HOME: r.state,
    FYSO_LANG: "es",
    FYSO_SOURCE: repo,
    FYSO_REF: ref,
  };
  if (skipPreflight) env.FYSO_DESKTOP_SKIP_PREFLIGHT = "1";
  else delete env.FYSO_DESKTOP_SKIP_PREFLIGHT;
  const app = await electron.launch({ ...appLaunch(sandbox.flags), env, timeout: 30_000 });
  const output: string[] = [];
  app.process().stdout?.on("data", (c: Buffer) => output.push(c.toString()));
  app.process().stderr?.on("data", (c: Buffer) => output.push(c.toString()));
  const page = await app.firstWindow();
  // The list is hidden on a first run: the window opens on the engine step.
  await page.waitForSelector('#list[data-ready="true"]', { state: "attached", timeout: 15_000 });
  // The native folder dialog, the confirmation box and the trash, recorded instead of shown.
  await app.evaluate(({ dialog, shell }, projects) => {
    const calls: unknown[][] = [];
    (globalThis as { __calls?: unknown[][] }).__calls = calls;
    dialog.showOpenDialog = (async (...args: unknown[]) => (calls.push(["open-dialog", args.length]), { canceled: false, filePaths: [projects] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message?: string };
      calls.push(["message-box", options.message]);
      return { response: 0, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    shell.trashItem = async (path: string) => void calls.push(["trash", path]);
  }, r.projects);
  return { app, page, output };
}

/** Full-page capture with every element that shows a machine path masked. */
async function shot(page: Page, name: string): Promise<void> {
  const paths = ["#create-folder", "#create-dev-source", "#create-target", "#create-partial-what", "#create-partial-log", "#create-tail", ".hint"];
  await page.screenshot({ path: join(evidence, name), fullPage: true, mask: paths.map((s) => page.locator(s)) });
}

async function calls(app: ElectronApplication): Promise<unknown[][]> {
  return app.evaluate(() => (globalThis as { __calls?: unknown[][] }).__calls ?? []);
}

async function fillForm(page: Page, name: string, port: number, onChoice?: () => Promise<void>): Promise<void> {
  if (await page.locator("#new-view").isHidden()) await page.click("#new");
  await passEngineStep(page);
  await onChoice?.();
  await page.click("#choose-local");
  await page.waitForSelector("#create-form", { timeout: 5000 });
  await page.click("#create-choose");
  await page.waitForFunction(() => document.getElementById("create-folder")?.textContent?.includes("projects"), null, { timeout: 5000 });
  await page.fill('input[name="name"]', name);
  assert.equal(await page.locator('#create-form input[name="engine"]:checked').getAttribute("value"), "claude");
  assert.equal(await page.locator('#create-form input[name="admin"]').count(), 0, "the form asks for no panel user");
  assert.equal(await page.locator('#create-form input[type="password"]').isVisible(), false, "the form asks for no password unless the person chooses to");
  await page.fill('input[name="port"]', String(port));
}

type Progress = { stages: { stage: string; atMs: number }[]; ms: number; final: string };

/** Watch the create view until it leaves `running`; records each stage with its time. */
async function follow(page: Page, t0: number, opts: { screenshotAt?: string; until?: (stage: string) => boolean; timeoutMs?: number } = {}): Promise<Progress> {
  const stages: { stage: string; atMs: number }[] = [];
  let captured = false;
  let seenRunning = false;
  for (;;) {
    const state = await page.getAttribute("#create-local", "data-create");
    const stage = await page.locator("#create-stages li.now").getAttribute("data-stage", { timeout: 1000 }).catch(() => null);
    const atMs = Math.round(performance.now() - t0);
    if (stage && stages.at(-1)?.stage !== stage) {
      stages.push({ stage, atMs });
      log(`  stage ${stage} at ${(atMs / 1000).toFixed(1)} s`);
    }
    if (opts.screenshotAt && !captured && stage === "generating") {
      await shot(page, opts.screenshotAt);
      captured = true;
    }
    seenRunning ||= state === "running";
    // The click is answered asynchronously: a form right after it has not started yet.
    const ended = state !== "running" && (seenRunning || atMs > 5000);
    if (ended || (stage && opts.until?.(stage))) return { stages, ms: atMs, final: state ?? "" };
    if (atMs > (opts.timeoutMs ?? 15 * 60_000)) throw new Error(`still running after ${atMs} ms`);
    await sleep(250);
  }
}

async function grepTree(dir: string, needle: string): Promise<string[]> {
  const { stdout } = await run("grep", ["-rlF", "--", needle, dir]).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "" }));
  return stdout.split("\n").filter(Boolean);
}

async function stopProject(folder: string, state: string): Promise<void> {
  await run("mise", ["run", "down"], { cwd: folder, env: { ...process.env, XDG_STATE_HOME: state } }).catch(() => {});
}

async function check(name: string, body: () => Promise<unknown>): Promise<void> {
  try {
    result[name] = (await body()) ?? "ok";
    log(`PASS ${name}`);
  } catch (error) {
    result[name] = { failed: (error as Error).message, ...(typeof result[name] === "object" ? { partial: result[name] } : {}) };
    failures.push(name);
    log(`FAIL ${name}: ${(error as Error).message}`);
  }
}

// --- Scenarios ---

/** The host lacks socat and user namespaces: the form says so, and nothing is created. */
async function confinement(): Promise<unknown> {
  const r = await newRun("confinement");
  const { app, page } = await launch(r, false);
  try {
    await fillForm(page, "F3 Confinement", takePort());
    const t0 = performance.now();
    await page.click("#create-submit");
    await page.waitForSelector('#create-error[data-error="prerequisites"]:not([hidden])', { timeout: 15_000 });
    const ms = Math.round(performance.now() - t0);
    const message = (await page.locator("#create-error").innerText()).split("\n").filter(Boolean).join("\n");
    await shot(page, "f3-confinement.png");
    assert.match(message, /socat/);
    assert.match(message, /user namespaces/);
    assert.match(message, /apt install bubblewrap socat/);
    assert.equal(await exists(r.projects), false, "no project folder");
    assert.equal(await exists(join(r.state, "fyso", "installer")), false, "install.py never ran");
    assert.equal(await exists(join(r.home, "logs")), false, "no create log");
    assert.equal(await page.getAttribute("#create-local", "data-create"), "form");
    return { msToMessage: ms, message: message.split("\n"), createdOnDisk: "nothing (no project folder, no installer state, no log)" };
  } finally {
    await app.close();
  }
}

async function createAndOperate(): Promise<unknown> {
  const r = await newRun("create");
  const port = takePort();
  const out: Record<string, unknown> = { port };
  result.create = out;
  const { app, page, output } = await launch(r, devSkip);
  const confine = confineOff(r.projects);
  const argv = argvWatch();
  let folder = "";
  try {
    // An empty registry opens on the engine step before the environment choice.
    await page.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])", { timeout: 5000 });
    await shot(page, "f3-engines.png");
    out.chromiumSandbox = await chromiumSandboxProof(app.process().pid!);
    if (packagedApp) assert.equal((out.chromiumSandbox as { renderersSandboxed: boolean }).renderersSandboxed, true, "renderers are not sandboxed");
    await fillForm(page, "F3 Live", port, async () => {
      out.firstRunChoice = { listHidden: await page.locator("#list").isHidden() };
      await shot(page, "f3-choice.png");
    });
    await shot(page, "f3-form.png");
    const t0 = performance.now();
    await page.click("#create-submit");
    const progress = await follow(page, t0, { screenshotAt: "f3-running.png" });
    out.create = progress;
    out.argvSamples = await argv.stop();
    out.confineOffWrittenTo = await confine.stop();
    assert.equal(progress.final, "done", `ended in ${progress.final}: ${await page.locator("#create-local").innerText()}`);
    // Nobody typed a password: the done screen copies the generated one.
    const panelPassword = await copyPassword(app, page, page.locator("#create-copy-password"), "#create-done-copied[data-copy]");
    out.generatedPassword = { readableShape: /^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/.test(panelPassword), bytes: Buffer.byteLength(panelPassword) };
    assert.equal((out.generatedPassword as { readableShape: boolean }).readableShape, true, "not D64's readable shape");
    out.doneText = (await page.locator("#create-done").innerText()).split("\n");
    await shot(page, "f3-done.png");
    const argvSamples = out.argvSamples as { samples: number; leaksOf: (secret: string) => string[] };
    out.argvSamples = { samples: argvSamples.samples, leaks: argvSamples.leaksOf(panelPassword) };
    assert.deepEqual((out.argvSamples as { leaks: string[] }).leaks, [], "the password was in a process's argv");

    const registry = await readRegistry(r.home);
    assert.equal(registry.environments.length, 1);
    const env: Environment = registry.environments[0]!;
    folder = env.folder;
    started.push({ folder, state: r.state, port });
    assert.equal(registry.current, null, "creating one does not make it current");
    assert.equal(env.port, port);
    assert.equal(await readPending(r.home), null);
    out.registered = { name: env.name, folder: env.folder, port: env.port, origin: env.origin };

    await page.click("#create-to-list");
    await page.waitForSelector(`article[data-env-id="${env.id}"]`, { timeout: 5000 });
    const listed = await waitState(page, env.id, "running", 30_000);
    out.listedAfterCreate = listed;
    // The same password from the environment's card, read back from the project (D64).
    const fromCard = await copyPassword(app, page, row(page, env.id).locator('button[data-action="copy-password"]'), `article[data-env-id="${env.id}"] p[data-copy]`);
    assert.equal(fromCard, panelPassword, "the card copies the password the environment was created with");
    out.cardNote = await row(page, env.id).locator("p[data-copy]").innerText();
    await shot(page, "f3-list.png");

    const a = answers(await readFile(join(folder, ".copier-answers.yml"), "utf8"));
    out.copierAnswers = { _commit: a.get("_commit"), _src_path: a.get("_src_path"), port_base: a.get("port_base"), project_slug: a.get("project_slug") };
    assert.equal(a.get("_commit"), described, "the project carries this checkout's commit");

    const t1 = performance.now();
    const doctor = await run("mise", ["run", "doctor"], { cwd: folder, env: { ...process.env, XDG_STATE_HOME: r.state }, maxBuffer: 1 << 24 }).then(
      (o) => ({ code: 0, out: o.stdout + o.stderr }),
      (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: (e.stdout ?? "") + (e.stderr ?? "") }),
    );
    out.doctor = { exit: doctor.code, ms: Math.round(performance.now() - t1), tail: doctor.out.trim().split("\n").slice(-8), warnings: doctor.out.split("\n").filter((l) => /^\s*!/.test(l)) };
    assert.equal(doctor.code, 0, "doctor is not green");
    out.confinement = await confinementProof(folder, port, r.state, doctor.out, output.join(""));

    await row(page, env.id).locator('button[data-action="stop"]').click();
    out.stop1 = await waitState(page, env.id, "stopped", 120_000);
    assert.deepEqual(await listeners(port), []);
    await row(page, env.id).locator('button[data-action="start"]').click();
    out.start = await waitState(page, env.id, "running", 240_000);
    out.confinementAfterStart = await confinementProof(folder, port, r.state, doctor.out, output.join(""));
    const panel = await panelBehindLogin(env, panelPassword);
    out.panel = panel;
    assert.ok([302, 401].includes(panel.anonymousStatus as number), "the panel answered without a login");
    assert.equal(panel.loginStatus, 200);
    assert.equal(panel.signedInStatus, 200);
    assert.equal(panel.signedInTitle, "Fyso");
    await row(page, env.id).locator('button[data-action="stop"]').click();
    out.stop2 = await waitState(page, env.id, "stopped", 120_000);
    out.portsAfterStop = await listeners(port);
    assert.deepEqual(out.portsAfterStop, []);
    assert.equal(await exists(`/tmp/fyso-${a.get("project_slug")}-${port}.sock`), false);

    const leaks = [
      ...(await grepTree(r.home, panelPassword)),
      ...(await grepTree(r.state, panelPassword)),
      ...(await grepTree(folder, panelPassword)),
      ...(output.join("").includes(panelPassword) ? ["app stdout/stderr"] : []),
    ];
    out.passwordFoundIn = leaks;
    assert.deepEqual(leaks, [], "the password is stored in plain text somewhere");
    return out;
  } finally {
    await argv.stop();
    await confine.stop();
    await app.close();
  }
}

/** The system clipboard as another program sees it (xclip, X11): not through the app itself. */
async function outsideClipboard(): Promise<string> {
  return (await run("xclip", ["-o", "-selection", "clipboard"]).catch(() => ({ stdout: "" }))).stdout;
}

/** Another program copies `text` (xclip keeps serving it in the background until it loses the clipboard). */
async function outsideCopy(text: string): Promise<void> {
  await run("sh", ["-c", 'printf %s "$1" | xclip -selection clipboard >/dev/null 2>&1', "sh", text]);
}

/**
 * "Prefiero elegir mi contraseña": the panel takes the typed one, "Copy password" gives it back,
 * and a copied password leaves the clipboard 30 seconds later (window hidden), unless something
 * else was copied meanwhile. The clipboard is read from outside the app (xclip).
 */
async function chosen(): Promise<unknown> {
  const r = await newRun("chosen");
  const port = takePort();
  const out: Record<string, unknown> = { port };
  result.chosen = out;
  const typed = `elegida con ñ ${randomBytes(9).toString("base64url")}`;
  replacements[typed] = "<chosen-password>";
  const { app, page, output } = await launch(r, devSkip);
  const confine = confineOff(r.projects);
  const argv = argvWatch();
  let folder = "";
  try {
    await fillForm(page, "F3 Chosen", port);
    await page.check("#create-choose-password");
    await page.fill('input[name="chosen-password"]', "corta");
    await page.click("#create-submit");
    await page.waitForSelector('#create-error[data-error="invalid"]:not([hidden])', { timeout: 5000 });
    out.tooShort = (await page.locator("#create-error").innerText()).split("\n").filter(Boolean);
    await page.fill('input[name="chosen-password"]', typed);
    await shot(page, "f3-chosen-form.png");
    const t0 = performance.now();
    await page.click("#create-submit");
    const progress = await follow(page, t0);
    out.create = progress;
    out.argvSamples = await argv.stop();
    out.confineOffWrittenTo = await confine.stop();
    assert.equal(progress.final, "done", `ended in ${progress.final}: ${await page.locator("#create-local").innerText()}`);
    assert.equal(await page.inputValue('input[name="chosen-password"]'), "", "the window kept the typed password");
    const fromDone = await copyPassword(app, page, page.locator("#create-copy-password"), "#create-done-copied[data-copy]");
    assert.equal(fromDone, typed, "the done screen copies the chosen password");
    out.doneNote = await page.locator("#create-done-copied").innerText();
    assert.match(out.doneNote as string, /se borra del portapapeles en 30 segundos/);
    const argvSamples = out.argvSamples as { samples: number; leaksOf: (secret: string) => string[] };
    out.argvSamples = { samples: argvSamples.samples, leaks: argvSamples.leaksOf(typed) };
    assert.deepEqual((out.argvSamples as { leaks: string[] }).leaks, [], "the password was in a process's argv");

    const env: Environment = (await readRegistry(r.home)).environments[0]!;
    folder = env.folder;
    started.push({ folder, state: r.state, port });
    await page.click("#create-to-list");
    out.listed = await waitState(page, env.id, "running", 60_000);
    const panel = await panelBehindLogin(env, typed);
    out.panel = panel;
    assert.equal(panel.loginStatus, 200, "the panel refused the chosen password");
    assert.equal(panel.signedInStatus, 200);

    // Copied from the card, then the window hidden: gone from the clipboard after 30 seconds.
    const card = row(page, env.id).locator('button[data-action="copy-password"]');
    const note = `article[data-env-id="${env.id}"] p[data-copy]`;
    assert.equal(await copyPassword(app, page, card, note), typed);
    const copiedAt = performance.now();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.hide());
    await sleep(25_000 - (performance.now() - copiedAt));
    const at25 = await outsideClipboard();
    await sleep(31_000 - (performance.now() - copiedAt));
    const at31 = await outsideClipboard();
    out.clearedWhileHidden = { windowVisible: await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()), at25sHoldsIt: at25 === typed, at31s: at31 === "" ? "empty" : at31 === typed ? "the password" : "something else" };
    assert.equal(at25, typed, "cleared before 30 seconds");
    assert.equal(at31, "", "still in the clipboard after 30 seconds");

    // Copied again, then something else copied by another program: that stays.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());
    assert.equal(await copyPassword(app, page, card, note), typed);
    const againAt = performance.now();
    await outsideCopy("una dirección que copié después");
    await sleep(31_000 - (performance.now() - againAt));
    const later = await outsideClipboard();
    out.laterCopyKept = later === "una dirección que copié después";
    assert.equal(out.laterCopyKept, true, `the later copy was replaced: ${later === typed ? "the password" : later === "" ? "empty" : "other"}`);
    await app.evaluate(({ clipboard }) => clipboard.writeText("")); // xclip lets go of the clipboard

    await row(page, env.id).locator('button[data-action="stop"]').click();
    out.stop = await waitState(page, env.id, "stopped", 120_000);
    const leaks = [
      ...(await grepTree(r.home, typed)),
      ...(await grepTree(r.state, typed)),
      ...(await grepTree(folder, typed)),
      ...(output.join("").includes(typed) ? ["app stdout/stderr"] : []),
    ];
    out.passwordFoundIn = leaks;
    assert.deepEqual(leaks, [], "the chosen password is stored in plain text somewhere");
    return out;
  } finally {
    await argv.stop();
    await confine.stop();
    await app.close();
  }
}

/**
 * An environment created before the app generated passwords (its person typed one, here into
 * install.py directly, as the old form did): the app lists it and "Copy password" gives that one.
 */
async function legacy(): Promise<unknown> {
  const r = await newRun("legacy");
  const port = takePort();
  const out: Record<string, unknown> = { port };
  result.legacy = out;
  const confine = confineOff(r.projects);
  const line = requestLine(
    { name: "F3 Legacy", engine: "claude", port: String(port) },
    { folder: r.projects, password, lang: "es", source: { source: repo, ref, dev: true }, excludedPorts: [] },
  );
  const child = spawn("python3", [join(resources, "install.py"), "--watch-stdin"], { env: { ...process.env, XDG_STATE_HOME: r.state }, stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.write(line);
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  child.stdin.destroy();
  await confine.stop();
  const folder = join(r.projects, (await readdir(r.projects))[0]!);
  started.push({ folder, state: r.state, port });
  assert.equal(code, 0, `install.py exited ${code}`);
  await stopProject(folder, r.state);
  const { app, page, output } = await launch(r, devSkip);
  try {
    const env = (await readRegistry(r.home)).environments[0];
    assert.ok(env, "the app picked up the environment install.py registered");
    await page.click("#back").catch(() => {});
    await page.waitForSelector(`article[data-env-id="${env.id}"]`, { timeout: 15_000 });
    const copied = await copyPassword(app, page, row(page, env.id).locator('button[data-action="copy-password"]'), `article[data-env-id="${env.id}"] p[data-copy]`);
    out.copiedIsTheTypedOne = copied === password;
    assert.equal(copied, password, "the card copies the password typed at creation");
    await row(page, env.id).locator('button[data-action="start"]').click();
    out.start = await waitState(page, env.id, "running", 240_000);
    const panel = await panelBehindLogin(env, copied);
    out.panel = panel;
    assert.equal(panel.loginStatus, 200);
    assert.equal(panel.signedInStatus, 200);
    await row(page, env.id).locator('button[data-action="stop"]').click();
    out.stop = await waitState(page, env.id, "stopped", 120_000);
    out.passwordInAppOutput = output.join("").includes(copied);
    assert.equal(out.passwordInAppOutput, false, "the app logged the password");
    return out;
  } finally {
    await app.close();
  }
}

/** Cancel while the stack is starting: nothing registered, services stopped, then removal. */
async function cancel(): Promise<unknown> {
  const r = await newRun("cancel");
  const port = takePort();
  const out: Record<string, unknown> = { port };
  result.cancel = out;
  const confine = confineOff(r.projects);
  let first = await launch(r, devSkip);
  try {
    await fillForm(first.page, "F3 Cancel", port);
    const t0 = performance.now();
    await first.page.click("#create-submit");
    out.untilCancel = await follow(first.page, t0, { until: (stage) => stage === "starting" });
    await sleep(2000); // let `up` get the stack going: the case F0 measured leaving services behind
    out.listenersBeforeCancel = await listeners(port);
    out.cancelledAtMs = Math.round(performance.now() - t0);
    await first.page.click("#create-cancel");
    await first.page.waitForSelector('#create-local[data-create="partial"] #create-remove:not([disabled])', { timeout: 120_000 });
    out.partialAtMs = Math.round(performance.now() - t0);
    await shot(first.page, "f3-cancelled.png");
    out.partialView = (await first.page.locator("#create-partial").innerText()).split("\n").filter(Boolean);
    const pending = await readPending(r.home);
    assert.equal(await first.page.locator("#create-resume").isVisible(), !!pending?.checkpoint, "resume requires a saved workflow");
    assert.ok(pending, "no pending record");
    started.push({ folder: pending.folder, state: r.state, port });
    out.pending = { outcome: pending.outcome, phase: pending.phase, folder: pending.folder, slug: pending.slug, port: pending.port };
    assert.equal(pending.outcome, "cancelled");
    assert.equal((await readRegistry(r.home)).environments.length, 0, "registered after cancel");
    const projectsTxt = join(r.state, "fyso", "projects.txt");
    out.inInstallPyRegistry = (await exists(projectsTxt)) && (await readFile(projectsTxt, "utf8")).includes(pending.folder);
    out.portsAfterCancel = await listeners(port);
    out.socketAfterCancel = await exists(`/tmp/fyso-${pending.slug}-${port}.sock`);
    assert.deepEqual(out.portsAfterCancel, [], "services still listening after cancel");
    assert.equal(out.socketAfterCancel, false);
    out.leftOnDisk = { folder: await exists(pending.folder), entries: (await readdir(pending.folder)).sort(), git: await exists(join(pending.folder, ".git")) };
    await first.app.close();

    // Next launch: still not an environment, and the app offers what to do with it.
    first = await launch(r, devSkip);
    const notice = first.page.locator("#create-pending");
    await notice.waitFor({ state: "visible", timeout: 5000 });
    out.nextLaunch = {
      registryEnvironments: (await readRegistry(r.home)).environments.length,
      listNotice: await notice.innerText(),
    };
    await shot(first.page, "f3-cancelled-next-launch.png");
    await first.page.click("#create-pending-open");
    await first.page.waitForSelector('#create-local[data-create="partial"]', { timeout: 5000 });
    await first.page.click("#create-remove");
    // The form sits hidden behind the choice while the registry is empty (F4).
    await first.page.waitForSelector('#create-local[data-create="form"]', { state: "attached", timeout: 60_000 });
    const recorded = await calls(first.app);
    out.removeCalls = recorded;
    const trashed = recorded.find((c) => c[0] === "trash")?.[1] as string | undefined;
    assert.equal(trashed, pending.folder, "the folder went to the (recorded) trash");
    // The recorder stands in for the desktop trash; move the folder out of the way the same way.
    await mkdir(join(runDir, "trash"), { recursive: true });
    await rename(pending.folder, join(runDir, "trash", pending.slug));
    assert.equal(await readPending(r.home), null);
    out.afterRemove = { pendingRecord: false, registryEnvironments: (await readRegistry(r.home)).environments.length, folderMovedTo: join(runDir, "trash", pending.slug) };
    return out;
  } finally {
    await confine.stop();
    await first.app.close().catch(() => {});
  }
}

/**
 * A real failure: the preflight skipped and confinement left on, so the workflow's `up` stops
 * at the confine check. Nothing is registered; the folder is offered for removal only.
 */
async function failure(): Promise<unknown> {
  const r = await newRun("failure");
  const port = takePort();
  const out: Record<string, unknown> = { port };
  result.failure = out;
  const { app, page } = await launch(r, true);
  try {
    await fillForm(page, "F3 Failure", port);
    const t0 = performance.now();
    await page.click("#create-submit");
    out.progress = await follow(page, t0);
    await page.waitForSelector('#create-local[data-create="partial"] #create-remove:not([disabled])', { timeout: 120_000 });
    await shot(page, "f3-failed.png");
    out.partialView = (await page.locator("#create-partial").innerText()).split("\n").filter(Boolean);
    const pending = await readPending(r.home);
    assert.ok(pending, "no pending record");
    started.push({ folder: pending.folder, state: r.state, port });
    out.pending = { outcome: pending.outcome, phase: pending.phase, failedStep: pending.failedStep, message: pending.message };
    assert.equal(pending.outcome, "failed");
    assert.equal(pending.failedStep, "start", "Dagu's summary names the failed step");
    assert.equal(await page.locator("#create-resume").isVisible(), !!pending.checkpoint);
    assert.equal((await readRegistry(r.home)).environments.length, 0, "a failure was registered");
    out.portsAfterFailure = await listeners(port);
    assert.deepEqual(out.portsAfterFailure, []);
    const log = await readFile(pending.log, "utf8");
    out.confineLineInLog = log.split("\n").find((l) => l.includes("confine:"))?.trim() ?? null;
    await page.click("#create-remove");
    await page.waitForSelector('#create-local[data-create="form"]', { state: "attached", timeout: 60_000 });
    await mkdir(join(runDir, "trash"), { recursive: true });
    await rename(pending.folder, join(runDir, "trash", pending.slug));
    out.afterRemove = { pendingRecord: (await readPending(r.home)) !== null, registryEnvironments: (await readRegistry(r.home)).environments.length };
    return out;
  } finally {
    await app.close();
  }
}

// --- Perf: the app against install.py run directly with the same request ---

async function appCreate(i: number): Promise<number> {
  const r = await newRun(`perf-app-${i}`);
  const port = takePort();
  const confine = confineOff(r.projects);
  const { app, page } = await launch(r, devSkip);
  try {
    await fillForm(page, `F3 Perf App ${i}`, port);
    const t0 = performance.now();
    await page.click("#create-submit");
    const progress = await follow(page, t0);
    assert.equal(progress.final, "done");
    const env = (await readRegistry(r.home)).environments[0]!;
    started.push({ folder: env.folder, state: r.state, port });
    await stopProject(env.folder, r.state);
    return progress.ms;
  } finally {
    await confine.stop();
    await app.close();
  }
}

async function directCreate(i: number): Promise<number> {
  const r = await newRun(`perf-direct-${i}`);
  const port = takePort();
  const confine = confineOff(r.projects);
  try {
    const line = requestLine(
      { name: `F3 Perf Direct ${i}`, engine: "claude", port: String(port) },
      { folder: r.projects, password, lang: "es", source: { source: repo, ref, dev: true }, excludedPorts: [] },
    );
    const t0 = performance.now();
    const child = spawn("python3", [join(resources, "install.py"), "--watch-stdin"], {
      env: { ...process.env, XDG_STATE_HOME: r.state },
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.write(line);
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    const ms = Math.round(performance.now() - t0);
    child.stdin.destroy();
    const folder = join(r.projects, (await readdir(r.projects))[0]!);
    started.push({ folder, state: r.state, port });
    assert.equal(code, 0, `install.py exited ${code}`);
    await stopProject(folder, r.state);
    return ms;
  } finally {
    await confine.stop();
  }
}

async function perf(): Promise<unknown> {
  const app: number[] = [];
  const direct: number[] = [];
  for (let i = 0; i < perfRuns; i++) {
    // Alternate which goes first so a warm-up or drift does not favour one side.
    const order = i % 2 === 0 ? ["app", "direct"] : ["direct", "app"];
    for (const which of order) {
      const ms = which === "app" ? await appCreate(i) : await directCreate(i);
      (which === "app" ? app : direct).push(ms);
      log(`  perf ${which} ${i}: ${(ms / 1000).toFixed(1)} s`);
    }
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const ratio = median(app) / median(direct);
  const out = { appMs: app, directMs: direct, appMedianMs: median(app), directMedianMs: median(direct), ratio: Number(ratio.toFixed(3)), budget: 1.1 };
  result.perf = out;
  assert.ok(ratio <= 1.1, `the app is ${((ratio - 1) * 100).toFixed(1)}% slower than install.py alone`);
  return out;
}

// --- The run ---

await mkdir(evidence, { recursive: true });
await mkdir(runDir, { recursive: true });
assert.ok(await exists(join(resources, "install.py")), "run `mise run stage-installer` first");
for (let p = firstPort; p < firstPort + 20 * (5 + 2 * perfRuns); p += 20) {
  assert.deepEqual(await listeners(p), [], `port block ${p} is in use before the run`);
}
log(`run folder ${runDir}; source ${described}`);
try {
  if (scenarios.has("confinement")) await check("confinement", confinement);
  if (scenarios.has("create")) await check("create", createAndOperate);
  if (scenarios.has("chosen")) await check("chosen", chosen);
  if (scenarios.has("legacy")) await check("legacy", legacy);
  if (scenarios.has("cancel")) await check("cancel", cancel);
  if (scenarios.has("failure")) await check("failure", failure);
  if (scenarios.has("perf")) await check("perf", perf);
} finally {
  // Never leave a disposable environment running, whatever failed.
  const leftovers: number[] = [];
  for (const s of started) {
    if ((await listeners(s.port)).length) {
      leftovers.push(s.port);
      await stopProject(s.folder, s.state);
    }
  }
  if (leftovers.length) failures.push("cleanup");
  result.leftRunning = leftovers;
  result.finishedAt = new Date().toISOString();
  result.failures = failures;
  const name = scenarios.has("perf") && scenarios.size === 1 ? "f3-perf.json" : "f3-live.json";
  await writeFile(join(evidence, name), JSON.stringify(scrub(result), null, 2) + "\n");
  log(failures.length ? `FAILED: ${failures.join(", ")}` : "all checks passed");
  process.exitCode = failures.length ? 1 : 0;
}
