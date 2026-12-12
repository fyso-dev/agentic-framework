// Live checks for plan step F5: one local and one Fyso Business environment, kept across a
// relaunch, each panel opened from the window and the tray and again without signing in,
// and a Biz environment's lost access told apart from an outage. Driven through Playwright's
// Electron support against a local Biz; each run gets its own FYSO_HOME, XDG_STATE_HOME and
// project folders in a disposable workspace, and explicit port blocks.
//
// As in driver/biz.ts, shell.openExternal is replaced by a recorder and the driver plays the
// person's browser. Here that browser is a separate Chrome (a fresh profile in the run folder),
// so it keeps running, with its cookies, while the app quits and relaunches, as a system
// browser does.
//
//   FYSO_LIVE_WORKSPACE        disposable workspace (a run folder f5-<time> is made inside)
//   FYSO_LIVE_PORT             first port block (the local environment; the Biz one takes the next)
//   FYSO_BIZ_URL               the local Biz origin (passed to the app)
//   FYSO_EXT_BIZ_SOURCE        fyso-ext-biz checkout to install (passed to the app)
//   FYSO_LIVE_BIZ_EMAIL / _PASSWORD      the person who brings the Biz environment
//   FYSO_LIVE_BIZ_LOGIN        path of the local Biz's JSON password login, used from its login
//                              page in place of typing the password
//   FYSO_LIVE_ORGANIZATION     the organization slug Biz gives the environment
//   FYSO_LIVE_PROJECT / _NAME  legacy (a Biz without departments): the project id and name; unset,
//                              the organization is brought
//   FYSO_LIVE_BIZ_CONTROL      script that changes the local Biz: revoke-level, restore-level (the
//                              person's departments, or legacy level on the project), stop-biz,
//                              start-biz (Biz itself)
//   FYSO_LIVE_TAG              prefix of the evidence files (default f5)
//   FYSO_LIVE_CONFINE          on (default) or off; see confineMode in driver/helpers.ts
//
// Development only, said so in the evidence: the FYSO_BIZ_URL and FYSO_EXT_BIZ_SOURCE overrides.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, chromium, type BrowserContext, type ElectronApplication, type Page } from "playwright-core";
import { readRegistry } from "../src/registry/store.ts";
import type { Environment } from "../src/registry/model.ts";
import { bizSocket } from "../src/environments/access.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import { appLaunch, confineMode, confineOff, copyDonePassword, evidence, exists, listeners, log, passEngineStep, repo, required, row, run, sandboxFlags, scrubber, sleep, waitState } from "./helpers.ts";
import { environmentEntries, trayClick, trayItem, trayMenu, type Tray } from "./tray.ts";

