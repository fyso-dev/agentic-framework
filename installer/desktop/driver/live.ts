// Live checks for plan step F2, driven through Playwright's Electron support. The app runs
// against an isolated FYSO_HOME (and Chromium profile) inside a disposable workspace, with
// that workspace's legacy registry as XDG_STATE_HOME, so nothing touches the person's own
// environments. Results go to artifacts/delivery-evidence/desktop-app/f2-live.json, with
// machine paths replaced by placeholders.
//
//   FYSO_LIVE_WORKSPACE      disposable workspace; its state/ holds fyso/projects.txt
//   FYSO_LIVE_START          project folder (listed there) to start and stop
//   FYSO_LIVE_PASSWORD_FILE  that project's panel password (read, never printed)
//   FYSO_LIVE_TRAY=1         also check the tray over D-Bus (needs a desktop with a tray)
//   FYSO_LIVE_NO_TRAY=1      expect the window-only fallback (run under dbus-run-session)
//   FYSO_LIVE_LAUNCHES       launches timed for the perf box (default 3)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { readRegistry } from "../src/registry/store.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import type { Environment } from "../src/registry/model.ts";
import {
  appLaunch,
  chromiumSandboxProof,
  devElectron,
  evidence,
  executablePath,
  exists,
  listenerConfinement,
  listeners,
  log,
  packagedApp,
  panelBehindLogin,
  passEngineStep,
  repo,
  required as requiredBy,
  row,
  run,
  sandboxFlags,
  scrubber,
  sleep,
  waitState,
} from "./helpers.ts";
import { environmentEntries, menuText, trayClick, trayItem, trayMenu } from "./tray.ts";

const required = (name: string) => requiredBy(name, "driver/live.ts");

const workspace = await realpath(required("FYSO_LIVE_WORKSPACE"));
const startFolder = await realpath(required("FYSO_LIVE_START"));
const password = (await readFile(required("FYSO_LIVE_PASSWORD_FILE"), "utf8")).trim();
const checkTray = process.env.FYSO_LIVE_TRAY === "1";
const expectNoTray = process.env.FYSO_LIVE_NO_TRAY === "1";
const outputName = expectNoTray ? "f2-live-no-tray.json" : "f2-live.json";
const launches = Number(process.env.FYSO_LIVE_LAUNCHES || 3);
const stateHome = join(workspace, "state");
const fysoHome = await mkdtemp(join(workspace, "f2-home-"));

const result: Record<string, unknown> = { startedAt: new Date().toISOString() };
const scrub = scrubber({ [fysoHome]: "<fyso-home>", [workspace]: "<spike-workspace>", [repo]: "<repo>", [password]: "<password>" });

// --- The app ---

async function launch(flags: string[]): Promise<{ app: ElectronApplication; page: Page; ms: number; rows: number }> {
  const t0 = performance.now();
  const app = await electron.launch({
    ...appLaunch(flags),
    env: { ...process.env, FYSO_HOME: fysoHome, XDG_STATE_HOME: stateHome, FYSO_LANG: "es" } as Record<string, string>,
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('#list[data-ready="true"] article.environment', { timeout: 15_000 });
  const ms = Math.round(performance.now() - t0);
  return { app, page, ms, rows: await page.locator("article.environment").count() };
}

async function quit(app: ElectronApplication): Promise<void> {
  const pid = app.process().pid;
  await app.close();
  if (pid) assert.equal(await exists(`/proc/${pid}`), false, "app process still alive after quit");
}

async function topBarStrip(app: ElectronApplication): Promise<Buffer> {
  const png = await app.evaluate(async ({ desktopCapturer, screen }) => {
    const display = screen.getPrimaryDisplay();
    const width = Math.round(display.bounds.width * display.scaleFactor);
    const height = Math.round(display.bounds.height * display.scaleFactor);
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width, height } });
    const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]!;
    // Only the right part of the top bar, where the indicators sit: never the whole desktop.
    const left = Math.round(width * 0.6);
    return source.thumbnail.crop({ x: left, y: 0, width: width - left, height: Math.round(36 * display.scaleFactor) }).toPNG().toString("base64");
  });
  return Buffer.from(png, "base64");
}

// --- The run ---

await mkdir(evidence, { recursive: true });
const sandbox = await sandboxFlags();
result.chromiumOsSandbox = sandbox.label;
const flags = sandbox.flags;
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

