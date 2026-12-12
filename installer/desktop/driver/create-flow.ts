import assert from "node:assert/strict";
import { mkdir, realpath, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { request, type IncomingHttpHeaders } from "node:http";
import type { ElectronApplication, Page } from "playwright-core";
import { clearPending, readPending } from "../src/create/pending.ts";
import { PANEL_USER } from "../src/create/request.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import { canonicalFolder } from "../src/registry/legacy.ts";
import { addEnvironment, type Environment, type PortBase } from "../src/registry/model.ts";
import { newEnvironmentId, readRegistry, updateRegistry } from "../src/registry/store.ts";
import { panelBehindLogin, passEngineStep, required, row, sleep, waitState } from "./helpers.ts";
import { fromEnvironment, visibleWindows, watchWindows, type ShownWindow } from "./windows-watch.ts";

export type Step = <T>(name: string, fn: () => Promise<T>) => Promise<T>;
export type Capture = (name: string, page: Page) => Promise<void>;
type Hooks = { step?: Step; capture?: Capture; close?: (app: ElectronApplication) => Promise<void> };
type Launch = () => Promise<ElectronApplication>;
type Watch = ReturnType<typeof watchWindows> | null;
type Result = Record<string, unknown>;

const direct: Step = (_name, fn) => fn();
const noCapture: Capture = async () => {};

export async function quit(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await app.close().catch(() => {});
}

// Supply the disposable folder as the native dialog result. The app still handles the page
// action and applies its normal folder validation before the driver can submit anything.
export async function selectFolder(app: ElectronApplication, page: Page, folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  await app.evaluate(async ({ dialog }, path) => {
    const show = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = show;
      return { canceled: false, filePaths: [path] };
    };
  }, folder);
  await page.click("#create-choose");
  const output = page.locator("#create-folder");
  await output.filter({ hasText: folder }).waitFor({ timeout: 5000 });
  assert.equal(await realpath(await output.innerText()), await realpath(folder));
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
export async function startWindowsWatch(): Promise<Watch> {
  const baseline: ShownWindow[] = process.platform === "win32" ? await visibleWindows() : [];
  assert.ok(process.platform !== "win32" || baseline.length > 0, "no visible window enumerated on the desktop");
  const watch = process.platform === "win32" ? watchWindows(baseline) : null;
  return watch;
}

export async function finishWindowsWatch(watch: Watch, result: Result): Promise<void> {
  if (!watch) return;
  const windowsSeen = await watch.stop();
  result.windowsSeen = windowsSeen;
  const shown = windowsSeen.seen.filter(fromEnvironment);
  assert.deepEqual(shown.map((w) => `${w.at}: ${w.process} [${w.className}] ${w.title}`), [], "a window of the environment showed");
}

export async function createEnvironment(options: Hooks & {
  launch: Launch; home: string; evidence: string; port: string; watch: Watch; result: Result; projectParent?: string; registerPartial?: boolean;
}): Promise<Environment | null> {
  const { launch, home, evidence, port, watch, result, step = direct, capture = noCapture, close = quit, projectParent, registerPartial = true } = options;
  const app = await step("Launch Fyso", launch);
  let page: Page | undefined;
  try {
    const window = await app.firstWindow();
    page = window;
    await step("Choose the coding engine", async () => {
      await window.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])", { timeout: 30_000 });
      await capture("Coding engine", window);
      await passEngineStep(window);
    });
    await step("Choose a local environment", async () => {
      await capture("First-run choice", window);
      await window.click("#choose-local");
      await window.waitForSelector("#create-form", { timeout: 5000 });
    });
    await step("Fill the environment form", async () => {
      if (projectParent) await selectFolder(app, window, projectParent);
      await window.fill('input[name="name"]', "CI Create");
      // No panel user, and no password to type unless the person ticks "Prefiero elegir mi contraseña".
      assert.equal(await window.locator('#create-form input[type="password"]').isVisible(), false, "no password to type unless the person chooses to");
      await window.fill('input[name="port"]', port);
      await capture("Environment form", window);
    });
    const t0 = performance.now();
    await step("Submit the environment", async () => {
      await window.click("#create-submit");
      watch?.mark("create");
    });
    const stages: { stage: string; atS: number }[] = [];
    let seenRunning = false;
    let seenRuntimeDownload = false;
    let logTail = "";
    async function readProgress() {
      const progress = await window.locator("#create-local").evaluate((element) => ({
        state: element.getAttribute("data-create"),
        stage: element.querySelector("#create-stages li.now")?.getAttribute("data-stage") ?? null,
        phase: element.querySelector("#create-runtime-progress")?.getAttribute("data-phase"),
        runtime: element.querySelector("#create-runtime-progress")?.textContent ?? "",
        tail: element.querySelector("#create-tail")?.textContent ?? "",
      }));
      const atS = Math.round((performance.now() - t0) / 1000);
      if (projectParent && progress.tail && progress.tail !== logTail) {
        const previous = logTail.split("\n");
        const lines = progress.tail.split("\n");
        while (previous.length && !lines.join("\n").startsWith(previous.join("\n"))) previous.shift();
        for (const line of lines.slice(previous.length)) console.log(line);
        logTail = progress.tail;
      }
      seenRuntimeDownload ||= progress.phase === "downloading" && progress.runtime.includes("MB");
      seenRunning ||= progress.state === "running";
      assert.ok(atS < 50 * 60, "the create still runs after 50 minutes");
      return { ...progress, atS, finished: progress.state !== "running" && (seenRunning || atS > 10) };
    }
    await step("Watch installation stages", async () => {
      let progress = await readProgress();
      while (!progress.finished) {
        const { stage, atS } = progress;
        if (stage && stages.at(-1)?.stage !== stage) {
          stages.push({ stage, atS });
          await step(`Stage: ${stage}`, async () => {
            console.log(`stage ${stage} at ${atS} s`);
            await capture(`Stage ${stage}`, window);
            do {
              await sleep(1000);
              progress = await readProgress();
            } while (!progress.finished && progress.stage === stage);
          });
        } else {
          await sleep(1000);
          progress = await readProgress();
        }
      }
      result.final = progress.state;
    });
    return await step("Check the create result and registration", async () => {
      result.stages = stages;
      result.seconds = Math.round((performance.now() - t0) / 1000);
      await window.screenshot({ path: join(evidence, "create.png") });
      await capture("Create result", window);
      if (projectParent) console.log(`create: ${String(result.final)} after ${String(result.seconds)} s`);
      result.view = (await window.locator("#create-local").innerText()).split("\n").filter(Boolean).slice(0, 40);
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
          const revision = required("FYSO_LIVE_PREVIEW_REVISION", "driver/live-create.ts");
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
      if (process.platform === "win32" || (projectParent && result.final === "done")) {
        assert.equal(result.final, "done");
        assert.equal(pending, null);
        const registry = await readRegistry(home);
        assert.equal(registry.environments.length, 1);
        const environment = registry.environments[0]!;
        if (process.platform === "win32") assert.equal(environment.distribution, undefined);
        await step("Stop the environment started by the installer", async () => {
          await window.click("#create-to-list");
          watch?.mark("list: Stop after the create");
          await row(window, environment.id).locator('button[data-action="stop"]').click({ timeout: 10_000 });
          await waitState(window, environment.id, "stopped", 3 * 60_000);
          await capture("Stopped environment", window);
        });
        return environment;
      }

      // macOS doctor checks the engine sign-in as well as the running services.
      assert.equal(result.final, "partial", `the create ended as ${String(result.final)}`);
      assert.ok(pending, "no partial install was recorded");
      assert.equal(pending.phase, "doctor", `it stopped before doctor, at ${pending.phase}`);
      const checks = pending.checks ?? [];
      if (projectParent) console.log(`Failed doctor checks: ${JSON.stringify(checks)}`);
      assert.ok(checks.length > 0, "doctor reported no failed check");
      const signIn = projectParent ? /^(?:(?:claude|codex|pi) is not signed in\b|no coding engine is signed in\b)/i : /signed in/;
      assert.deepEqual(checks.filter((c) => !signIn.test(c)), [], "doctor failed on something other than the engine sign-in");
      assert.equal(result.registered, 0, "a partial install was registered");
      if (!registerPartial) return null;
      return await step("Register the partial environment for the lifecycle check", async () => {
        const folder = await canonicalFolder(pending.folder);
        assert.ok(folder, "the partial project folder is missing");
        const registered: Environment = { id: newEnvironmentId(), name: "CI Create", folder, port: Number(port) as PortBase, origin: { kind: "local" } };
        await updateRegistry(home, (r) => addEnvironment(r, registered));
        await clearPending(home);
        return registered;
      });
    });
  } catch (error) {
    if (watch) result.windowsSeen = await watch.stop();
    if (page) await capture("Create failure", page).catch(() => {});
    throw error;
  } finally {
    try {
      await writeFile(join(evidence, "create.json"), JSON.stringify(result, null, 2) + "\n");
    } finally {
      await close(app);
    }
  }
}

