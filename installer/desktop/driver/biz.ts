// Live checks for plan step F4: bringing an environment from Fyso Business, driven through
// Playwright's Electron support against a local Biz. Each run gets its own FYSO_HOME,
// XDG_STATE_HOME and project folder in a disposable workspace, and explicit port blocks.
//
// In production the app hands the authorization URL to the system browser. Here
// shell.openExternal is replaced by a recorder, and the driver opens the URL in a browser window
// of its own (a separate, persistent partition, kept for the whole run so a second import finds
// a live Biz web session), where it signs in and clicks "Autorizar" as the person would.
//
//   FYSO_LIVE_WORKSPACE        disposable workspace (a run folder f4-<time> is made inside)
//   FYSO_LIVE_PORT             first port block (default 9600; each environment takes the next 20)
//   FYSO_BIZ_URL               the local Biz origin (passed to the app)
//   FYSO_EXT_BIZ_SOURCE        fyso-ext-biz checkout to install (passed to the app)
//   FYSO_LIVE_BIZ_EMAIL / _PASSWORD      person A (an admin of the organization; legacy: owner,
//                                        level with the workflow capability)
//   FYSO_LIVE_BIZ_EMAIL_B / _PASSWORD_B  person B (a department member, not admin; legacy: level without it)
//   FYSO_LIVE_BIZ_EMAIL_C / _PASSWORD_C  person C (no department, not admin: cannot authorize the app)
//   FYSO_LIVE_BIZ_EMAIL_D / _PASSWORD_D  person D (signs in, but Biz then refuses their grant)
//   FYSO_LIVE_BIZ_LOGIN        path of the local Biz's JSON password login, used from its login
//                              page in place of typing the password
//   FYSO_LIVE_BIZ_RESTART      optional script that restarts the local Biz for another person
//                              (KEY=VALUE arguments), for a local Biz that serves one at a time
//   FYSO_LIVE_ORGANIZATION / _NAME  the organization slug and the display name Biz gives it
//   FYSO_LIVE_PROJECT          legacy (a Biz without departments): the seeded project id; unset,
//                              the environment is bound to the organization only
//   FYSO_LIVE_PROJECT_NAME     legacy: its name
//   FYSO_LIVE_WORKFLOW         the workflow id of the capability A has and B lacks (default demo)
//   FYSO_LIVE_SCENARIOS        comma list of cancel-sign-in,bring,panel,member,no-departments,refused,
//                              second,permissions,cancel-install
//   FYSO_LIVE_TAG              prefix of the evidence files (default f4)
//   FYSO_LIVE_CONFINE          on (default) or off; see confineMode in driver/helpers.ts
//
// Development only, said so in the evidence: the FYSO_BIZ_URL and FYSO_EXT_BIZ_SOURCE overrides,
// and with FYSO_LIVE_CONFINE=off the preflight skip and FYSO_CONFINE=off, as in F3.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { readPending } from "../src/create/pending.ts";
import { answers } from "../src/registry/legacy.ts";
import { readRegistry } from "../src/registry/store.ts";
import type { Environment } from "../src/registry/model.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import { bizSocket } from "../src/environments/access.ts";
import { askSocket } from "../src/environments/probe.ts";
import { appLaunch, confineMode, confineOff, confinementProof, copyDonePassword, executablePath, exists, listeners, log, passEngineStep, repo, required, row, run, runEvidence as evidence, sandboxFlags, scrubber, sleep, waitState } from "./helpers.ts";