let app: ElectronApplication | null = null;
let started: Environment | null = null;
try {
  const timings: number[] = [];
  let rows = 0;
  for (let i = 0; i < launches; i++) {
    const launched = await launch(flags);
    timings.push(launched.ms);
    rows = launched.rows;
    await quit(launched.app);
  }
  const registry = await readRegistry(fysoHome);
  started = registry.environments.find((e) => e.folder === startFolder) ?? null;
  assert.ok(started, "the start folder is not in the reconciled registry");
  const env = started;
  const blockBefore = await listeners(env.port);
  assert.deepEqual(blockBefore, [], `port block ${env.port} is in use before the run`);
  result.perf = { launchToRenderedListMs: timings, rows, registryEnvironments: registry.environments.length, budgetMs: 3000 };
  if (Math.max(...timings) > 3000) failures.push("perf");
  log(`launch to rendered list: ${timings.join(", ")} ms (${rows} rows)`);

  const launched = await launch(flags);
  app = launched.app;
  const page = launched.page;
  const mainPid = app.process().pid!;

  await check("chromiumSandbox", async () => {
    const proof = await chromiumSandboxProof(mainPid);
    if (packagedApp) {
      assert.equal(proof.anyNoSandboxFlag, false, "a process of the app runs with --no-sandbox");
      assert.equal(proof.renderersSandboxed, true, "renderers are not in their own namespace under seccomp");
    }
    return proof;
  });

  await check("rendererIsolation", async () => {
    const seen = await page.evaluate(() => ({
      require: typeof (globalThis as { require?: unknown }).require,
      process: typeof (globalThis as { process?: unknown }).process,
      api: Object.keys(window.fyso).sort(),
    }));
    assert.deepEqual(seen, {
      require: "undefined",
      process: "undefined",
      api: ["act", "biz", "bizView", "create", "createView", "onBiz", "onCreate", "onSnapshot", "onView", "snapshot", "texts"],
    });
    return { ...seen, url: page.url() };
  });

  if (!expectNoTray) await page.screenshot({ path: join(evidence, "f2-window.png") });

  await check("listMatchesRegistry", async () => {
    const ids = await page.locator("article.environment").evaluateAll((els) => els.map((e) => e.getAttribute("data-env-id")));
    assert.deepEqual(ids, registry.environments.map((e) => e.id));
    const states = await page.locator("article.environment [data-state]").evaluateAll((els) => els.map((e) => e.getAttribute("data-state")));
    return { environments: ids.length, states };
  });

  // Openers would launch the person's browser and file manager; record the calls instead.
  await app.evaluate(({ shell }) => {
    const calls: string[][] = [];
    (globalThis as { __opened?: string[][] }).__opened = calls;
    shell.openExternal = async (url: string) => void calls.push(["url", url]);
    shell.openPath = async (path: string) => (calls.push(["path", path]), "");
  });

  await check("start", async () => {
    await row(page, env.id).locator('button[data-action="start"]').click();
    const waited = await waitState(page, env.id, "running", 240_000);
    if (checkTray) {
      const labels = environmentEntries(await trayMenu(await trayItem(app!.process().pid!))).map((e) => e.label);
      assert.ok(labels.includes(`${env.name} · En marcha`), `tray does not show it running: ${labels.join(" | ")}`);
    }
    assert.equal(await exists(`/tmp/fyso-${(await readProjectInfo(env)).slug}-${env.port}.sock`), true);
    const services = await listenerConfinement([env.port, env.port + 1, env.port + 4]);
    for (const l of services) assert.deepEqual(l.appImageEnv ?? [], [], `port ${l.port} inherited the AppImage's environment`);
    return { ...waited, listeners: await listeners(env.port), services };
  });

  if (!expectNoTray) await page.screenshot({ path: join(evidence, "f2-window-running.png") });

  await check("panelBehindLogin", async () => {
    const panel = await panelBehindLogin(env, password);
    assert.ok([302, 401].includes(panel.anonymousStatus as number), "the panel answered without a login");
    assert.equal(panel.loginStatus, 200);
    assert.equal(panel.signedInStatus, 200);
    assert.equal(panel.signedInTitle, "Fyso");
    return panel;
  });

  await check("openPanelAndFolder", async () => {
    await row(page, env.id).locator('button[data-action="open-panel"]').click();
    await row(page, env.id).locator('button[data-action="open-folder"]').click();
    await page.waitForTimeout(500);
    const calls = await app!.evaluate(() => (globalThis as { __opened?: string[][] }).__opened);
    const info = await readProjectInfo(env);
    assert.deepEqual(calls, [
      ["url", info.panelUrl],
      ["path", env.folder],
    ]);
    return calls;
  });

  await check("stop", async () => {
    await row(page, env.id).locator('button[data-action="stop"]').click();
    const waited = await waitState(page, env.id, "stopped", 120_000);
    const open = await listeners(env.port);
    assert.deepEqual(open, [], `ports still listening: ${open.join(", ")}`);
    assert.equal(await exists(`/tmp/fyso-${(await readProjectInfo(env)).slug}-${env.port}.sock`), false);
    return { ...waited, listeners: open };
  });

  await check("noCurrentInWindow", async () => {
    // Each row keeps its own four actions; nothing marks one environment as current.
    const actions = await page.locator("article.environment").evaluateAll((els) =>
      els.map((e) => [...e.querySelectorAll("button[data-action]")].map((b) => b.getAttribute("data-action"))),
    );
    for (const a of actions) assert.deepEqual(a, [a[0] === "stop" ? "stop" : "start", "open-panel", "open-folder", "remove"]);
    assert.equal(await page.locator("article[data-current], .pill.current").count(), 0);
    return { actions: actions[0] };
  });

  if (checkTray) {
    await check("tray", async () => {
      const tray = await trayItem(mainPid);
      const before = await trayMenu(tray);
      const envEntries = environmentEntries(before);
      // One top-level entry per environment, in registry order, each opening its own submenu.
      assert.deepEqual(envEntries.map((e) => e.label.split(" · ")[0]), registry.environments.map((e) => e.name), "tray lists every environment");
      // No environment is marked, and no submenu has a check or a "make current" entry.
      assert.ok(!envEntries.some((e) => e.label.startsWith("✓")), "an environment is marked in the tray");
      const all = (m: readonly { toggle: string | null; label: string; children: readonly unknown[] }[]): { toggle: string | null; label: string }[] =>
        m.flatMap((e) => [e, ...all(e.children as typeof m)]);
      assert.deepEqual(all(before).filter((e) => e.toggle !== null).map((e) => e.label), [], "a tray entry exports a toggle");
      assert.deepEqual(envEntries.map((e) => e.children.map((c) => c.label)), envEntries.map(() => ["Abrir panel", "Iniciar", "Abrir carpeta"]));
      const strip = await topBarStrip(app!);
      await writeFile(join(evidence, "f2-tray-topbar.png"), strip);

      const mine = (label: string) => label.startsWith(`${env.name} · `);
      // Start it from its own submenu.
      await trayClick(tray, mine, "Iniciar");
      const startedFromTray = await waitState(page, env.id, "running", 240_000);
      const running = await trayMenu(tray);
      const runningEntry = environmentEntries(running).find((e) => mine(e.label))!;
      assert.equal(runningEntry.label, `${env.name} · En marcha`);

      // Open its panel and folder from its submenu: the right targets.
      const opened = (await app!.evaluate(() => (globalThis as { __opened?: string[][] }).__opened))!.length;
      await trayClick(tray, mine, "Abrir panel");
      await trayClick(tray, mine, "Abrir carpeta");
      await page.waitForTimeout(500);
      const calls = (await app!.evaluate(() => (globalThis as { __opened?: string[][] }).__opened))!.slice(opened);
      const info = await readProjectInfo(env);
      assert.deepEqual(calls, [
        ["url", info.panelUrl],
        ["path", env.folder],
      ]);

      // Stop it from its submenu.
      await trayClick(tray, mine, "Detener");
      const stoppedFromTray = await waitState(page, env.id, "stopped", 120_000);
      const open = await listeners(env.port);
      assert.deepEqual(open, [], `ports still listening: ${open.join(", ")}`);

      await sleep(300); // the menu is rebuilt on the next snapshot
      const after = await trayMenu(tray);

      await trayClick(tray, (label) => label === "Nuevo entorno…");
      await page.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])", { timeout: 5000 });
      await page.screenshot({ path: join(evidence, "f2-window-new-engines.png") });
      await passEngineStep(page);
      await page.screenshot({ path: join(evidence, "f2-window-new.png") });
      return {
        trayItem: { ownerPid: "the app's main process" },
        menuBefore: menuText(before),
        menuWhileRunning: menuText(running),
        menuAfter: menuText(after),
        startFromSubmenu: startedFromTray,
        openFromSubmenu: { calls },
        stopFromSubmenu: { ...stoppedFromTray, listeners: open },
        newEnvironmentOpensEngine: true,
      };
    });

    await check("closeKeepsAppInTray", async () => {
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      await page.waitForTimeout(500);
      const hidden = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()));
      assert.deepEqual(hidden, [false], "closing the window should hide it");
      assert.equal(await exists(`/proc/${mainPid}`), true, "the app quit on close");
      await trayClick(await trayItem(mainPid), (label) => label === "Abrir Fyso");
      await page.waitForTimeout(500);
      const shown = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()));
      assert.deepEqual(shown, [true], "Abrir Fyso should bring the window back");
      return { afterClose: "hidden, app alive", afterOpenFromTray: "visible" };
    });

    await check("secondLaunchFocusesFirst", async () => {
      // Hide the window, then open the app again the way a person would: the second process
      // must hand over to the first (single-instance lock) and exit, and the window come back.
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      await page.waitForTimeout(500);
      const { executablePath: exe, args, cwd } = appLaunch(flags);
      const t0 = performance.now();
      const second = await new Promise<{ code: number | null; pid: number | undefined }>((resolve, reject) => {
        const child = spawn(exe, args, { cwd, env: { ...process.env, FYSO_HOME: fysoHome, XDG_STATE_HOME: stateHome, FYSO_LANG: "es" }, stdio: "ignore" });
        const timer = setTimeout(() => (child.kill("SIGTERM"), reject(new Error("the second launch did not exit"))), 20_000);
        child.on("exit", (code) => (clearTimeout(timer), resolve({ code, pid: child.pid })));
      });
      const exitMs = Math.round(performance.now() - t0);
      await page.waitForTimeout(500);
      const windows = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), focused: w.isFocused() })));
      assert.equal(second.code, 0);
      assert.equal(windows.length, 1, "one window, no second app");
      assert.equal(windows[0]!.visible, true, "the first app's window did not come back");
      const tray = await trayItem(mainPid);
      return { secondExit: second.code, secondExitMs: exitMs, firstWindow: windows[0], trayStillOwnedByFirst: Boolean(tray.bus && tray.menu) };
    });
  }

  await check("registryCurrentUntouched", async () => {
    const after = (await readRegistry(fysoHome)).current;
    assert.equal(after, registry.current, "the app changed the registry's current");
    return { before: registry.current, after };
  });

  if (expectNoTray) {
    await check("noTrayFallback", async () => {
      const notice = page.locator("#notice");
      assert.equal(await notice.isVisible(), true);
      const text = await notice.textContent();
      assert.match(text ?? "", /barra superior/);
      await page.screenshot({ path: join(evidence, "f2-window-no-tray.png") });
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      const deadline = Date.now() + 10_000;
      while ((await exists(`/proc/${mainPid}`)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await exists(`/proc/${mainPid}`), false, "without a tray, closing the window must quit");
      app = null;
      return { notice: text, closingWindowQuits: true };
    });
  } else {
    await check("quit", async () => {
      await quit(app!);
      app = null;
      return { exited: true };
    });
  }

  if (checkTray) {
    // The same top-bar strip with the app gone, captured by a bare Electron with no tray,
    // so the two pictures differ only by the app's icon.
    await check("topBarWithoutApp", async () => {
      const bare = join(fysoHome, "bare");
      await mkdir(bare, { recursive: true });
      await writeFile(join(bare, "package.json"), '{"main":"main.cjs"}');
      await writeFile(join(bare, "main.cjs"), 'require("electron").app.on("window-all-closed", () => {});\n');
      const capturer = await electron.launch({ executablePath: devElectron, args: ["--no-sandbox", `--user-data-dir=${join(bare, "profile")}`, bare], timeout: 30_000 });
      try {
        await new Promise((r) => setTimeout(r, 1000)); // let the shell drop the app's icon
        await writeFile(join(evidence, "f2-tray-topbar-without-app.png"), await topBarStrip(capturer));
      } finally {
        await capturer.close();
      }
    });
  }
} finally {
  if (app) await app.close().catch(() => {});
  if (started && (await listeners(started.port)).length) {
    // Never leave the disposable environment running, whatever failed.
    await run("mise", ["run", "down"], { cwd: started.folder, env: { ...process.env, XDG_STATE_HOME: stateHome } }).catch(() => {});
    failures.push("cleanup");
  }
  if (started) result.blockAfter = { listeners: await listeners(started.port) };
  result.finishedAt = new Date().toISOString();
  result.failures = failures;
  await writeFile(join(evidence, outputName), JSON.stringify(scrub(result), null, 2) + "\n");
  log(failures.length ? `FAILED: ${failures.join(", ")}` : "all checks passed");
  process.exitCode = failures.length ? 1 : 0;
}
