// An environment brought from Fyso Business end to end, against the fake Biz of driver/fake-biz.ts
// (no real account can sign in on a runner): the app's sign-in hands the authorization URL to the
// "browser" (here the driver follows it; the fake approves at once), the organization screen,
// the create form, the install and the extension's connection step. Then what a person relies on:
// the grant in the project, the access the list shows (the extension's /access verdict, read by
// the app), the panel's "Sign in with Fyso Biz" completing against the fake. Then the extension
// updated through the panel's own action (fyso-ext-install, MODE=update, to a new commit of the
// checkout) and its two scheduled workflows run once through Dagu, as the panel starts them; Stop
// and Start from the list. On Windows no window of the environment may show the whole time. One
// driver for Linux, macOS and Windows (natively there).
//
//   FYSO_SMOKE_DIR        an empty folder for this run's app data, projects and evidence
//   FYSO_LIVE_PORT        the port block to ask for (a multiple of 10)
//   FYSO_LIVE_APP         the packaged executable; unset, the development Electron of this folder
//   FYSO_EXT_BIZ_SOURCE   the fyso-ext-biz checkout to install (its committed HEAD)
//   FYSO_SOURCE/FYSO_REF  the template to generate from (passed to the app)
//   FYSO_LIVE_CONFINE     off: unconfined project and no preflight (development Electron only)
//   FYSO_LIVE_PLACEHOLDER_ENGINE  1 on a runner only: a placeholder Pi sign-in (see placeholderEngine)
//
// Evidence: <FYSO_SMOKE_DIR>/evidence/biz-<platform>.json, .png files, the create log and the
// project's logs. Tokens never reach it: the grant is recorded by its fields' presence only.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { readPending } from "../src/create/pending.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import { configureNativeMise, miseCommand } from "../src/environments/mise.ts";
import { PASSWORD_TASK, passwordFrom } from "../src/environments/password.ts";
import { answers } from "../src/registry/legacy.ts";
import type { Environment } from "../src/registry/model.ts";
import { readRegistry } from "../src/registry/store.ts";
import { FAKE_TEAM, startFakeBiz } from "./fake-biz.ts";
import { appLaunch, appRoot, confineMode, confineOff, http, packagedApp, passEngineStep, row, sandboxFlags, sleep, waitState, type Reply } from "./helpers.ts";
import { lastJson, panelSession, runStdout, runWorkflow, type WorkflowRun } from "./panel-actions.ts";
import { fromEnvironment, visibleWindows, watchWindows, type ShownWindow } from "./windows-watch.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see the header of driver/live-biz.ts)`);
  return value;
}

const dir = required("FYSO_SMOKE_DIR");
const port = required("FYSO_LIVE_PORT");
required("FYSO_EXT_BIZ_SOURCE");
const windows = process.platform === "win32";
const evidence = join(dir, "evidence");
const home = join(dir, "biz-home");
const projects = join(dir, "biz-projects");
const ORGANIZATION = "acme";
await mkdir(evidence, { recursive: true });
await mkdir(projects, { recursive: true });
// The driver runs project tasks as the app does: on Windows through the framework owner's native
// mise wrapper (the packaged app ships the same installer/windows files).
if (windows) configureNativeMise(join(appRoot, "..", "windows", "Invoke-FysoNativeMise.ps1"));
/** The panel password the app generated (#138), read back as its "Copy password" does. */
let PASSWORD = "";

// The department's Biz team, delivered by the extension's managed teams: on the engine the form
// chose (Pi on a runner, see placeholderEngine; Claude, the form's default, elsewhere).
const TEAM_MODEL = process.env.FYSO_LIVE_PLACEHOLDER_ENGINE === "1" ? "pi/openai-codex/gpt-6-luna" : "claude/claude-sonnet-5";
const biz = await startFakeBiz({ organization: ORGANIZATION, organizationName: "Acme", teamModel: TEAM_MODEL });
const result: Record<string, unknown> = { platform: process.platform, arch: process.arch, packaged: Boolean(packagedApp), confine: confineMode, fakeBiz: true };
const file = join(evidence, `biz-${process.platform}.json`);
const save = () => writeFile(file, JSON.stringify({ ...result, bizRequests: biz.requests, bizUnknown: biz.unknown, bizGranted: biz.granted, bizRevoked: biz.revoked }, null, 2) + "\n");

