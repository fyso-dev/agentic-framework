// A local environment created end to end from the packaged app on a machine with no coding
// engine signed in (a CI runner): the install workflow generates, starts and checks the
// project, and doctor's only failures must be the missing engine sign-in. The app then
// leaves a stopped partial install to resume after signing in. Then, as if the person had
// signed in and resumed, the project goes on the list, and the list's Start, the panel behind
// the gateway and Stop are checked. Used on macOS and native Windows by .github/workflows/desktop.yml; it runs
// on any system whose preflight passes.
//
//   FYSO_LIVE_APP      the packaged executable
//   FYSO_SMOKE_DIR     an empty folder for this run's app data and evidence
//   FYSO_LIVE_PORT     the port block to ask for (a multiple of 10)
//
// The project goes to the form's default folder (a native folder dialog
// is not driven), from FYSO_SOURCE/FYSO_REF when set. Evidence: <FYSO_SMOKE_DIR>/evidence/create.json and .png.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { request, type IncomingHttpHeaders } from "node:http";
import { _electron as electron, type ElectronApplication } from "playwright-core";
import { clearPending, readPending } from "../src/create/pending.ts";
import { PANEL_USER } from "../src/create/request.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import { canonicalFolder } from "../src/registry/legacy.ts";
import { addEnvironment, type CanonicalFolder, type Environment, type PortBase } from "../src/registry/model.ts";
import { newEnvironmentId, readRegistry, updateRegistry } from "../src/registry/store.ts";
import { panelBehindLogin, passEngineStep, row, sleep, waitState } from "./helpers.ts";
import { fromEnvironment, visibleWindows, watchWindows, type ShownWindow } from "./windows-watch.ts";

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
if (process.platform === "win32") {
  env.SOPS_AGE_KEY_FILE = join(home, "age.txt");
  env.MISE_SOPS_AGE_KEY_FILE = env.SOPS_AGE_KEY_FILE;
}

