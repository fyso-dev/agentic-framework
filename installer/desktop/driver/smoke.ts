// Packaged-app smoke check, the same on Linux, macOS and Windows (.github/workflows/desktop.yml):
// Open the package with fresh data folders, check the engine and environment choices,
// and expect a clean exit.
//
//   FYSO_LIVE_APP      the packaged executable (/opt/Fyso/fyso, Fyso.app/Contents/MacOS/Fyso, fyso.exe)
//   FYSO_SMOKE_DIR     an empty folder for this run's data folders and its evidence
//   FYSO_SMOKE_TRAY    "on" or "off": whether this desktop is expected to show a tray icon
//
// Evidence: <FYSO_SMOKE_DIR>/evidence/smoke.json, first-run-engines.png and first-run.png (no machine paths in them).
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { passEngineStep } from "./helpers.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see the header of driver/smoke.ts)`);
  return value;
}

const executablePath = required("FYSO_LIVE_APP");
const dir = required("FYSO_SMOKE_DIR");
const expectTray = required("FYSO_SMOKE_TRAY");
assert.ok(expectTray === "on" || expectTray === "off", "FYSO_SMOKE_TRAY is on or off");
const evidence = join(dir, "evidence");
await mkdir(evidence, { recursive: true });

// Every folder the app could write in is this run's: the registry, Chromium's profile, the
// legacy registries it reads.
const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  FYSO_HOME: join(dir, "home"),
  XDG_STATE_HOME: join(dir, "state"),
  XDG_CONFIG_HOME: join(dir, "config"),
  XDG_DATA_HOME: join(dir, "data"),
  FYSO_LANG: "en",
};
delete env.ELECTRON_RUN_AS_NODE;

const t0 = performance.now();
// chromiumSandbox: Playwright otherwise adds --no-sandbox on Linux, which a package refuses.
const app = await electron.launch({ executablePath, args: [], env, chromiumSandbox: true, timeout: process.platform === "win32" ? 120_000 : 60_000 });
const output: string[] = [];
for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk: Buffer) => output.push(...chunk.toString("utf8").split(/\r?\n/).filter(Boolean)));
const exited = new Promise<number | null>((resolve) => app.process().once("exit", (code) => resolve(code)));
const consoleErrors: string[] = [];
const result: Record<string, unknown> = { platform: process.platform, arch: process.arch };
try {
  const page = await app.firstWindow();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(error.message));
  await page.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])", { timeout: 30_000 });
  result.launchToEngineMs = Math.round(performance.now() - t0);
  // Every font face the page declares loads from the package, and every image decodes.
  result.fonts = await page.evaluate(async () => {
    const faces = [...document.fonts];
    await Promise.allSettled(faces.map((f) => f.load()));
    return faces.map((f) => ({ family: f.family, weight: f.weight, status: f.status }));
  });
  result.images = await page.evaluate(() =>
    [...document.images].map((img) => ({ src: new URL(img.src).pathname, complete: img.complete, width: img.naturalWidth })),
  );
  result.title = await page.title();
  await page.screenshot({ path: join(evidence, "first-run-engines.png") });
  await passEngineStep(page);
  result.launchToChoiceMs = Math.round(performance.now() - t0);
  assert.ok(await page.locator("#choose-local").isVisible(), "local option is visible");
  assert.ok(await page.locator("#choose-biz").isVisible(), "Biz option is visible");
  await page.screenshot({ path: join(evidence, "first-run.png") });

  // The main process says it is ready once the tray (or its absence) is settled and the window opened.
  const readyBy = Date.now() + 15_000;
  let ready: string | undefined;
  while (!ready && Date.now() < readyBy) {
    ready = await app.evaluate(() => (globalThis as { fysoReady?: string }).fysoReady);
    if (!ready) await new Promise((r) => setTimeout(r, 200));
  }
  result.ready = ready ?? null;
  assert.ok(ready, `the app never said it was ready: ${output.join(" | ")}`);
  assert.match(ready, new RegExp(`, tray ${expectTray}, 0 environments$`), `tray expected ${expectTray}`);
  const fonts = result.fonts as { family: string; status: string }[];
  assert.ok(fonts.length >= 4, "the page declares its four font faces");
  assert.deepEqual(fonts.filter((f) => f.status !== "loaded"), [], "a font face did not load");
  const images = result.images as { src: string; complete: boolean; width: number }[];
  assert.ok(images.length > 0, "the page shows the Fyso mark");
  assert.deepEqual(images.filter((i) => !i.complete || i.width === 0), [], "an image did not load");
  assert.deepEqual(consoleErrors, [], "the window logged errors");
} finally {
  result.consoleErrors = consoleErrors;
  // Quit the way the tray's Quit does, then expect the process to end on its own with 0.
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  const code = await Promise.race([exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 20_000))]);
  result.exitCode = code;
  result.mainProcessOutput = output.filter((line) => !line.includes(dir));
  await writeFile(join(evidence, "smoke.json"), JSON.stringify(result, null, 2) + "\n");
  if (code === "timeout") await app.close().catch(() => {});
}
assert.equal(result.exitCode, 0, "the app did not quit cleanly");
console.log(`smoke: ${process.platform}/${process.arch} first-run engine in ${String(result.launchToEngineMs)} ms, choice in ${String(result.launchToChoiceMs)} ms, ${String(result.ready)}, exit ${String(result.exitCode)}`);