const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/biz.ts"));
const bizUrl = required("FYSO_BIZ_URL", "driver/biz.ts").replace(/\/$/, "");
const extSource = required("FYSO_EXT_BIZ_SOURCE", "driver/biz.ts");
type Person = { email: string; password: string; tag: string };
const person = (suffix: string, tag: string): Person => ({ email: process.env[`FYSO_LIVE_BIZ_EMAIL${suffix}`] ?? "", password: process.env[`FYSO_LIVE_BIZ_PASSWORD${suffix}`] ?? "", tag });
const personA: Person = { ...person("", "a"), email: required("FYSO_LIVE_BIZ_EMAIL", "driver/biz.ts"), password: required("FYSO_LIVE_BIZ_PASSWORD", "driver/biz.ts") };
const personB = person("_B", "b");
const personC = person("_C", "c");
const personD = person("_D", "d");
const projectId = process.env.FYSO_LIVE_PROJECT || null;
const organization = required("FYSO_LIVE_ORGANIZATION", "driver/biz.ts");
const organizationName = process.env.FYSO_LIVE_ORGANIZATION_NAME || null;
const tag = process.env.FYSO_LIVE_TAG || "f4";
const projectName = process.env.FYSO_LIVE_PROJECT_NAME || null;
const workflow = process.env.FYSO_LIVE_WORKFLOW || "demo";
const restartBiz = process.env.FYSO_LIVE_BIZ_RESTART ?? "";
const firstPort = Number(process.env.FYSO_LIVE_PORT || 9600);
const scenarios = new Set((process.env.FYSO_LIVE_SCENARIOS || "cancel-sign-in,bring,second,permissions,cancel-install").split(","));
const runDir = join(workspace, `f4-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const ref = (await run("git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
const described = (await run("git", ["-C", repo, "describe", "--tags", "--always", ref])).stdout.trim();
const extHead = (await run("git", ["-C", extSource, "rev-parse", "HEAD"])).stdout.trim();
const extDescribed = (await run("git", ["-C", extSource, "describe", "--tags", "--always", extHead])).stdout.trim();
// A dev install copies uncommitted changes too: the recorded head would not be what ran.
assert.equal((await run("git", ["-C", extSource, "status", "--porcelain"])).stdout.trim(), "", "the extension checkout has uncommitted changes");
/** Each environment's generated panel password by name, from "Copy password" on the done screen. */
const passwords = new Map<string, string>();
const sandbox = await sandboxFlags();
let nextPort = firstPort;
const takePort = () => ((nextPort += 20), nextPort - 20);

const result: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  source: { framework: "<repo>", ref, described },
  extension: { source: "<ext-checkout>", head: extHead, described: extDescribed },
  biz: bizUrl,
  chromiumOsSandbox: sandbox.label,
  confine: confineMode,
  devOnly: `${confineMode === "off" ? "FYSO_DESKTOP_SKIP_PREFLIGHT=1, FYSO_CONFINE=off written by the driver, " : ""}FYSO_BIZ_URL and FYSO_EXT_BIZ_SOURCE overrides`,
};
const replacements: Record<string, string> = {
  [runDir]: "<run>",
  [workspace]: "<spike-workspace>",
  [repo]: "<repo>",
  [extSource]: "<ext-checkout>",
  ...Object.fromEntries([personA, personB, personC, personD].filter((p) => p.password).map((p) => [p.password, `<biz-password-${p.tag}>`])),
};
const scrub = (value: unknown) => scrubber(replacements)(value);
const failures: string[] = [];
const toStop: { folder: string }[] = [];

const home = join(runDir, "app", "home");
const state = join(runDir, "app", "state");
const projects = join(runDir, "app", "projects");
replacements[home] = "<run>/app/<fyso-home>";
const projectEnv = { ...process.env, XDG_STATE_HOME: state };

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
  await saveEvidence(); // after every check, so a later hang loses nothing
}

async function saveEvidence(): Promise<void> {
  const { appOutput: _skip, ...rest } = result as { appOutput?: unknown };
  await writeFile(join(evidence, `${tag}-live.json`), JSON.stringify(scrub({ ...rest, failures }), null, 2) + "\n");
}

// --- The app and the person's browser ---

let app!: ElectronApplication;
let page!: Page;

async function launch(): Promise<void> {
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
  app = await electron.launch({ ...appLaunch(sandbox.flags), env, timeout: 30_000 });
  const output: string[] = [];
  app.process().stdout?.on("data", (c: Buffer) => output.push(c.toString()));
  app.process().stderr?.on("data", (c: Buffer) => output.push(c.toString()));
  (result as { appOutput?: string[] }).appOutput = output;
  page = await app.firstWindow();
  // The list is hidden on a first run: the window opens on the engine step.
  await page.waitForSelector('#list[data-ready="true"]', { state: "attached", timeout: 15_000 });
  await app.evaluate(({ dialog, shell }, folder) => {
    const g = globalThis as { __opened?: string[]; __folder?: string };
    g.__opened = [];
    g.__folder = folder;
    // The hand-off to the system browser, recorded instead (the driver plays the browser).
    shell.openExternal = async (url: string) => void g.__opened!.push(url);
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [g.__folder!] })) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    // Never the person's real Trash: removal is recorded, and the driver deletes the folder.
    (g as { __trashed?: string[] }).__trashed = [];
    shell.trashItem = async (path: string) => void (g as { __trashed?: string[] }).__trashed!.push(path);
  }, projects);
}

async function opened(count: number): Promise<string> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const urls = await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
    if (urls.length >= count) return urls[count - 1]!;
    if (Date.now() > deadline) throw new Error("the app never handed a URL to the browser");
    await sleep(100);
  }
}

/**
 * The person's browser: one window per person, each in its own persistent partition (its own
 * Biz web session), kept for the whole run so a second import finds a live session.
 */
const browsers = new Map<string, Page>();
async function browserPage(who: Person): Promise<Page> {
  const open = browsers.get(who.tag);
  if (open && !open.isClosed()) return open;
  const waiting = app.waitForEvent("window");
  await app.evaluate(({ BrowserWindow }, partition) => {
    const w = new BrowserWindow({ width: 1000, height: 760, show: true, webPreferences: { partition } });
    void w.loadURL("about:blank");
  }, who.tag === "a" ? "persist:f4-browser" : `persist:f4-browser-${who.tag}`);
  const page = await waiting;
  browsers.set(who.tag, page);
  return page;
}

/** What the person does in the browser: sign in if Biz asks, then "Autorizar". */
async function consent(url: string, who: Person): Promise<{ askedForPassword: boolean; landedOn: string; page: Page }> {
  const b = await browserPage(who);
  await b.goto(url);
  await b.waitForLoadState("networkidle").catch(() => {});
  const landedOn = new URL(b.url()).pathname;
  const askedForPassword = landedOn.startsWith("/login");
  if (askedForPassword) {
    // Stand-in for typing the password: the login page's own API, from the page.
    const status = await b.evaluate(async ({ path, c }) => (await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) })).status, { path: required("FYSO_LIVE_BIZ_LOGIN", "driver/biz.ts"), c: { email: who.email, password: who.password } });
    assert.equal(status, 200, "Biz web login");
    await b.goto(url);
  }
  const authorize = b.getByRole("button", { name: /^(Autorizar|Authorize)$/ });
  await authorize.waitFor({ timeout: 20_000 });
  await authorize.click();
  return { askedForPassword, landedOn, page: b };
}

async function shot(name: string): Promise<void> {
  const masks = ["#create-folder", "#create-dev-source", "#create-target", "#create-partial-what", "#create-partial-log", "#create-tail", ".hint", "#biz-dev"];
  await page.screenshot({ path: join(evidence, name), fullPage: true, mask: masks.map((s) => page.locator(s)) });
}

const bizState = () => page.getAttribute("#biz-flow", "data-biz");
async function waitBiz(want: string, timeoutMs = 30_000): Promise<number> {
  const t0 = performance.now();
  for (;;) {
    const s = await bizState();
    if (want.split("|").includes(s ?? "")) return Math.round(performance.now() - t0);
    if (s === "failed" && want !== "failed") throw new Error(`Biz flow failed: ${await page.locator('[data-biz-view="failed"]').innerText()}`);
    if (performance.now() - t0 > timeoutMs) throw new Error(`Biz flow stuck in ${s}, waiting for ${want}`);
    await sleep(100);
  }
}

async function openNew(): Promise<void> {
  if (await page.locator("#create-done").isVisible()) await page.click("#create-to-list");
  if (await page.locator("#new-view").isHidden()) await page.click("#new");
  if (await page.locator("#biz-flow").isVisible()) await page.click("#back-choice");
  if (await page.locator("#new-choice").isHidden()) await passEngineStep(page);
  await page.waitForSelector("#new-choice", { timeout: 5000 });
}

type Stages = { stage: string; atMs: number }[];

async function follow(t0: number, until?: string): Promise<{ stages: Stages; ms: number; final: string }> {
  const stages: Stages = [];
  let seenRunning = false;
  for (;;) {
    const s = await page.getAttribute("#create-local", "data-create");
    const stage = await page.locator("#create-stages li.now").getAttribute("data-stage", { timeout: 1000 }).catch(() => null);
    const atMs = Math.round(performance.now() - t0);
    if (stage && stages.at(-1)?.stage !== stage) {
      stages.push({ stage, atMs });
      log(`  stage ${stage} at ${(atMs / 1000).toFixed(1)} s`);
      if (stage === "connecting") await shot(`${tag}-connecting.png`).catch(() => {});
    }
    seenRunning ||= s === "running";
    // Before the click is answered the list still shows the previous create's last stage.
    if ((s !== "running" && (seenRunning || atMs > 5000)) || (until && stage === until && s === "running")) return { stages, ms: atMs, final: s ?? "" };
    if (atMs > 20 * 60_000) throw new Error(`still running after ${atMs} ms`);
    await sleep(250);
  }
}

/** Starts "New environment → Fyso Business" and plays the browser; returns the authorization URL's facts. */
async function signInAs(who: Person, out: Record<string, unknown>, shots: boolean): Promise<{ t0: number; page: Page }> {
  const urlsBefore = await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened?.length ?? 0);
  await openNew();
  const t0 = performance.now();
  await page.click("#choose-biz");
  const url = await opened(urlsBefore + 1);
  out.handedToBrowserMs = Math.round(performance.now() - t0);
  assert.ok(url.startsWith(`${bizUrl}/oauth/authorize?`), "the system browser gets Biz's authorization page");
  const q = new URL(url).searchParams;
  out.authorizeRequest = { scope: q.get("scope"), codeChallengeMethod: q.get("code_challenge_method"), redirect: q.get("redirect_uri")?.replace(/:\d+\//, ":<port>/"), hasState: !!q.get("state") };
  assert.equal(await bizState(), "signing-in");
  if (shots) await shot(`${tag}-signing-in.png`);
  const { page: b, ...browser } = await consent(url, who);
  out.browser = browser;
  return { t0, page: b };
}

/** What the organization screen says: the organization, admin or departments, the way to switch. */
async function organizationScreen(): Promise<Record<string, unknown>> {
  return {
    title: await page.locator("#biz-org-title").innerText(),
    access: await page.locator("#biz-org-access").innerText(),
    departments: await page.locator("#biz-departments li").allInnerTexts(),
    session: await page.locator("#biz-org-session").innerText(),
    alreadyHere: (await page.locator("#biz-org-twice").isVisible()) ? await page.locator("#biz-org-twice").innerText() : null,
    bring: await page.locator("#biz-bring").innerText(),
  };
}

/** Choice → Fyso Business → browser → organization → bring (legacy: projects → pick) → form → create. */
async function bringOne(name: string, port: number, opts: { shots?: boolean; cancelAt?: string; who?: Person; screen?: string } = {}): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { port };
  const { t0 } = await signInAs(opts.who ?? personA, out, opts.shots ?? false);
  await waitBiz("organization|projects");
  out.signInToChoiceMs = Math.round(performance.now() - t0);
  if ((await bizState()) === "organization") {
    out.organizationScreen = await organizationScreen();
    if (opts.screen) await shot(opts.screen);
    await page.click("#biz-bring");
  } else {
    assert.ok(projectId, "Biz listed projects (no departments tool): FYSO_LIVE_PROJECT is needed");
    out.listed = { title: await page.locator("#biz-projects-title").innerText(), projects: await page.locator("#biz-projects button").allInnerTexts() };
    if (opts.screen) await shot(opts.screen);
    await page.click(`#biz-projects button[data-project-id="${projectId}"]`);
  }
  await page.waitForSelector("#create-form", { timeout: 5000 });
  await page.waitForSelector('#create-biz-project:not([hidden])', { timeout: 5000 });
  out.banner = await page.locator("#create-biz-project-text").innerText();
  out.prefilledName = await page.inputValue('input[name="name"]');
  await page.click("#create-choose");
  await page.fill('input[name="name"]', name);
  await page.fill('input[name="port"]', String(port));
  const t1 = performance.now();
  await page.click("#create-submit");
  if (opts.cancelAt) {
    const progress = await follow(t1, opts.cancelAt);
    out.beforeCancel = progress;
    await sleep(3000);
    await page.click("#create-cancel");
    out.afterCancel = await follow(t1);
    return out;
  }
  const progress = await follow(t1);
  out.install = progress;
  out.totalMs = Math.round(performance.now() - t0);
  assert.equal(progress.final, "done", `ended in ${progress.final}: ${await page.locator("#create-local").innerText()}`);
  const generated = await copyDonePassword(app, page);
  replacements[generated] = "<password>";
  passwords.set(name, generated);
  return out;
}