export async function checkLifecycle(options: Hooks & {
  launch: Launch; evidence: string; watch: Watch; environment: Environment; result: Result;
}): Promise<void> {
  const { launch, evidence, watch, environment, result, step = direct, capture = noCapture, close = quit } = options;
  const listed = await step("Reopen Fyso", launch);
  const list: Result = {};
  result.list = list;
  let window: Page | undefined;
  let cleaned = false;
  async function stopEnvironment(page: Page): Promise<void> {
    await step("Stop from the environment list", async () => {
      await row(page, environment.id).locator('button[data-action="stop"]').click({ timeout: 10_000 });
      list.stop = await waitState(page, environment.id, "stopped", 3 * 60_000);
      await capture("Stopped environment", page);
    });
  }
  try {
    const page = await listed.firstWindow();
    window = page;
    await step("Start from the environment list", async () => {
      await page.waitForSelector(`#list[data-ready="true"] article[data-env-id="${environment.id}"]`, { timeout: 30_000 });
      list.before = await row(page, environment.id).locator("[data-state]").getAttribute("data-state");
      watch?.mark("list: Start, panel and Stop");
      await row(page, environment.id).locator('button[data-action="start"]').click();
      list.start = await waitState(page, environment.id, "running", 5 * 60_000);
      await capture("Running environment", page);
    });
    const info = await readProjectInfo(environment);
    list.panelUrl = info.panelUrl;
    await step("Check that the gateway requires a login", async () => {
      const status = (await gateway(new URL(info.panelUrl))).status;
      list.gatewayStatus = status;
      assert.ok([301, 302, 303, 307, 401, 403].includes(status), `the panel answered ${status}`);
    });
    await step("Copy the password and sign in to the panel", async () => {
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
      assert.equal(list.copyNote, "copied", "Copy password did not copy");
      assert.equal(list.passwordInPage, false, "the password is in the page");
      assert.equal(panel.loginStatus, 200, "the copied password does not sign in");
      assert.equal(panel.signedInStatus, 200);
      await capture("Password copied", page);
    });
    await stopEnvironment(page);
    cleaned = true;
    await finishWindowsWatch(watch, result);
  } catch (error) {
    if (window) await capture("Lifecycle failure", window).catch(() => {});
    if (window && !cleaned) await stopEnvironment(window).catch(() => {});
    throw error;
  } finally {
    try {
      if (watch && !result.windowsSeen) result.windowsSeen = await watch.stop();
      await writeFile(join(evidence, "create.json"), JSON.stringify(result, null, 2) + "\n");
    } finally {
      await close(listed);
    }
  }
  if (step !== direct) console.log(`list: ${JSON.stringify(list)}`);
}