const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  FYSO_HOME: home,
  FYSO_LANG: "es",
  FYSO_BIZ_URL: biz.url,
  FYSO_BIZ_SIGN_IN_TIMEOUT_MS: "120000",
};
delete env.ELECTRON_RUN_AS_NODE;
if (!windows) env.XDG_STATE_HOME = join(dir, "biz-state");
if (confineMode === "off") env.FYSO_DESKTOP_SKIP_PREFLIGHT = "1";
const sandbox = windows ? { flags: [] as string[] } : await sandboxFlags();

async function launch(): Promise<ElectronApplication> {
  const app = await electron.launch({ ...appLaunch(sandbox.flags), env, timeout: 60_000 });
  await app.evaluate(({ dialog, shell }, folder) => {
    const g = globalThis as { __opened?: string[] };
    g.__opened = [];
    // The system browser and the folder dialog are played by the driver.
    shell.openExternal = async (url: string) => void g.__opened!.push(url);
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  }, projects);
  return app;
}

/** Quit the app and wait for its process (a stack it started may hold its output open). */
async function quit(app: ElectronApplication): Promise<void> {
  const child = app.process();
  const exited = child.exitCode !== null ? Promise.resolve() : new Promise<void>((r) => child.once("exit", () => r()));
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  const ok = await Promise.race([exited.then(() => true), sleep(20_000).then(() => false)]);
  if (!ok && child.pid) {
    if (windows) await promisify(execFile)("taskkill.exe", ["/PID", String(child.pid), "/F"], { windowsHide: true }).catch(() => {});
    else child.kill("SIGKILL");
  }
}

async function opened(app: ElectronApplication): Promise<string> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const [url] = await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
    if (url) return url;
    assert.ok(Date.now() < deadline, "the app never handed a URL to the browser");
    await sleep(200);
  }
}

async function waitBiz(page: Page, want: string, timeoutMs = 60_000): Promise<void> {
  const t0 = performance.now();
  for (;;) {
    const s = await page.getAttribute("#biz-flow", "data-biz");
    if (s === want) return;
    if (s === "failed") throw new Error(`Biz flow failed: ${await page.locator('[data-biz-view="failed"]').innerText().catch(() => "")}`);
    assert.ok(performance.now() - t0 < timeoutMs, `Biz flow stuck in ${s}, waiting for ${want}`);
    await sleep(200);
  }
}

/** Follow the create view to its end, noting when each stage starts. */
async function follow(page: Page): Promise<{ final: string; seconds: number; stages: { stage: string; atS: number }[] }> {
  const t0 = performance.now();
  const stages: { stage: string; atS: number }[] = [];
  let seenRunning = false;
  for (;;) {
    const state = (await page.getAttribute("#create-local", "data-create")) ?? "";
    const stage = await page.locator("#create-stages li.now").getAttribute("data-stage", { timeout: 1000 }).catch(() => null);
    const atS = Math.round((performance.now() - t0) / 1000);
    if (stage && stages.at(-1)?.stage !== stage) {
      stages.push({ stage, atS });
      watch?.mark(`create: ${stage}`);
      console.log(`stage ${stage} at ${atS} s`);
    }
    seenRunning ||= state === "running";
    if (state !== "running" && (seenRunning || atS > 10)) return { final: state, seconds: atS, stages };
    assert.ok(atS < 100 * 60, "the create still runs after 100 minutes");
    await sleep(2000);
  }
}