async function mise(folder: string, args: string[]): Promise<{ code: number; out: string }> {
  return run("mise", args, { cwd: folder, env: projectEnv, maxBuffer: 1 << 25 }).then(
    (o) => ({ code: 0, out: o.stdout + o.stderr }),
    (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: (e.stdout ?? "") + (e.stderr ?? "") }),
  );
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
async function grant(folder: string): Promise<{ clientId: string; refresh: string; expiresAt: number; raw: Record<string, unknown> }> {
  const raw = JSON.parse(await readFile(join(folder, ".data", "ext", "biz", "oauth.json"), "utf8")) as Record<string, unknown>;
  return { clientId: String(raw.clientId), refresh: sha(String(raw.refreshToken)), expiresAt: Number(raw.expiresAt), raw };
}

async function createLog(): Promise<string> {
  const dir = join(home, "logs");
  const files = (await readdir(dir)).sort();
  return readFile(join(dir, files.at(-1)!), "utf8");
}

/** What the extension brought: the binding, the team, the people, first setup in one run. */
async function readBack(env: Environment, logText: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const ext = answers(await readFile(join(env.folder, ".copier-answers.ext-biz.yml"), "utf8"));
  out.extensionAnswers = Object.fromEntries(["_commit", "_src_path", "biz_url", "biz_access_organization", "biz_access_project"].map((k) => [k, ext.get(k)]));
  assert.equal(ext.get("_src_path"), ".data/src/fyso-ext-biz");
  assert.equal(ext.get("biz_access_organization"), organization);
  assert.equal(ext.get("biz_access_project") || null, projectId, projectId ? "bound to the project (legacy)" : "bound to the organization only");
  const extAdd = logText.split("\n").filter((l) => /\$ mise run ext:add|mise run: exit|connect-extensions/.test(l));
  out.extensionStepLog = extAdd;
  assert.ok(extAdd.some((l) => /mise run: exit 0/.test(l)), "the extension install (and its connection hook) exited 0 on the first run");
  assert.equal(extAdd.filter((l) => l.includes("$ mise")).length, 1, "the app ran the extension step once, no retry");
  // What the extension delivered is recorded, not asserted: it decides teams and people.
  const json = async (...path: string[]) => JSON.parse(await readFile(join(env.folder, ...path), "utf8")) as Record<string, unknown>;
  const people = await json(".data", "ext", "biz", "people-sync.json").catch((e: Error) => ({ missing: e.message.split(",")[0] }));
  out.peopleSync = "missing" in people ? people : { ok: people.ok, count: people.count, created: people.created, error: people.error ?? null };
  out.bizTeams = await json("project", "biz-teams.json").catch((e: Error) => ({ missing: e.message.split(",")[0] }));
  const managed = await json("project", "bots", "managed.json").catch(() => ({}) as Record<string, unknown>);
  const biz = (managed.owners as { biz?: { departments?: unknown[]; bots?: Record<string, unknown> } } | undefined)?.biz ?? {};
  out.managedByBiz = { departments: biz.departments ?? [], bots: Object.keys(biz.bots ?? {}) };
  // The extension's own team status: an applied pull that never settles reads `pending_apply`.
  const teamSync = await mise(env.folder, ["exec", "--", "node", "extensions/biz/biz.cjs", "team-sync"]);
  const rows = (JSON.parse(teamSync.out.trim().split("\n").at(-1) || "{}") as { departments?: { department: string; state: string; managed?: boolean }[] }).departments;
  out.teamSync = rows ?? teamSync.out.trim().split("\n").slice(-3);
  if (rows) assert.deepEqual(rows.filter((r) => r.state === "pending_apply").map((r) => r.department), [], "a team was left waiting for apply");
  const wiki = join(env.folder, "project", "wiki", "fyso-people");
  const names: string[] = [];
  for (const f of await readdir(wiki).catch(() => [] as string[])) {
    const page = await readFile(join(wiki, f), "utf8");
    const json = page.match(/\{[\s\S]*\}/);
    if (json) names.push(JSON.parse(json[0]).name);
  }
  out.peopleDirectory = names.sort();
  const info = await readProjectInfo(env);
  out.panelUrl = info.panelUrl;
  const omb = await mise(env.folder, ["exec", "--", "openmausbot", "bots", "--port", String(env.port + 4)]);
  out.openMausBotBots = omb.out.trim().split("\n").filter((l) => !/ · no team · /.test(l));
  const channels = await mise(env.folder, ["exec", "--", "openmausbot", "channels", "--port", String(env.port + 4)]);
  out.openMausBotChannels = channels.out.trim().split("\n").filter((l) => /members/.test(l));
  return out;
}