const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/switch.ts"));
const bizUrl = required("FYSO_BIZ_URL", "driver/switch.ts").replace(/\/$/, "");
const extSource = required("FYSO_EXT_BIZ_SOURCE", "driver/switch.ts");
const person = { email: required("FYSO_LIVE_BIZ_EMAIL", "driver/switch.ts"), password: required("FYSO_LIVE_BIZ_PASSWORD", "driver/switch.ts") };
// Legacy (a Biz without departments): the project to pick; unset, the organization is brought.
const projectId = process.env.FYSO_LIVE_PROJECT || null;
const organization = required("FYSO_LIVE_ORGANIZATION", "driver/switch.ts");
const projectName = process.env.FYSO_LIVE_PROJECT_NAME || null;
const tag = process.env.FYSO_LIVE_TAG || "f5";
const control = required("FYSO_LIVE_BIZ_CONTROL", "driver/switch.ts");
const firstPort = Number(process.env.FYSO_LIVE_PORT || 10400);
const runDir = join(workspace, `f5-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const ref = (await run("git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
const extHead = (await run("git", ["-C", extSource, "rev-parse", "HEAD"])).stdout.trim();
const extDirty = (await run("git", ["-C", extSource, "status", "--porcelain"])).stdout.trim() !== "";
/** Each environment's generated panel password by name, from "Copy password" on the done screen. */
const passwords = new Map<string, string>();
const sandbox = await sandboxFlags();
const home = join(runDir, "app", "home");
const state = join(runDir, "app", "state");
const projects = join(runDir, "app", "projects");
const projectEnv = { ...process.env, XDG_STATE_HOME: state };

const result: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  source: { framework: "<repo>", ref },
  extension: { source: "<ext-checkout>", head: extHead, dirty: extDirty },
  biz: bizUrl,
  chromiumOsSandbox: sandbox.label,
  confine: confineMode,
  devOnly: "FYSO_BIZ_URL and FYSO_EXT_BIZ_SOURCE overrides",
};
const replacements: Record<string, string> = {
  [runDir]: "<run>",
  [workspace]: "<spike-workspace>",
  [repo]: "<repo>",
  [extSource]: "<ext-checkout>",
  [person.password]: "<biz-password>",
  [home]: "<run>/app/<fyso-home>",
};
const scrub = (value: unknown) => scrubber(replacements)(value);
const failures: string[] = [];
const toStop: string[] = [];

async function check(name: string, body: () => Promise<unknown>): Promise<void> {
  log(`--- ${name}`);
  try {
    result[name] = (await body()) ?? "ok";
    log(`PASS ${name}`);
  } catch (error) {
    result[name] = { failed: (error as Error).message, ...(typeof result[name] === "object" ? { partial: result[name] } : {}) };
    failures.push(name);
    log(`FAIL ${name}: ${(error as Error).stack}`);
  }
  await saveEvidence();
}

async function saveEvidence(): Promise<void> {
  await writeFile(join(evidence, `${tag}-live.json`), JSON.stringify(scrub({ ...result, failures }), null, 2) + "\n");
}

// --- The app, and the person's browser ---

let app!: ElectronApplication;
let page!: Page;
let browser: Page | null = null;
let chrome: BrowserContext | null = null;
const output: string[] = [];

async function launch(): Promise<number> {
  await mkdir(projects, { recursive: true });
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    FYSO_HOME: home,
    XDG_STATE_HOME: state,
    FYSO_LANG: "es",
    FYSO_SOURCE: repo,
    FYSO_REF: ref,
    FYSO_BIZ_URL: bizUrl,
    FYSO_EXT_BIZ_SOURCE: extSource,
    FYSO_BIZ_SIGN_IN_TIMEOUT_MS: "120000",
  };
  if (confineMode === "off") env.FYSO_DESKTOP_SKIP_PREFLIGHT = "1";
  else delete env.FYSO_DESKTOP_SKIP_PREFLIGHT;
  const t0 = performance.now();
  app = await electron.launch({ ...appLaunch(sandbox.flags), env, timeout: 30_000 });
  app.process().stdout?.on("data", (c: Buffer) => output.push(c.toString()));
  app.process().stderr?.on("data", (c: Buffer) => output.push(c.toString()));
  page = await app.firstWindow();
  await page.waitForSelector('#list[data-ready="true"]', { state: "attached", timeout: 15_000 });
  const ms = Math.round(performance.now() - t0);
  await app.evaluate(({ dialog, shell }, folder) => {
    const g = globalThis as { __opened?: string[]; __folder?: string; __asked?: string[] };
    g.__opened = [];
    g.__asked = [];
    g.__folder = folder;
    shell.openExternal = async (url: string) => void g.__opened!.push(url);
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [g.__folder!] })) as typeof dialog.showOpenDialog;
    // Every confirmation is answered "yes" and recorded (removal asks one).
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.find((a) => typeof a === "object" && a !== null && "message" in (a as object)) as { message: string; detail?: string };
      g.__asked!.push(`${options.message} | ${options.detail ?? ""}`);
      return { response: 0, checkboxChecked: false };
    }) as unknown as typeof dialog.showMessageBox;
  }, projects);
  return ms;
}

async function quit(): Promise<void> {
  const pid = app.process().pid;
  await Promise.race([app.close().catch(() => {}), sleep(15_000)]);
  try {
    if (pid) process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
}

const openedUrls = () => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
async function opened(count: number): Promise<string> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const urls = await openedUrls();
    if (urls.length >= count) return urls[count - 1]!;
    if (Date.now() > deadline) throw new Error("the app never handed a URL to the browser");
    await sleep(100);
  }
}

/** The person's browser: Chrome with its own profile in the run folder, alive for the whole run. */
async function browserPage(): Promise<Page> {
  if (browser && !browser.isClosed()) return browser;
  chrome ??= await chromium.launchPersistentContext(join(runDir, "browser"), { channel: "chrome", headless: false, viewport: { width: 1100, height: 800 } });
  browser = chrome.pages()[0] ?? (await chrome.newPage());
  return browser;
}

async function bizLoginIfAsked(b: Page, then: string): Promise<boolean> {
  if (!new URL(b.url()).pathname.startsWith("/login") || new URL(b.url()).origin !== bizUrl) return false;
  const status = await b.evaluate(async ({ path, c }) => (await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) })).status, { path: required("FYSO_LIVE_BIZ_LOGIN", "driver/switch.ts"), c: person });
  assert.equal(status, 200, "Biz web login");
  await b.goto(then);
  return true;
}

async function authorize(b: Page): Promise<void> {
  const button = b.getByRole("button", { name: /^(Autorizar|Authorize)$/ });
  await button.waitFor({ timeout: 20_000 });
  await button.click();
}

async function shot(name: string): Promise<void> {
  const masks = ["#create-folder", "#create-dev-source", "#create-target", "#create-partial-what", "#create-partial-log", "#create-tail", ".hint", "#biz-dev"];
  await page.screenshot({ path: join(evidence, name), fullPage: true, mask: masks.map((s) => page.locator(s)) });
}

async function follow(): Promise<string> {
  const t0 = performance.now();
  let seenRunning = false;
  for (;;) {
    const s = await page.getAttribute("#create-local", "data-create");
    seenRunning ||= s === "running";
    if (s !== "running" && (seenRunning || performance.now() - t0 > 5000)) return s ?? "";
    if (performance.now() - t0 > 20 * 60_000) throw new Error("create still running after 20 minutes");
    await sleep(250);
  }
}

async function openNew(): Promise<void> {
  if (await page.locator("#create-done").isVisible()) await page.click("#create-to-list");
  if (await page.locator("#new-view").isHidden()) await page.click("#new");
  await passEngineStep(page);
}

async function fillForm(name: string, port: number): Promise<void> {
  await page.click("#create-choose");
  await page.fill('input[name="name"]', name);
  assert.equal(await page.locator('#create-form input[name="engine"]:checked').getAttribute("value"), "claude");
  await page.fill('input[name="port"]', String(port));
}

async function mise(folder: string, args: string[]): Promise<{ code: number; out: string }> {
  return run("mise", args, { cwd: folder, env: projectEnv, maxBuffer: 1 << 25 }).then(
    (o) => ({ code: 0, out: o.stdout + o.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: (e.stdout ?? "") + (e.stderr ?? "") }),
  );
}

const access = (id: string) => row(page, id).locator("[data-access]").getAttribute("data-access", { timeout: 1000 }).catch(() => null);
/**
 * The app asks a running Biz environment again once its answer is a minute old (ACCESS_TTL_MS),
 * and the extension may take up to 25 s to answer: wait past both.
 */
async function waitAccess(id: string, want: string, timeoutMs = 100_000): Promise<{ seen: (string | null)[]; ms: number; text: string }> {
  const t0 = performance.now();
  const seen: (string | null)[] = [];
  for (;;) {
    const a = await access(id);
    if (seen.at(-1) !== a) seen.push(a);
    if (a === want) return { seen, ms: Math.round(performance.now() - t0), text: await row(page, id).locator("[data-access]").innerText() };
    if (performance.now() - t0 > timeoutMs) throw new Error(`access never became ${want}: ${seen.join(" > ")}`);
    await sleep(250);
  }
}

/** Ask the extension directly, as the app does (GET /access on its socket). */
async function extensionAccess(port: number): Promise<unknown> {
  const { stdout } = await run("curl", ["-sS", "--max-time", "25", "--unix-socket", bizSocket(port), "http://biz/access"]);
  return JSON.parse(stdout);
}

async function controlBiz(op: string): Promise<void> {
  await run("bash", [control, op], { timeout: 180_000 });
}

// --- The tray, over D-Bus (driver/tray.ts) ---

/** Each environment's top-level label. */
async function trayLabels(tray: Tray): Promise<string[]> {
  return environmentEntries(await trayMenu(tray)).map((e) => e.label);
}

// --- The scenario ---

let local!: Environment;
let biz!: Environment;

async function createBoth(): Promise<unknown> {
  const out: Record<string, unknown> = {};
  const confine = confineOff(projects);
  // Local, after selecting the engine on first run.
  await passEngineStep(page);
  await page.click("#choose-local");
  await page.waitForSelector("#create-form", { timeout: 5000 });
  await fillForm("F5 Local", firstPort);
  let t0 = performance.now();
  await page.click("#create-submit");
  out.local = { final: await follow(), ms: Math.round(performance.now() - t0) };
  assert.equal((out.local as { final: string }).final, "done", await page.locator("#create-local").innerText());
  passwords.set("F5 Local", await copyDonePassword(app, page));
  // Fyso Business: sign in in the person's browser, pick the project, create.
  await openNew();
  const before = (await openedUrls()).length;
  t0 = performance.now();
  await page.click("#choose-biz");
  const url = await opened(before + 1);
  const b = await browserPage();
  await b.goto(url);
  await b.waitForLoadState("networkidle").catch(() => {});
  const askedForPassword = await bizLoginIfAsked(b, url);
  await authorize(b);
  const choice = projectId ? `#biz-projects button[data-project-id="${projectId}"]` : "#biz-bring";
  await page.waitForSelector(choice, { timeout: 60_000 });
  await page.click(choice);
  await page.waitForSelector("#create-form", { timeout: 5000 });
  await page.waitForSelector("#create-biz-project:not([hidden])", { timeout: 5000 });
  await fillForm("F5 Biz", firstPort + 20);
  await page.click("#create-submit");
  out.biz = { askedForPassword, final: await follow(), ms: Math.round(performance.now() - t0) };
  assert.equal((out.biz as { final: string }).final, "done", await page.locator("#create-local").innerText());
  passwords.set("F5 Biz", await copyDonePassword(app, page));
  for (const generated of passwords.values()) replacements[generated] = "<password>";
  out.confineOffWrittenTo = await confine.stop();
  await page.click("#create-to-list");
  const registry = await readRegistry(home);
  assert.equal(registry.environments.length, 2);
  local = registry.environments.find((e) => e.origin.kind === "local")!;
  biz = registry.environments.find((e) => e.origin.kind === "biz")!;
  toStop.push(local.folder, biz.folder);
  assert.deepEqual({ ...biz.origin, organizationName: null }, { kind: "biz", bizUrl, organization, organizationName: null, account: null, projectId, projectName: projectId ? projectName : null });
  assert.equal(registry.current, null, "creating one does not make it current");
  out.registry = { environments: registry.environments.map((e) => ({ name: e.name, port: e.port, origin: e.origin.kind })) };
  out.running = { local: await waitState(page, local.id, "running", 120_000), biz: await waitState(page, biz.id, "running", 120_000) };
  out.bizAccess = await waitAccess(biz.id, "connected");
  out.extensionAnswer = await extensionAccess(biz.port);
  await shot(`${tag}-list.png`);
  return out;
}