const result: Record<string, unknown> = { platform: process.platform, arch: process.arch };
const launch = () => electron.launch({ executablePath, args: [], env, chromiumSandbox: true, timeout: process.platform === "win32" ? 120_000 : 60_000 });
async function quit(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await app.close().catch(() => {});
}
/** GET / on the gateway with the panel's host name, as a browser on this system would reach it. */
function gateway(url: URL, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: Number(url.port), path: url.pathname, method: body ? "POST" : "GET",
      headers: { Host: url.host, Accept: "text/html", ...headers }, timeout: 15_000 }, (res) => {
      res.resume();
      resolve({ status: res.statusCode ?? 0, headers: res.headers });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(body);
  });
}
// Native Windows: no window of the environment may show at any moment (driver/windows-watch.ts),
// sampled from before the app starts until the last Stop. An empty desktop means the enumeration
// itself failed (Explorer always has a window): no vacuous pass.
const baseline: ShownWindow[] = process.platform === "win32" ? await visibleWindows() : [];
assert.ok(process.platform !== "win32" || baseline.length > 0, "no visible window enumerated on the desktop");
const watch = process.platform === "win32" ? watchWindows(baseline) : null;
let environment: Environment | undefined;
const app = await launch();
try {
  const page = await app.firstWindow();
  await page.waitForSelector("#new-view:not([hidden]) #new-choice:not([hidden])", { timeout: 30_000 });
  await page.click("#choose-local");
  await page.waitForSelector('#create-local[data-create="form"]', { timeout: 5000 });
  await passEngineStep(page);
  await page.fill('input[name="name"]', "CI Create");
  // No panel user, and no password to type unless the person ticks "Prefiero elegir mi contraseña".
  assert.equal(await page.locator('#create-form input[type="password"]').isVisible(), false, "no password to type unless the person chooses to");
  await page.fill('input[name="port"]', port);
  const t0 = performance.now();
  await page.click("#create-submit");
  watch?.mark("create");
  const stages: { stage: string; atS: number }[] = [];
  let seenRunning = false;
  let seenRuntimeDownload = false;
  for (;;) {
    const state = await page.getAttribute("#create-local", "data-create");
    const stage = await page.locator("#create-stages li.now").getAttribute("data-stage", { timeout: 1000 }).catch(() => null);
    const atS = Math.round((performance.now() - t0) / 1000);
    if (stage && stages.at(-1)?.stage !== stage) {
      stages.push({ stage, atS });
      console.log(`stage ${stage} at ${atS} s`);
    }
    seenRuntimeDownload ||= (await page.locator("#create-runtime-progress").textContent())?.includes("Downloading runtime") === true;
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
  if (process.env.FYSO_LIVE_RUNTIME === "1") {
    const installed = await readdir(join(home, "runtimes")).catch(() => []);
    const previewTag = process.env.FYSO_LIVE_PREVIEW_TAG;
    const cache = installed.find(entry => entry.startsWith(`${previewTag ?? "fyso-runtime"}-`));
    assert.ok(cache, "no runtime ZIP was activated");
    if (previewTag) {
      const revision = required("FYSO_LIVE_PREVIEW_REVISION");
      const runtime = JSON.parse((await readFile(join(home, "runtimes", cache, "runtime.json"), "utf8")).replace(/^\uFEFF/, ""));
      assert.equal(runtime.frameworkRevision, revision);
      assert.equal(runtime.framework.version, revision);
      const folder = pending?.folder ?? (await readRegistry(home)).environments[0]?.folder;
      assert.ok(folder, "no preview project was created");
      const pin = JSON.parse(await readFile(join(folder, "framework-pin.json"), "utf8"));
      assert.equal(pin.version, revision);
      assert.equal(pin.sha256, runtime.framework.sha256);
      assert.match(await readFile(join(folder, ".copier-answers.yml"), "utf8"), /^framework_dist: archive$/m);
    }
    assert.ok(seenRuntimeDownload, "the installed app did not show the ZIP download");
  }
  if (process.platform === "win32") {
    assert.equal(result.final, "done");
    assert.equal(pending, null);
    const registry = await readRegistry(home);
    assert.equal(registry.environments.length, 1);
    environment = registry.environments[0]!;
    assert.equal(environment.distribution, undefined);
    await page.click("#create-to-list");
    watch?.mark("list: Stop after the create");
    await row(page, environment.id).locator('button[data-action="stop"]').click();
    await waitState(page, environment.id, "stopped", 3 * 60_000);
  } else {
    // macOS doctor checks the engine sign-in as well as the running services.
    assert.equal(result.final, "partial", `the create ended as ${String(result.final)}`);
    assert.ok(pending, "no partial install was recorded");
    assert.equal(pending.phase, "doctor", `it stopped before doctor, at ${pending.phase}`);
    const checks = pending.checks ?? [];
    assert.ok(checks.length > 0, "doctor reported no failed check");
    assert.deepEqual(checks.filter((c) => !/signed in/.test(c)), [], "doctor failed on something other than the engine sign-in");
    assert.equal(result.registered, 0, "a partial install was registered");
    const folder = await canonicalFolder(pending.folder) as CanonicalFolder;
    const registered: Environment = { id: newEnvironmentId(), name: "CI Create", folder, port: Number(port) as PortBase, origin: { kind: "local" } };
    await updateRegistry(home, (r) => addEnvironment(r, registered));
    await clearPending(home);
    environment = registered;
  }
} catch (error) {
  if (watch) result.windowsSeen = await watch.stop();
  throw error;
} finally {
  await writeFile(join(evidence, "create.json"), JSON.stringify(result, null, 2) + "\n");
  await quit(app);
}

// As after a sign-in and a resume: the project on the list, then Start, the panel, Stop.
assert.ok(environment);
const listed = await launch();
const list: Record<string, unknown> = {};
result.list = list;
try {
  const page = await listed.firstWindow();
  await page.waitForSelector(`#list[data-ready="true"] article[data-env-id="${environment.id}"]`, { timeout: 30_000 });
  list.before = await row(page, environment.id).locator("[data-state]").getAttribute("data-state");
  watch?.mark("list: Start, panel and Stop");
  await row(page, environment.id).locator('button[data-action="start"]').click();
  list.start = await waitState(page, environment.id, "running", 5 * 60_000);
  const info = await readProjectInfo(environment);
  list.panelUrl = info.panelUrl;
  list.gatewayStatus = (await gateway(new URL(info.panelUrl))).status;
  // "Copy password" reads the generated password back from the project, and it signs in to
  // the panel.
  await listed.evaluate(({ clipboard }) => clipboard.writeText(""));
  await row(page, environment.id).locator('button[data-action="copy-password"]').click();
  let password = "";
  for (const deadline = Date.now() + 120_000; !password && Date.now() < deadline; await sleep(500)) password = await listed.evaluate(({ clipboard }) => clipboard.readText());
  list.copyNote = await row(page, environment.id).locator("p[data-copy]").getAttribute("data-copy", { timeout: 10_000 }).catch(() => null);
  list.copiedBytes = Buffer.byteLength(password);
  list.passwordInPage = password !== "" && (await page.content()).includes(password);
  const panel = await panelBehindLogin(environment, password);
  list.panelLogin = { loginStatus: panel.loginStatus, signedInStatus: panel.signedInStatus, signedInTitle: panel.signedInTitle };
  // Native Windows: the copied password signs in to every service behind the gateway.
  if (process.platform === "win32") {
    const auth = new URL(info.panelUrl);
    auth.hostname = auth.hostname.replace(/^panel\./, "auth.");
    auth.pathname = "/api/user/login";
    const login = await gateway(auth, { Origin: auth.origin, "Content-Type": "application/json" }, JSON.stringify({ username: PANEL_USER, password }));
    assert.equal(login.status, 200, "the Windows login must accept the copied password");
    const cookie = login.headers["set-cookie"]?.[0]?.split(";")[0];
    assert.ok(cookie, "the Windows login must issue a session cookie");
    for (const [service, path] of [["panel", "/api/session"], ["dagu", "/api/v1/dags"], ["omb", "/api/bots"]] as const) {
      const url = new URL(path, info.panelUrl);
      url.hostname = url.hostname.replace(/^panel\./, `${service}.`);
      assert.equal((await gateway(url, { Cookie: cookie })).status, 200, service);
    }
  }
  await page.screenshot({ path: join(evidence, "list-running.png") });
  await row(page, environment.id).locator('button[data-action="stop"]').click();
  list.stop = await waitState(page, environment.id, "stopped", 3 * 60_000);
  // The gateway answers a browser without a session with a redirect to the login, or a denial.
  assert.ok([301, 302, 303, 307, 401, 403].includes(list.gatewayStatus as number), `the panel answered ${String(list.gatewayStatus)}`);
  assert.equal(list.copyNote, "copied", "Copy password did not copy");
  assert.equal(list.passwordInPage, false, "the password is in the page");
  assert.equal((list.panelLogin as { loginStatus: number }).loginStatus, 200, "the copied password does not sign in");
  assert.equal((list.panelLogin as { signedInStatus: number }).signedInStatus, 200);
} finally {
  if (watch) result.windowsSeen = await watch.stop();
  await writeFile(join(evidence, "create.json"), JSON.stringify(result, null, 2) + "\n");
  await quit(listed);
}
if (watch) {
  const shown = (result.windowsSeen as { seen: (ShownWindow & { at: string })[] }).seen.filter(fromEnvironment);
  assert.deepEqual(shown.map((w) => `${w.at}: ${w.process} [${w.className}] ${w.title}`), [], "a window of the environment showed");
}
console.log(`create: ${String(result.final)} after ${String(result.seconds)} s, doctor checks ${JSON.stringify((result.pending as { checks?: unknown } | null)?.checks)}`);
console.log(`list: ${JSON.stringify(list)}`);