// --- Scenarios ---

async function cancelSignIn(): Promise<unknown> {
  const before = await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened?.length ?? 0);
  await openNew();
  await shot(`${tag}-choice.png`);
  const choice = await page.locator("#new-choice").innerText();
  await page.click("#choose-biz");
  await opened(before + 1);
  await waitBiz("signing-in");
  // The person never finishes in the browser and cancels in the app.
  await page.locator('[data-biz-view="signing-in"] .biz-cancel').click();
  await page.waitForSelector("#new-choice:not([hidden])", { timeout: 5000 });
  const registry = await readRegistry(home);
  assert.equal(registry.environments.length, 0);
  assert.equal(await readPending(home), null);
  assert.equal(await bizState(), "idle");
  return { choiceScreen: choice.split("\n").filter(Boolean), afterCancel: "back on the choice, registry empty, nothing pending" };
}

let first: Environment | null = null;

async function bring(): Promise<unknown> {
  const port = takePort();
  const confine = confineOff(projects);
  const out = await bringOne("F4 Biz", port, { shots: true, screen: `${tag}-admin.png` });
  out.confineOffWrittenTo = await confine.stop();
  const registry = await readRegistry(home);
  assert.equal(registry.environments.length, 1);
  const env = registry.environments[0]!;
  first = env;
  toStop.push({ folder: env.folder });
  assert.equal(registry.current, null, "bringing one does not make it current");
  assert.deepEqual(env.origin, { kind: "biz", bizUrl, organization, organizationName, account: null, projectId, projectName: projectId ? projectName : null });
  out.registered = env;
  const logText = await createLog();
  for (const secret of [passwords.get(env.name)!, String((await grant(env.folder)).raw.accessToken), String((await grant(env.folder)).raw.refreshToken)]) {
    assert.equal(logText.includes(secret), false, "a secret reached the create log");
    assert.equal(JSON.stringify(registry).includes(secret), false, "a secret reached the registry");
  }
  out.readBack = await readBack(env, logText);
  await page.click("#create-to-list");
  await page.waitForSelector(`article[data-env-id="${env.id}"]`, { timeout: 5000 });
  out.listed = { state: await waitState(page, env.id, "running", 60_000), text: (await row(page, env.id).innerText()).split("\n") };
  assert.ok((out.listed as { text: string[] }).text.join(" ").includes(`Fyso Business · ${organizationName ?? organization}`));
  // F5's access line: against an extension without GET /access it settles on nothing shown.
  out.accessLine = await accessLine(env.id);
  out.accessRoute = await askSocket(bizSocket(port), "/access", 20_000);
  await shot(`${tag}-list.png`);
  const t = performance.now();
  const doctor = await mise(env.folder, ["run", "doctor"]);
  out.doctor = { exit: doctor.code, ms: Math.round(performance.now() - t), tail: doctor.out.trim().split("\n").slice(-6), biz: doctor.out.split("\n").filter((l) => /Biz/.test(l)) };
  assert.equal(doctor.code, 0, "doctor is not green");
  out.confinement = await confinementProof(env.folder, port, state, doctor.out, ((result as { appOutput?: string[] }).appOutput ?? []).join(""));
  await row(page, env.id).locator('button[data-action="stop"]').click();
  out.stop = await waitState(page, env.id, "stopped", 120_000);
  assert.deepEqual(await listeners(port), []);
  await row(page, env.id).locator('button[data-action="start"]').click();
  out.start = await waitState(page, env.id, "running", 240_000);
  return out;
}