/** Sign in once to each panel in the person's browser, as a person would on first use. */
async function signInPanels(): Promise<unknown> {
  const out: Record<string, unknown> = {};
  const b = await browserPage();
  for (const env of [local, biz]) {
    const panel = new URL((await readProjectInfo(env)).panelUrl).origin;
    const auth = panel.replace("://panel.", "://auth.");
    await b.goto(`${auth}/login`);
    const login = await b.evaluate(async (c) => (await fetch("/api/user/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) })).status, { username: "admin", password: passwords.get(env.name)! });
    assert.equal(login, 200, "local panel login");
    await b.goto(`${panel}/`);
    await b.waitForLoadState("networkidle").catch(() => {});
    const steps = [`panel login ${login}`];
    if (env.origin.kind === "biz") {
      const signIn = b.getByRole("button", { name: /Continuar con Fyso Biz/ });
      await signIn.waitFor({ timeout: 20_000 });
      steps.push("asked: Continuar con Fyso Biz");
      await signIn.click();
      await b.waitForURL((u) => u.origin === bizUrl, { timeout: 20_000 });
      if (await bizLoginIfAsked(b, new URL(new URL(b.url()).searchParams.get("next") ?? "/", bizUrl).href)) steps.push("Biz password");
      await authorize(b);
      steps.push("Biz consent");
      await b.waitForURL((u) => u.origin === panel, { timeout: 30_000 });
    }
    out[env.origin.kind] = steps;
  }
  return out;
}

/**
 * The Biz panel session outlives a restart: stop and start the environment from the window, then
 * reload the panel in the same browser. `/config/project.json` sits behind the policy (a live
 * `app:panel` answer), so a 200 there is the signed-in session, not a route always let through.
 */
async function restartKeepsPanel(): Promise<unknown> {
  const panel = new URL((await readProjectInfo(biz)).panelUrl).origin;
  await row(page, biz.id).locator('button[data-action="stop"]').click();
  const stop = await waitState(page, biz.id, "stopped", 120_000);
  const socketAfterStop = await exists(bizSocket(biz.port));
  await row(page, biz.id).locator('button[data-action="start"]').click();
  const start = await waitState(page, biz.id, "running", 240_000);
  const b = await browserPage();
  await b.goto(`${panel}/`);
  await b.waitForLoadState("networkidle").catch(() => {});
  await sleep(1000);
  const landed = new URL(b.url());
  const out = {
    stop,
    socketAfterStop,
    start,
    landedOn: `${landed.origin}${landed.pathname}`,
    bizSignInButton: await b.getByRole("button", { name: /Continuar con Fyso Biz/ }).isVisible().catch(() => false),
    control: await b.evaluate(async () => (await fetch("/config/project.json")).status),
  };
  assert.equal(out.socketAfterStop, false, "the panel socket is left behind after stop");
  assert.equal(landed.origin, panel, `the panel sent the browser elsewhere: ${out.landedOn}`);
  assert.equal(out.bizSignInButton, false, "the panel asks to sign in with Fyso Biz again");
  assert.equal(out.control, 200, "a policy-gated route refused the session");
  return out;
}

/** What opening a panel from the app shows in the person's browser now. */
async function openPanel(env: Environment): Promise<Record<string, unknown>> {
  const before = (await openedUrls()).length;
  await row(page, env.id).locator('button[data-action="open-panel"]').click();
  const url = await opened(before + 1);
  const panel = new URL((await readProjectInfo(env)).panelUrl).origin;
  assert.equal(new URL(url).origin, panel, "the app hands the panel's own URL to the system opener");
  const b = await browserPage();
  await b.goto(url);
  await b.waitForLoadState("networkidle").catch(() => {});
  await sleep(1000);
  const landed = new URL(b.url());
  const bizButton = await b.getByRole("button", { name: /Continuar con Fyso Biz/ }).isVisible().catch(() => false);
  const profile = env.origin.kind === "biz" ? await b.evaluate(async () => (await fetch("/api/ext/biz/profile/status")).status) : null;
  const out = { handedUrl: url, landedOn: `${landed.origin}${landed.pathname}`, title: await b.title(), signInPrompt: landed.origin !== panel || bizButton, profileStatus: profile };
  assert.equal(out.signInPrompt, false, `a sign-in prompt: ${JSON.stringify(out)}`);
  return out;
}

async function relaunch(): Promise<unknown> {
  const out: Record<string, unknown> = {};
  await quit();
  out.afterQuit = { localListeners: (await listeners(local.port)).length, bizListeners: (await listeners(biz.port)).length };
  assert.ok((out.afterQuit as { localListeners: number }).localListeners > 0 && (out.afterQuit as { bizListeners: number }).bizListeners > 0, "quitting the app left both environments running");
  out.launchToListMs = await launch();
  const rows = await page.locator("article[data-env-id]").evaluateAll((els) =>
    els.map((e) => ({ id: e.getAttribute("data-env-id"), text: (e as HTMLElement).innerText.split("\n").filter(Boolean).slice(0, 3).join(" | ") })),
  );
  out.rows = rows;
  assert.deepEqual(rows.map((r) => r.id), [local.id, biz.id]);
  assert.match(rows[0]!.text, /Local/);
  assert.match(rows[1]!.text, /Fyso Business/);
  out.states = { local: await waitState(page, local.id, "running", 30_000), biz: await waitState(page, biz.id, "running", 30_000) };
  out.bizAccess = await waitAccess(biz.id, "connected");
  await shot(`${tag}-relaunch.png`);
  return out;
}

/**
 * Moving between environments: both run, and each one's panel opens from its row in the window
 * and from its submenu in the tray, with that environment's own URL. Nothing to time: a click
 * only hands a URL to the system opener.
 */
async function moving(): Promise<unknown> {
  const fromWindow: Record<string, string> = {};
  for (const env of [local, biz]) {
    const before = (await openedUrls()).length;
    await row(page, env.id).locator('button[data-action="open-panel"]').click();
    fromWindow[env.origin.kind] = await opened(before + 1);
    assert.equal(new URL(fromWindow[env.origin.kind]!).origin, new URL((await readProjectInfo(env)).panelUrl).origin, `window: ${env.name} opened another panel`);
  }
  // Through the tray: the same D-Bus calls the GNOME extension makes.
  const tray = await trayItem(app.process().pid!);
  const labels = await trayLabels(tray);
  assert.ok(labels.every((l) => !l.startsWith("✓")), `an environment is marked in the tray: ${labels.join(" | ")}`);
  const fromTray: Record<string, string> = {};
  for (const env of [local, biz]) {
    const before = (await openedUrls()).length;
    await trayClick(tray, (label) => label.startsWith(`${env.name} · `), "Abrir panel");
    fromTray[env.origin.kind] = await opened(before + 1);
    assert.equal(new URL(fromTray[env.origin.kind]!).origin, new URL((await readProjectInfo(env)).panelUrl).origin, `tray: ${env.name} opened another panel`);
  }
  const states = { local: await row(page, local.id).locator("[data-state]").getAttribute("data-state"), biz: await row(page, biz.id).locator("[data-state]").getAttribute("data-state") };
  assert.deepEqual(states, { local: "running", biz: "running" }, "opening a panel starts and stops nothing");
  return { fromWindow, fromTray, trayLabels: labels, statesAfter: states, registryCurrent: (await readRegistry(home)).current };
}

async function panels(): Promise<unknown> {
  return { local: await openPanel(local), biz: await openPanel(biz) };
}

async function independence(): Promise<unknown> {
  await row(page, local.id).locator('button[data-action="stop"]').click();
  const stopped = await waitState(page, local.id, "stopped", 120_000);
  const out = {
    localStop: stopped,
    localListeners: await listeners(local.port),
    bizState: await row(page, biz.id).locator("[data-state]").getAttribute("data-state"),
    bizListeners: (await listeners(biz.port)).length,
  };
  assert.deepEqual(out.localListeners, []);
  assert.equal(out.bizState, "running");
  assert.ok(out.bizListeners > 0);
  return out;
}

async function lostAccess(): Promise<unknown> {
  const out: Record<string, unknown> = {};
  await controlBiz("revoke-level");
  try {
    out.window = await waitAccess(biz.id, "no-access");
    out.extensionAnswer = await extensionAccess(biz.port);
    out.trayLabel = (await trayLabels(await trayItem(app.process().pid!))).find((l) => l.includes("F5 Biz"));
    assert.match(String(out.trayLabel), /Sin acceso/);
    await shot(`${tag}-no-access.png`);
  } finally {
    await controlBiz("restore-level");
  }
  out.restored = await waitAccess(biz.id, "connected");
  return out;
}

async function outage(): Promise<unknown> {
  const out: Record<string, unknown> = {};
  await controlBiz("stop-biz");
  try {
    out.window = await waitAccess(biz.id, "unreachable");
    out.extensionAnswer = await extensionAccess(biz.port);
    out.trayLabel = (await trayLabels(await trayItem(app.process().pid!))).find((l) => l.includes("F5 Biz"));
    assert.doesNotMatch(String(out.trayLabel), /Sin acceso/);
    out.state = await row(page, biz.id).locator("[data-state]").getAttribute("data-state");
    await shot(`${tag}-unreachable.png`);
  } finally {
    await controlBiz("start-biz");
  }
  out.restored = await waitAccess(biz.id, "connected");
  return out;
}

/** Last, because it cannot be undone without reconnecting: Biz refuses the environment's grant. */
async function revokedGrant(): Promise<unknown> {
  const file = join(biz.folder, ".data", "ext", "biz", "oauth.json");
  const grant = JSON.parse(await readFile(file, "utf8")) as { clientId: string; refreshToken: string };
  const meta = (await (await fetch(`${bizUrl}/.well-known/oauth-authorization-server`)).json()) as { revocation_endpoint?: string; token_endpoint: string };
  const r = await fetch(meta.revocation_endpoint ?? meta.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: grant.refreshToken, token_type_hint: "refresh_token", client_id: grant.clientId }),
  });
  // Make the extension renew now instead of at its token's expiry.
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), expiresAt: 0 }), { mode: 0o600 });
  const out: Record<string, unknown> = { revocationStatus: r.status, window: await waitAccess(biz.id, "revoked"), extensionAnswer: await extensionAccess(biz.port) };
  result.revokedGrant = out; // kept as partial if the remedy fails
  await shot(`${tag}-revoked.png`);
  const remedy: Record<string, unknown> = {};
  out.remedy = remedy;
  // Recorded even when a step fails: what the panel offered is the finding then.
  await reconnect(remedy).catch((e: Error) => void (remedy.failed = e.message));
  out.restored = await waitAccess(biz.id, "connected");
  return out;
}