/** The access line the list shows for the environment, once it shows one. */
async function accessShown(page: Page, id: string, want: string, timeoutMs: number): Promise<{ seen: string[]; ms: number }> {
  const t0 = performance.now();
  const seen: string[] = [];
  for (;;) {
    const access = await row(page, id).locator("[data-access]").getAttribute("data-access", { timeout: 1000 }).catch(() => null);
    if (access && seen.at(-1) !== access) seen.push(access);
    if (access === want) return { seen, ms: Math.round(performance.now() - t0) };
    assert.ok(performance.now() - t0 < timeoutMs, `the list showed access ${seen.join(" > ") || "nothing"}, waiting for ${want}`);
    await sleep(1000);
  }
}

const cookiesOf = (reply: Reply) => ([] as string[]).concat(reply.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]!);
const jar = (cookies: string[]) => cookies.filter((c) => !/=$/.test(c)).join("; ");

/**
 * The panel's "Sign in with Fyso Biz" as a browser does it: the panel session, the sign-in page,
 * the form's POST (303 to Biz), Biz's approval (302 back), the callback (303 to the panel page
 * with the Biz session), then the session's status.
 */
let panelCookie = "";
async function panelBizSignIn(environment: Environment): Promise<Record<string, unknown>> {
  const info = await readProjectInfo(environment);
  const panel = new URL(info.panelUrl);
  const domain = panel.hostname.replace(/^panel\./, "");
  const browser = { "User-Agent": "Mozilla/5.0 Chrome/130.0.0.0", Accept: "text/html" };
  const user = answers(await readFile(join(environment.folder, ".copier-answers.yml"), "utf8")).get("admin_user") || "admin";
  if (!PASSWORD) PASSWORD = await readPassword(environment.folder);
  const login = await http(environment.port, `auth.${domain}`, "/api/user/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: user, password: PASSWORD }),
  });
  const session = cookiesOf(login);
  const out: Record<string, unknown> = { panelLogin: login.status };
  const page = await http(environment.port, panel.hostname, "/extensions/biz/sign-in", { headers: { ...browser, Cookie: jar(session) } });
  out.signInPage = page.status;
  out.signInPageHasForm = /action="\/api\/ext\/biz\/profile\/login"/.test(page.body);
  const origin = `${panel.protocol}//${panel.host}`;
  const post = await http(environment.port, panel.hostname, "/api/ext/biz/profile/login", {
    method: "POST",
    headers: { ...browser, Cookie: jar(session), Origin: origin, "Sec-Fetch-Site": "same-origin", "Content-Length": "0" },
  });
  out.loginPost = post.status;
  const toBiz = String(post.headers.location ?? "");
  out.redirectedToBiz = toBiz.startsWith(`${biz.url}/oauth/authorize?`);
  out.scope = toBiz ? new URL(toBiz).searchParams.get("scope") : null;
  const binding = cookiesOf(post);
  const approved = await fetch(toBiz, { redirect: "manual" });
  const back = new URL(approved.headers.get("location") ?? "", origin);
  out.bizApproved = approved.status;
  out.backToPanel = `${back.origin}${back.pathname}`;
  const callback = await http(environment.port, back.hostname, `${back.pathname}${back.search}`, { headers: { ...browser, Cookie: jar([...session, ...binding]), "Sec-Fetch-Site": "cross-site" } });
  out.callback = callback.status;
  out.callbackLocation = callback.headers.location ?? null;
  const bizSession = cookiesOf(callback);
  // What the panel's own requests carry from here on (never written to the evidence).
  panelCookie = jar([...session, ...bizSession]);
  out.bizSessionCookie = bizSession.some((c) => /fyso_biz_profile=/.test(c) && !/=$/.test(c));
  const status = await http(environment.port, panel.hostname, "/api/ext/biz/profile/status", {
    headers: { "User-Agent": browser["User-Agent"], Accept: "application/json", Cookie: jar([...session, ...bizSession]), "Sec-Fetch-Site": "same-origin" },
  });
  out.profileStatus = status.status;
  try {
    const body = JSON.parse(status.body) as Record<string, unknown>;
    out.profileSignedIn = body.signedIn ?? body.connected ?? body.authenticated ?? null;
    out.profileStatusKeys = Object.keys(body).sort();
  } catch {
    out.profileStatusBody = status.body.slice(0, 200);
  }
  return out;
}