async function second(): Promise<unknown> {
  assert.ok(first, "needs the bring scenario");
  const before = await grant(first.folder);
  const count = (await readRegistry(home)).environments.length;
  const port = takePort();
  const confine = confineOff(projects);
  // The same organization again: the screen says it is already here, and it is brought anyway.
  const out = await bringOne("F4 Biz dos", port, { screen: `${tag}-again.png` });
  await confine.stop();
  const registry = await readRegistry(home);
  assert.equal(registry.environments.length, count + 1);
  const env = registry.environments.find((e) => e.name === "F4 Biz dos")!;
  out.sameOrganization = env.origin.kind === "biz" && first.origin.kind === "biz" && env.origin.organization === first.origin.organization;
  toStop.push({ folder: env.folder });
  const g2 = await grant(env.folder);
  out.clients = { first: before.clientId, second: g2.clientId, distinct: before.clientId !== g2.clientId };
  assert.notEqual(before.clientId, g2.clientId, "one client per environment");
  assert.equal((out.browser as { askedForPassword: boolean }).askedForPassword, false, "the live Biz session made it consent only");
  // The first environment still works: force its token to expire and let its extension refresh.
  const file = join(first.folder, ".data", "ext", "biz", "oauth.json");
  for (const round of [1, 2]) {
    const now = await grant(first.folder);
    await writeFile(file, JSON.stringify({ ...now.raw, expiresAt: 0 }), { mode: 0o600 });
    const doctor = await mise(first.folder, ["exec", "--", "bash", "extensions/biz/doctor.sh"]);
    const after = await grant(first.folder);
    out[`firstRefresh${round}`] = { doctorExit: doctor.code, line: doctor.out.trim().split("\n").filter((l) => /Biz/.test(l)), rotated: after.refresh !== now.refresh, expiresInS: Math.round((after.expiresAt - Date.now()) / 1000) };
    assert.equal(doctor.code, 0, `first environment's extension refresh, round ${round}`);
    assert.notEqual(after.refresh, now.refresh, "the refresh token rotated");
  }
  out.registered = env;
  return out;
}

