// Live check: coming back to the window while a Fyso Business sign-in is under way. The app runs
// from this checkout against an empty, isolated FYSO_HOME and a stand-in Fyso Business
// (test/biz/fake-biz.ts, through FYSO_BIZ_URL) that also plays the browser. The person's moves
// are Electron's own events: hiding the window (they went to the browser), `activate` (a Dock
// click on macOS) and `second-instance` (opening Fyso again). Results:
// artifacts/delivery-evidence/desktop-app/return.json and return-*.png.
//
//   FYSO_LIVE_WORKSPACE  disposable folder for FYSO_HOME and XDG_STATE_HOME
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, type Page } from "playwright-core";
import { fakeBiz } from "../test/biz/fake-biz.ts";
import { appLaunch, log, passEngineStep, repo, required, sandboxFlags, scrubber, sleep } from "./helpers.ts";

const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/return.ts"));
const out = join(repo, "artifacts", "delivery-evidence", "desktop-app");
await mkdir(out, { recursive: true });
const home = await mkdtemp(join(workspace, "return-"));
const biz = await fakeBiz();
const { flags, label } = await sandboxFlags();
const app = await electron.launch({
  ...appLaunch(flags),
  env: { ...process.env, FYSO_HOME: home, XDG_STATE_HOME: join(home, "state"), FYSO_LANG: "es", FYSO_BIZ_URL: biz.origin } as Record<string, string>,
  timeout: 30_000,
});
const page: Page = await app.firstWindow();
await page.waitForSelector('#list[data-ready="true"]', { state: "attached" });
// The browser is the stand-in's: record the sign-in address instead of opening one.
await app.evaluate(({ shell }) => {
  const opened: string[] = [];
  (globalThis as { __opened?: string[] }).__opened = opened;
  shell.openExternal = async (url: string) => void opened.push(url);
});

const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible());
const hide = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.hide());
const emit = (event: "activate" | "second-instance") => app.evaluate(({ app }, e) => void app.emit(e), event);
/** What the window shows: the list, the engine, the choice, or the Biz flow's step. */
const screen = () =>
  page.evaluate(() => {
    const shown = (id: string) => !(document.getElementById(id) as HTMLElement).hidden;
    if (shown("list")) return "list";
    if (shown("engine-step")) return "engine";
    if (shown("new-choice")) return "choice";
    if (shown("biz-flow")) return `biz:${document.getElementById("biz-flow")!.getAttribute("data-biz")}`;
    return "new:other";
  });
async function until(what: string, check: () => Promise<boolean>, ms = 10_000): Promise<void> {
  for (const deadline = Date.now() + ms; !(await check()); await sleep(100)) assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
}
/** Hide the window, do `move`, and say what the window shows afterwards. */
async function comeBack(move: () => Promise<unknown>): Promise<{ visible: boolean; screen: string }> {
  await hide();
  await until("the window to hide", async () => !(await visible()));
  await move();
  await until("the window to show", visible);
  await sleep(300);
  return { visible: await visible(), screen: await screen() };
}

const result: Record<string, unknown> = { startedAt: new Date().toISOString(), chromiumOsSandbox: label, biz: "test/biz/fake-biz.ts (stand-in)" };
try {
  // Nothing under way: the Dock and a second launch keep whatever screen was open.
  await page.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])");
  result.idleOnEngine = { activate: await comeBack(() => emit("activate")), secondInstance: await comeBack(() => emit("second-instance")) };
  assert.deepEqual(result.idleOnEngine, { activate: { visible: true, screen: "engine" }, secondInstance: { visible: true, screen: "engine" } });
  await passEngineStep(page);
  result.idleOnChoice = { activate: await comeBack(() => emit("activate")), secondInstance: await comeBack(() => emit("second-instance")) };
  assert.deepEqual(result.idleOnChoice, { activate: { visible: true, screen: "choice" }, secondInstance: { visible: true, screen: "choice" } });
  await page.click("#back");
  result.idleOnList = await comeBack(() => emit("activate"));
  assert.deepEqual(result.idleOnList, { visible: true, screen: "list" });

  // Signing in: the person goes to the browser; a Dock click or opening Fyso again shows the sign-in.
  await page.click("#new");
  await passEngineStep(page);
  await page.click("#choose-biz");
  await page.waitForSelector('#biz-flow[data-biz="signing-in"]');
  const url = await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened?.[0] ?? "");
  assert.ok(url.startsWith(`${biz.origin}/oauth/authorize?`), "the sign-in opened the browser");
  result.signingIn = { activate: await comeBack(() => emit("activate")), secondInstance: await comeBack(() => emit("second-instance")) };
  assert.deepEqual(result.signingIn, { activate: { visible: true, screen: "biz:signing-in" }, secondInstance: { visible: true, screen: "biz:signing-in" } });

  // The tester's case: the window was left on the list (as a Dock click used to do) and hidden
  // behind the browser. Authorizing brings it to the front by itself, on the organization.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send("fyso:view", "list"));
  await until("the list", async () => (await screen()) === "list");
  result.callback = await comeBack(() => biz.browser(url));
  await page.waitForSelector('#biz-flow[data-biz="organization"]', { timeout: 10_000 });
  result.callback = { ...(result.callback as object), screenAfterListing: await screen(), organization: await page.locator("#biz-org-title").innerText() };
  assert.equal((result.callback as { visible: boolean }).visible, true, "the window did not come back");
  assert.equal((result.callback as { screenAfterListing: string }).screenAfterListing, "biz:organization");
  await page.screenshot({ path: join(out, "return-organization.png") });

  // Once there, a Dock click keeps the organization on screen.
  result.organization = await comeBack(() => emit("activate"));
  assert.deepEqual(result.organization, { visible: true, screen: "biz:organization" });
  await page.locator('[data-biz-view="organization"] .biz-cancel').click();
  await until("the grant to be revoked", async () => biz.revoked.length > 0);
  result.revokedOnCancel = biz.revoked.length;
} finally {
  await writeFile(join(out, "return.json"), JSON.stringify(scrubber({ [home]: "<fyso-home>", [workspace]: "<spike-workspace>", [biz.origin]: "<fake-biz>" })(result), null, 2) + "\n");
  await app.close();
  await biz.close();
}
log(`return: ${JSON.stringify(result)}`);