/** Whether `name` (a button or link) shows anywhere on the page, the extension's frame included. */
async function shown(b: Page, name: string): Promise<boolean> {
  for (const frame of b.frames()) if (await frame.getByRole("button", { name, exact: true }).or(frame.getByRole("link", { name, exact: true })).first().isVisible().catch(() => false)) return true;
  return false;
}

async function clickIn(b: Page, name: string): Promise<void> {
  for (const frame of b.frames()) {
    const target = frame.getByRole("button", { name, exact: true }).or(frame.getByRole("link", { name, exact: true })).first();
    if (await target.isVisible().catch(() => false)) return target.click();
  }
  throw new Error(`nothing named ${name} on the panel`);
}

/**
 * What the panel's Fyso Biz page offers once Biz refused the connection, and the remedy the app's
 * copy names, done as the person would: Desconectar, then Conectar con Fyso Business and consent.
 */
async function reconnect(out: Record<string, unknown>): Promise<void> {
  const panel = new URL((await readProjectInfo(biz)).panelUrl).origin;
  const b = await browserPage();
  await b.goto(`${panel}/#/extensions/biz/overview`);
  await b.waitForLoadState("networkidle").catch(() => {});
  await sleep(3000);
  const names = ["Desconectar", "Conectar con Fyso Business", "Volver a autorizar", "Volver a conectar Fyso Biz", "Conectar Fyso Biz", "Continuar con Fyso Biz"];
  const offered: Record<string, boolean> = {};
  for (const n of names) offered[n] = await shown(b, n);
  await b.screenshot({ path: join(evidence, `${tag}-revoked-panel.png`) });
  const steps: string[] = [];
  Object.assign(out, { offered, steps });
  await clickIn(b, "Desconectar");
  steps.push("Desconectar");
  for (let i = 0; i < 60 && !(await shown(b, "Conectar con Fyso Business")); i++) await sleep(500);
  out.afterDisconnect = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await shown(b, n)] as const)));
  await b.screenshot({ path: join(evidence, `${tag}-revoked-disconnected.png`) });
  await clickIn(b, "Conectar con Fyso Business");
  steps.push("Conectar con Fyso Business");
  await b.waitForURL((u) => u.origin === bizUrl, { timeout: 20_000 });
  if (await bizLoginIfAsked(b, new URL(new URL(b.url()).searchParams.get("next") ?? "/", bizUrl).href)) steps.push("Biz password");
  await authorize(b);
  steps.push("Biz consent");
  await b.waitForURL((u) => u.origin === panel, { timeout: 30_000 });
}