/** One person at a Biz-managed panel: local login, "Continuar con Fyso Biz", consent, then the action. */
async function personProbe(env: Environment, person: Person, who: string): Promise<Record<string, unknown>> {
  const info = await readProjectInfo(env);
  const panel = new URL(info.panelUrl).origin;
  const auth = panel.replace("://panel.", "://auth.");
  const waiting = app.waitForEvent("window");
  await app.evaluate(({ BrowserWindow }, partition) => {
    const w = new BrowserWindow({ width: 1100, height: 800, show: true, webPreferences: { partition } });
    void w.loadURL("about:blank");
  }, `persist:f4-panel-${who}`);
  const p = await waiting;
  try {
    await p.goto(`${auth}/login`);
    const login = await p.evaluate(async (c) => (await fetch("/api/user/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) })).status, { username: "admin", password: passwords.get(env.name)! });
    assert.equal(login, 200, "local panel login");
    await p.goto(`${panel}/`);
    await p.waitForLoadState("networkidle").catch(() => {});
    const signIn = p.getByRole("button", { name: /Continuar con Fyso Biz/ });
    await signIn.waitFor({ timeout: 20_000 });
    await p.screenshot({ path: join(evidence, `${tag}-panel-sign-in-${who}.png`) });
    await signIn.click();
    await p.waitForURL((u) => u.origin === bizUrl, { timeout: 20_000 });
    if (new URL(p.url()).pathname.startsWith("/login")) {
      const next = new URL(p.url()).searchParams.get("next") ?? "/";
      const status = await p.evaluate(async ({ path, c }) => (await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c) })).status, { path: required("FYSO_LIVE_BIZ_LOGIN", "driver/biz.ts"), c: { email: person.email, password: person.password } });
      assert.equal(status, 200, `Biz web login for ${who}`);
      await p.goto(new URL(next, bizUrl).href);
    }
    const authorize = p.getByRole("button", { name: /^(Autorizar|Authorize)$/ });
    await authorize.waitFor({ timeout: 20_000 });
    await authorize.click();
    await p.waitForURL((u) => u.origin === panel, { timeout: 30_000 });
    await p.waitForLoadState("networkidle").catch(() => {});
    const call = (method: string, path: string) =>
      p.evaluate(async ([m, u]) => {
        const r = await fetch(u!, { method: m!, headers: { "Content-Type": "application/json" }, body: m === "POST" ? "{}" : null });
        return { status: r.status, body: (await r.text()).slice(0, 160) };
      }, [method, `${panel}${path}`]);
    return {
      profile: await call("GET", "/api/ext/biz/profile/status"),
      control: (await call("GET", "/config/project.json")).status,
      run: await call("POST", `/api/dagu/dags/${workflow}/start`),
      wiki: (await call("GET", "/api/dagu/wiki")).status,
    };
  } finally {
    await p.close().catch(() => {});
  }
}