/** The grant the create handed to the project: where the extension reads it, from this Biz. */
async function grantFacts(folder: string): Promise<Record<string, unknown>> {
  const raw = JSON.parse(await readFile(join(folder, ".data", "ext", "biz", "oauth.json"), "utf8")) as Record<string, unknown>;
  return {
    origin: raw.origin === biz.url ? "<fake-biz>" : raw.origin,
    clientId: typeof raw.clientId === "string" && raw.clientId.length > 0,
    accessToken: typeof raw.accessToken === "string" && raw.accessToken.length > 0,
    refreshToken: typeof raw.refreshToken === "string" && raw.refreshToken.length > 0,
  };
}

async function keepLogs(environment: Environment | null, log: string | null): Promise<void> {
  const scrub = (text: string) => (PASSWORD ? text.replaceAll(PASSWORD, "<password>") : text).replace(/fake_(at|rt|code)_[A-Za-z0-9_-]+/g, "fake_$1_<redacted>");
  if (log) await writeFile(join(evidence, "biz-create.log"), scrub(await readFile(log, "utf8").catch(() => ""))).catch(() => {});
  const folder = environment?.folder ?? (await readdir(projects).then((n) => (n[0] ? join(projects, n[0]) : null), () => null));
  if (!folder) return;
  for (const sub of ["logs", join("windows-supervisor")]) {
    const from = join(folder, ".data", sub);
    for (const name of await readdir(from).catch(() => [] as string[])) {
      if (/token|stack\.yaml|endpoints/i.test(name)) continue; // credentials
      const text = await readFile(join(from, name), "utf8").catch(() => null);
      if (text !== null) {
        await mkdir(join(evidence, "biz-project-logs", sub), { recursive: true });
        await writeFile(join(evidence, "biz-project-logs", sub, name), scrub(text));
      }
    }
  }
  await cp(join(folder, ".copier-answers.ext-biz.yml"), join(evidence, "biz-project-logs", "copier-answers.ext-biz.yml")).catch(() => {});
  // Dagu's run logs (Bot Architect, the extension's workflows): what a failed step said.
  const runs = join(folder, ".data", "dagu", "logs");
  for (const entry of await readdir(runs, { recursive: true }).catch(() => [] as string[])) {
    const file = join(runs, entry);
    if (!/\.(log|out|err)$/i.test(entry) || /token|secret/i.test(entry)) continue;
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null || text.length > 256_000) continue;
    const to = join(evidence, "biz-project-logs", "dagu-runs", entry);
    await mkdir(join(to, ".."), { recursive: true });
    await writeFile(to, scrub(text));
  }
}

/**
 * A runner has no coding engine signed in. Doctor (Linux and macOS) wants one, and the extension's
 * connection step creates its Biz Partner bot on an engine OpenMausBot lists as available, as after
 * a person's sign-in. A placeholder Pi credential (never used for a model call here) stands for
 * that sign-in: in the runner's home on Linux and macOS, in the project's OpenMausBot profile on
 * native Windows (its OpenMausBot runs with that folder as home), written as soon as the project
 * folder exists, before its start. Never on a person's machine: only with
 * FYSO_LIVE_PLACEHOLDER_ENGINE=1, and never over an existing file.
 */