async function removal(): Promise<unknown> {
  // The local one is stopped: remove it from the list; its folder stays.
  await row(page, local.id).locator('button[data-action="remove"]').click();
  await page.waitForSelector(`article[data-env-id="${local.id}"]`, { state: "detached", timeout: 5000 });
  const registry = await readRegistry(home);
  const asked = await app.evaluate(() => (globalThis as { __asked?: string[] }).__asked ?? []);
  const out = {
    asked,
    listed: registry.environments.map((e) => e.name),
    dismissed: registry.dismissed,
    folderKept: await exists(join(local.folder, ".copier-answers.yml")),
    removeEnabledWhileRunning: await row(page, biz.id).locator('button[data-action="remove"]').isEnabled(),
  };
  assert.deepEqual(out.listed, ["F5 Biz"]);
  assert.deepEqual(out.dismissed, [local.folder]);
  assert.equal(out.folderKept, true);
  assert.equal(out.removeEnabledWhileRunning, false);
  await quit();
  await launch();
  (out as Record<string, unknown>).afterRelaunch = (await readRegistry(home)).environments.map((e) => e.name);
  assert.deepEqual((out as Record<string, unknown>).afterRelaunch, ["F5 Biz"], "the legacy reconcile did not bring it back");
  return out;
}

// --- Run ---