async function permissions(): Promise<unknown> {
  assert.ok(first, "needs the bring scenario");
  assert.ok(personB.email && restartBiz, "needs person B and FYSO_LIVE_BIZ_RESTART");
  const a = await personProbe(first, personA, "a");
  await run("bash", [restartBiz, `FYSO_LOCAL_REST_EMAIL=${personB.email}`, `FYSO_LOCAL_REST_PASSWORD=${personB.password}`], { timeout: 180_000 });
  let b: Record<string, unknown>;
  try {
    b = await personProbe(first, personB, "b");
  } finally {
    await run("bash", [restartBiz], { timeout: 180_000 });
  }
  const out = { workflowCapability: `workflow:${workflow}:run`, personA: a, personB: b };
  assert.notEqual((a.run as { status: number }).status, 403, "A has the capability: the policy lets the start through");
  assert.equal((b.run as { status: number }).status, 403, "B lacks it: refused");
  return out;
}

async function cancelInstall(): Promise<unknown> {
  const before = (await readRegistry(home)).environments.length;
  const confine = confineOff(projects);
  const out = await bringOne("F4 Cancel", takePort(), { cancelAt: "connecting" });
  await confine.stop();
  const registry = await readRegistry(home);
  assert.equal(registry.environments.length, before, "nothing registered");
  const pending = await readPending(home);
  out.pending = pending && { phase: pending.phase, outcome: pending.outcome, origin: pending.origin };
  assert.equal(pending?.outcome, "cancelled");
  out.partialView = (await page.locator("#create-partial").innerText()).split("\n").filter(Boolean);
  out.resumeOffered = await page.locator("#create-resume").isVisible();
  assert.equal(out.resumeOffered, false, "a cancelled extension step is removed, not resumed");
  await shot(`${tag}-cancelled.png`);
  if (pending) {
    toStop.push({ folder: pending.folder });
    out.portsAfterCancel = await listeners(pending.port);
    await page.click("#create-remove");
    await page.waitForSelector('#create-local[data-create="form"]', { timeout: 120_000 }).catch(() => {});
    const trashed = await app.evaluate(() => (globalThis as { __trashed?: string[] }).__trashed ?? []);
    out.afterRemove = { pending: await readPending(home), registered: (await readRegistry(home)).environments.length, trashed };
    assert.deepEqual(trashed, [pending.folder], "removal sends the folder to the trash");
  }
  return out;
}