const PI_PLACEHOLDER = JSON.stringify({ "openai-codex": { type: "oauth", access: "placeholder", refresh: "placeholder", expires: 4102444800000, accountId: "placeholder" } });
async function writePlaceholder(file: string): Promise<boolean> {
  if (await access(file).then(() => true, () => false)) return false;
  await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  await writeFile(file, PI_PLACEHOLDER, { mode: 0o600, flag: "wx" });
  return true;
}
function placeholderEngine(): { stop: () => Promise<string[]> } {
  if (process.env.FYSO_LIVE_PLACEHOLDER_ENGINE !== "1") return { stop: async () => [] };
  const wrote: string[] = [];
  let stopped = false;
  const loop = (async () => {
    if (!windows && (await writePlaceholder(join(homedir(), ".pi", "agent", "auth.json")))) wrote.push("<home>/.pi/agent/auth.json");
    while (windows && !stopped) {
      for (const name of await readdir(projects).catch(() => [] as string[])) {
        const file = join(projects, name, ".data", "omb-profile", ".pi", "agent", "auth.json");
        if (!wrote.includes(name) && (await access(join(projects, name, ".copier-answers.yml")).then(() => true, () => false)) && (await writePlaceholder(file))) wrote.push(name);
      }
      await sleep(500);
    }
  })();
  return { stop: async () => ((stopped = true), await loop, wrote) };
}

/** A step's `output` value (Dagu names it as declared, or in lower case), parsed as the JSON it printed. */
const outputJson = (run: WorkflowRun, name: string) => lastJson(String(run.outputs[name] ?? run.outputs[name.toLowerCase()] ?? ""));

/**
 * A new commit of the extension checkout the project installed from (its `.data/src` link), so
 * the panel's update has something to bring: one file in the extension's own folder.
 */
async function newExtensionCommit(): Promise<string> {
  const source = process.env.FYSO_EXT_BIZ_SOURCE!;
  const git = (args: string[]) => promisify(execFile)("git", ["-C", source, "-c", "user.name=Fyso CI", "-c", "user.email=ci@example.invalid", ...args], { windowsHide: true });
  await writeFile(join(source, "extensions", "biz", "ci-update.txt"), "Delivered by the panel's extension update in CI.\n");
  await git(["add", "extensions/biz/ci-update.txt"]);
  await git(["commit", "-q", "-m", "ci: a change for the panel's update"]);
  return (await git(["rev-parse", "--short", "HEAD"])).stdout.trim();
}

/**
 * The extension updated through the panel (fyso-ext-install, as its Extensions screen asks), then
 * its scheduled workflows run once as the panel starts them: the dispatch (no target configured:
 * it reports that and succeeds) and the organization sync. Each must succeed and print its JSON:
 * a step that never ran its program (a Bash script handed to Windows' file association) prints
 * nothing.
 */
async function panelExtensionChecks(environment: Environment, page: Page): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  // The panel of a Biz-bound project admits its API only with the person's Biz session (the
  // extension's project-access policy): sign in as the person does, then use both cookies.
  await panelBizSignIn(environment);
  const session = { ...(await panelSession(environment, PASSWORD)), cookie: panelCookie };
  // The catalog install (ext.cjs apply add) commits the extension's files; the checkout install this
  // driver uses (ext:add) leaves them for the person to commit. Commit them as the catalog does, so
  // the update runs on what a person has.
  const project = (args: string[]) => promisify(execFile)("git", ["-C", environment.folder, "-c", "user.name=Fyso CI", "-c", "user.email=ci@example.invalid", ...args], { windowsHide: true });
  await project(["add", "--", ".copier-answers.ext-biz.yml", ".config/mise/conf.d/ext-biz.toml", "extensions/biz", "project/workflows"]);
  await project(["commit", "-q", "-m", "ext: add biz", "--", ".copier-answers.ext-biz.yml", ".config/mise/conf.d/ext-biz.toml", "extensions/biz", "project/workflows"]).catch(() => {});
  out.newCommit = await newExtensionCommit();
  watch?.mark("panel: extension update");
  const update = await runWorkflow(session, "fyso-ext-install", { ID: "biz", MODE: "update" }, 15 * 60_000);
  out.update = { ...update, outputs: undefined, result: outputJson(update, "RESULT") };
  out.deliveredFile = await access(join(environment.folder, "extensions", "biz", "ci-update.txt")).then(() => true, () => false);
  out.accessAfterUpdate = await accessShown(page, environment.id, "connected", 4 * 60_000);
  out.signInPageAfterUpdate = (await panelBizSignIn(environment)).signInPage;
  watch?.mark("panel: scheduled workflows");
  await panelBizSignIn(environment);
  session.cookie = panelCookie;
  const dispatch = await runWorkflow(session, "ext-biz-dispatch", null, 5 * 60_000);
  out.dispatch = { ...dispatch, outputs: undefined, printed: lastJson(await runStdout(environment.folder, "ext-biz-dispatch", dispatch.runId)) };
  const sync = await runWorkflow(session, "ext-biz-sync", null, 10 * 60_000);
  out.sync = { ...sync, outputs: undefined, result: outputJson(sync, "RESULT") ?? lastJson(await runStdout(environment.folder, "ext-biz-sync", sync.runId)) };
  // The panel's setup check (panel-actions.cjs check), then the extension's own check as
  // `mise run doctor` runs it (extensions.cjs doctors: one `<ok|failed> <file>` line each).
  watch?.mark("panel: setup check and extension check");
  const check = await runWorkflow(session, "fyso-setup-check", null, 5 * 60_000);
  out.setupCheck = { ...check, outputs: undefined, result: outputJson(check, "CHECK") };
  out.doctors = await extensionChecks(environment.folder);
  return out;
}