await mkdir(runDir, { recursive: true });
log(`run ${runDir}, extension ${extHead}${extDirty ? " (dirty checkout)" : ""}`);
assert.equal(extDirty, false, "the extension checkout has uncommitted changes, which a dev install would copy");
result.firstLaunchMs = await launch();
try {
  await check("createBoth", createBoth);
  if (!failures.length) {
    await check("signInPanels", signInPanels);
    await check("restartKeepsPanel", restartKeepsPanel);
    await check("relaunch", relaunch);
    await check("moving", moving);
    await check("panels", panels);
    await check("independence", independence);
    await check("lostAccess", lostAccess);
    await check("outage", outage);
    await check("revokedGrant", revokedGrant);
    await check("removal", removal);
  }
} finally {
  await quit();
  await (chrome as BrowserContext | null)?.close().catch(() => {});
  for (const folder of toStop) if (await exists(join(folder, "mise.toml"))) await mise(folder, ["run", "down"]);
  result.finishedAt = new Date().toISOString();
  result.afterStop = { listeners: { local: await listeners(firstPort), biz: await listeners(firstPort + 20) }, sockets: (await readdir("/tmp")).filter((n) => n.startsWith("fyso-") && (n.endsWith(`-${firstPort}.sock`) || n.endsWith(`-${firstPort + 20}.sock`))) };
  await writeFile(join(runDir, "app-output.log"), output.join(""));
  await saveEvidence();
  log(failures.length ? `FAILED: ${failures.join(", ")}` : "all passed");
  process.exit(failures.length ? 1 : 0);
}