/** The row's access line, once the first answer is in (`checking` until then). */
async function accessLine(id: string): Promise<{ settledMs: number; shown: string | null }> {
  const t0 = performance.now();
  const line = row(page, id).locator("[data-access]");
  for (;;) {
    const access = (await line.count()) ? await line.getAttribute("data-access") : null;
    if (access !== "checking") return { settledMs: Math.round(performance.now() - t0), shown: access && (await line.innerText()) };
    if (performance.now() - t0 > 60_000) throw new Error("the access line stayed on checking");
    await sleep(100);
  }
}

/** The panel's "Continuar con Fyso Biz" as person A, on whatever extension was installed. */
async function panel(): Promise<unknown> {
  assert.ok(first, "needs the bring scenario");
  return personProbe(first, personA, "a");
}

/** A department member who does not administer the organization brings one too. */
async function member(): Promise<unknown> {
  assert.ok(personB.email, "needs person B");
  const port = takePort();
  const confine = confineOff(projects);
  const out = await bringOne("F4 Miembro", port, { who: personB, screen: `${tag}-departments.png` });
  await confine.stop();
  const env = (await readRegistry(home)).environments.find((e) => e.name === "F4 Miembro");
  assert.ok(env, "registered");
  toStop.push({ folder: env.folder });
  out.registered = env;
  const ext = answers(await readFile(join(env.folder, ".copier-answers.ext-biz.yml"), "utf8"));
  out.extensionAnswers = { biz_access_organization: ext.get("biz_access_organization"), biz_access_project: ext.get("biz_access_project") };
  assert.equal(ext.get("biz_access_organization"), organization);
  assert.equal(ext.get("biz_access_project") || null, null);
  await page.click("#create-to-list");
  out.listed = { state: await waitState(page, env.id, "running", 60_000), text: (await row(page, env.id).innerText()).split("\n") };
  return out;
}

/** A person with no department and no admin role: the browser never returns to the app; nothing is created. */
async function noDepartments(): Promise<unknown> {
  assert.ok(personC.email, "needs person C");
  const before = (await readRegistry(home)).environments.length;
  const out: Record<string, unknown> = {};
  await signInAs(personC, out, false);
  await sleep(3000);
  out.appState = await bizState();
  out.appSays = (await page.locator('[data-biz-view="signing-in"]').innerText()).split("\n").filter(Boolean);
  assert.equal(out.appState, "signing-in", "no grant reaches the app");
  await shot(`${tag}-no-departments.png`);
  await page.locator('[data-biz-view="signing-in"] .biz-cancel').click();
  assert.equal((await readRegistry(home)).environments.length, before, "nothing created");
  assert.equal(await readPending(home), null);
  return out;
}

/** A grant Biz then refuses: Biz's words, nothing created. */
async function refused(): Promise<unknown> {
  assert.ok(personD.email, "needs person D");
  const before = (await readRegistry(home)).environments.length;
  const out: Record<string, unknown> = {};
  const { t0 } = await signInAs(personD, out, false);
  out.toScreenMs = await waitBiz("no-access").then(() => Math.round(performance.now() - t0));
  out.screen = (await page.locator('[data-biz-view="no-access"]').innerText()).split("\n").filter(Boolean);
  await shot(`${tag}-no-access.png`);
  await page.locator('[data-biz-view="no-access"] .biz-cancel').click();
  assert.equal((await readRegistry(home)).environments.length, before, "nothing created");
  return out;
}

// --- Run ---

await mkdir(runDir, { recursive: true });
await launch();
try {
  if (scenarios.has("cancel-sign-in")) await check("cancelSignIn", cancelSignIn);
  log(`run ${runDir}, extension ${extHead}`);
  if (scenarios.has("bring")) await check("bring", bring);
  if (scenarios.has("panel")) await check("panel", panel);
  if (scenarios.has("member")) await check("member", member);
  if (scenarios.has("no-departments")) await check("noDepartments", noDepartments);
  if (scenarios.has("refused")) await check("refused", refused);
  if (scenarios.has("second")) await check("second", second);
  if (scenarios.has("permissions")) await check("permissions", permissions);
  if (scenarios.has("cancel-install")) await check("cancelInstall", cancelInstall);
} finally {
  // Playwright's close has hung after Electron exited (measured once): bound it, then make sure.
  const pid = app.process().pid;
  await Promise.race([app.close().catch(() => {}), sleep(15_000)]);
  try {
    if (pid) process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
  for (const { folder } of toStop) if (await exists(join(folder, "mise.toml"))) await mise(folder, ["run", "down"]);
  result.finishedAt = new Date().toISOString();
  result.failures = failures;
  const output = (result as { appOutput?: string[] }).appOutput ?? [];
  await writeFile(join(runDir, "app-output.log"), output.join(""));
  await saveEvidence();
  log(failures.length ? `FAILED: ${failures.join(", ")}` : "all passed");
  process.exit(failures.length ? 1 : 0); // Playwright can keep the event loop alive after close
}