/**
 * The generated panel password, read as "Copy password" reads it (the project's
 * `mise run web-auth:password`, readPanelPassword's task and parsing), with a longer time limit
 * and, when it fails, its exit and the end of its stderr in the evidence (never stdout).
 */
async function readPassword(folder: string): Promise<string> {
  const { command, args } = miseCommand(PASSWORD_TASK);
  const ran = await promisify(execFile)(command, args, { cwd: folder, windowsHide: true, timeout: 5 * 60_000 }).then(
    ({ stdout, stderr }) => ({ code: 0 as number | string | null, stdout, stderr, killed: false }),
    (e: { code?: number | string; stdout?: string; stderr?: string; killed?: boolean }) => ({ code: e.code ?? null, stdout: "", stderr: String(e.stderr ?? ""), killed: Boolean(e.killed) }),
  );
  const read = passwordFrom(typeof ran.code === "number" ? ran.code : null, ran.stdout, ran.stderr);
  if (read.kind !== "read") {
    result.passwordRead = { kind: read.kind, code: ran.code, killed: ran.killed, stderrTail: ran.stderr.slice(-1500) };
    await save();
  }
  assert.equal(read.kind, "read", "the project keeps the generated panel password");
  return read.kind === "read" ? read.password : "";
}

/** `mise exec -- node framework/scripts/extensions.cjs doctors` in the project, with the mise the app runs. */
async function extensionChecks(folder: string): Promise<string[]> {
  const { command, args } = miseCommand(["exec", "--", "node", "framework/scripts/extensions.cjs", "doctors"]);
  return promisify(execFile)(command, args, { cwd: folder, windowsHide: true, timeout: 5 * 60_000 })
    .then(({ stdout }) => stdout.split(/\r?\n/).filter(Boolean), (e: { stdout?: string; message: string }) => [...String(e.stdout ?? "").split(/\r?\n/).filter(Boolean), `error: ${e.message.split("\n")[0]}`]);
}

// Windows: the desktop before the app starts, then every few seconds until the end.
const baseline: ShownWindow[] = windows ? await visibleWindows() : [];
// An empty desktop means the enumeration itself failed (Explorer always has a window): no vacuous pass.
assert.ok(!windows || baseline.length > 0, "no visible window enumerated on the desktop");
const watch = windows ? watchWindows(baseline) : null;

const unconfined = confineOff(projects);
const placeholder = placeholderEngine();
let environment: Environment | null = null;
let createLog: string | null = null;
const app = await launch();
try {
  const page = await app.firstWindow();
  await page.waitForSelector('#list[data-ready="true"]', { state: "attached", timeout: 30_000 });
  if (await page.locator("#new-view").isHidden()) await page.click("#new");
  await page.waitForSelector("#new-choice:not([hidden])", { timeout: 15_000 });
  await page.screenshot({ path: join(evidence, "biz-choice.png") });
  await page.click("#choose-biz");
  const url = await opened(app);
  assert.ok(url.startsWith(`${biz.url}/oauth/authorize?`), "the browser gets Biz's authorization page");
  result.authorizeScope = new URL(url).searchParams.get("scope");
  // The browser: Biz approves and sends it back to the app's loopback callback.
  const browser = await fetch(url);
  result.browserLanded = browser.status;
  await waitBiz(page, "organization");
  result.organizationScreen = {
    title: await page.locator("#biz-org-title").innerText(),
    access: await page.locator("#biz-org-access").innerText(),
    departments: await page.locator("#biz-departments li").allInnerTexts(),
  };
  await page.screenshot({ path: join(evidence, "biz-organization.png") });
  await page.click("#biz-bring");
  // The AI engine step (D100) comes before the form, for Fyso Business creates too.
  await passEngineStep(page);
  await page.waitForSelector("#create-biz-project:not([hidden])", { timeout: 10_000 });
  result.banner = await page.locator("#create-biz-project-text").innerText();
  await page.click("#create-choose");
  await page.fill('input[name="name"]', "CI Biz");
  if (process.env.FYSO_LIVE_PLACEHOLDER_ENGINE === "1") await page.check('input[name="engine"][value="pi"]');
  // No panel user and no password to type (#138): the app generates the password.
  await page.fill('input[name="port"]', port);
  await page.screenshot({ path: join(evidence, "biz-form.png") });
  await page.click("#create-submit");
  const create = await follow(page);
  result.create = create;
  await page.screenshot({ path: join(evidence, "biz-create-end.png") });
  result.view = (await page.locator("#create-local").innerText()).split("\n").filter(Boolean).slice(0, 40);
  const pending = await readPending(home);
  result.pending = pending && { outcome: pending.outcome, phase: pending.phase, failedStep: pending.failedStep, checks: pending.checks ?? [] };
  const logs = join(home, "logs");
  const newest = (await readdir(logs).catch(() => [] as string[])).filter((f) => f.startsWith("create-")).sort().at(-1);
  createLog = pending?.log ?? (newest ? join(logs, newest) : null);
  assert.equal(create.final, "done", `the create ended as ${create.final}`);
  environment = (await readRegistry(home)).environments[0] ?? null;
  assert.ok(environment, "nothing was registered");
  assert.equal(environment.origin.kind, "biz", "registered as a local environment");
  result.environment = { origin: { ...environment.origin, bizUrl: "<fake-biz>" }, port: environment.port, distribution: environment.distribution ?? null };
  result.grant = await grantFacts(environment.folder);
  assert.deepEqual(result.grant, { origin: "<fake-biz>", clientId: true, accessToken: true, refreshToken: true }, "the project holds the grant");
  // Managed teams: the Biz team's bot is in the project's team file, recorded as managed by Biz.
  const teamFile = await readFile(join(environment.folder, "project", "bots", "team.yaml"), "utf8");
  const managed = await readFile(join(environment.folder, "project", "bots", "managed.json"), "utf8").catch(() => "");
  result.managedTeam = { botInTeamFile: teamFile.includes(`name: ${FAKE_TEAM.bot}`), departmentInTeamFile: teamFile.includes(`name: ${FAKE_TEAM.name}`), recordedAsManaged: managed.includes(FAKE_TEAM.bot) };
  assert.deepEqual(result.managedTeam, { botInTeamFile: true, departmentInTeamFile: true, recordedAsManaged: true }, "the Biz team was delivered");
  result.extensionAnswers = (await readFile(join(environment.folder, ".copier-answers.ext-biz.yml"), "utf8")).split("\n").filter((l) => /^(_commit|biz_access_organization|biz_url):/.test(l)).map((l) => l.replace(biz.url, "<fake-biz>"));
  // The list: the extension's /access verdict as the app reads it, the panel's Biz sign-in, Stop and Start.
  await page.click("#create-to-list").catch(() => {});
  const list: Record<string, unknown> = {};
  result.list = list;
  list.running = await waitState(page, environment.id, "running", 3 * 60_000);
  list.access = await accessShown(page, environment.id, "connected", 4 * 60_000);
  await page.screenshot({ path: join(evidence, "biz-list-connected.png") });
  list.panelSignIn = await panelBizSignIn(environment);
  const signIn = list.panelSignIn as Record<string, unknown>;
  assert.equal(signIn.signInPage, 200, "the panel's Fyso Biz sign-in page");
  assert.equal(signIn.loginPost, 303, "the sign-in form's POST");
  assert.equal(signIn.redirectedToBiz, true, "the sign-in goes to Biz");
  assert.equal(signIn.callback, 303, "the callback from Biz");
  assert.equal(signIn.bizSessionCookie, true, "the Biz session after the callback");
  list.panelExtension = await panelExtensionChecks(environment, page);
  const checks = list.panelExtension as { update: { statusLabel: string; result: Record<string, unknown> | null }; deliveredFile: boolean; signInPageAfterUpdate: number; dispatch: { statusLabel: string; printed: Record<string, unknown> | null }; sync: { statusLabel: string; result: Record<string, unknown> | null } };
  assert.equal(checks.update.statusLabel, "succeeded", "the panel's extension update");
  assert.equal(checks.update.result?.mode, "update", "the update's result");
  assert.equal(checks.update.result?.changed, true, "the update brought the new commit");
  assert.equal(checks.deliveredFile, true, "the new commit's file is in the project");
  assert.equal(checks.signInPageAfterUpdate, 200, "the extension serves after the update");
  assert.equal(checks.dispatch.statusLabel, "succeeded", "the scheduled dispatch");
  assert.equal(typeof checks.dispatch.printed?.enabled, "boolean", "the dispatch ran and printed its result");
  assert.equal(checks.sync.statusLabel, "succeeded", "the scheduled sync");
  assert.equal(typeof checks.sync.result?.status, "string", "the sync ran and printed its result");
  const setup = (list.panelExtension as { setupCheck: { statusLabel: string; result: Record<string, unknown> | null }; doctors: string[] });
  assert.equal(setup.setupCheck.statusLabel, "succeeded", "the panel's setup check");
  assert.ok(setup.setupCheck.result && "checkedAt" in setup.setupCheck.result, "the setup check printed its result");
  assert.deepEqual(setup.doctors, ["ok extensions/biz/doctor.cjs"], "the extension's check through its launcher");
  watch?.mark("list: Stop and Start");
  await row(page, environment.id).locator('button[data-action="stop"]').click();
  list.stop = await waitState(page, environment.id, "stopped", 3 * 60_000);
  await row(page, environment.id).locator('button[data-action="start"]').click();
  list.start = await waitState(page, environment.id, "running", 6 * 60_000);
  list.accessAfterStart = await accessShown(page, environment.id, "connected", 4 * 60_000);
  list.signInPageAfterStart = (await panelBizSignIn(environment)).signInPage;
  await row(page, environment.id).locator('button[data-action="stop"]').click();
  list.stopAgain = await waitState(page, environment.id, "stopped", 3 * 60_000);
  assert.deepEqual(biz.unknown, [], "the fake Biz got requests it does not know");
} catch (error) {
  result.error = (error as Error).stack ?? String(error);
  throw error;
} finally {
  if (watch) result.windowsSeen = await watch.stop();
  await keepLogs(environment, createLog).catch(() => {});
  result.unconfinedProjects = (await unconfined.stop()).length;
  result.placeholderEngine = await placeholder.stop();
  await save();
  await quit(app);
  await biz.close();
}
console.log(`biz create: ${JSON.stringify((result.create as { final: string }).final)}; list: ${JSON.stringify(result.list)}`);
if (windows) {
  const shown = (result.windowsSeen as { seen: (ShownWindow & { at: string })[] }).seen.filter(fromEnvironment);
  assert.deepEqual(shown.map((w) => `${w.at}: ${w.process} [${w.className}] ${w.title}`), [], "a window of the environment showed");
}
