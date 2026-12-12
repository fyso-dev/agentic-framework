import { test, expect } from "@playwright/test";
import { copyFile, mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { quit, selectFolder } from "../driver/create-flow.ts";
import { appLaunch, appRoot, packagedApp, passEngineStep, required, sandboxFlags } from "../driver/helpers.ts";
import { environmentEnv } from "./environment-env.ts";

test("read the base team while installing", { tag: "@local" }, async ({}, info) => {
  test.skip(process.platform === "win32" || packagedApp !== null, "Requires the development Python installer hook");
  const dir = await mkdtemp(join(required("FYSO_SMOKE_DIR", "workbench"), "case-"));
  const resources = join(dir, "installer");
  const projects = join(dir, "environments");
  await Promise.all([resources, projects].map(path => mkdir(path)));
  await copyFile(join(appRoot, "test", "create", "fake-install.py"), join(resources, "install.py"));
  const env = {
    ...environmentEnv(dir, join(dir, "home")),
    FYSO_DESKTOP_INSTALLER_RESOURCES: resources,
    FYSO_DESKTOP_SKIP_PREFLIGHT: "1",
    FYSO_LANG: "es",
    FAKE_MODE: "hold",
    FAKE_RECORD: join(dir, "install-record.json"),
  };
  const { flags } = process.platform === "linux" ? await sandboxFlags() : { flags: [] };
  const app = await electron.launch({ ...appLaunch(flags), chromiumSandbox: !flags.length, env });
  try {
    const page = await app.firstWindow();
    await page.emulateMedia({ colorScheme: null, reducedMotion: "no-preference" });
    const dark = () => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    if (await dark()) await page.click("#theme");
    await expect.poll(dark).toBe(false);
    await passEngineStep(page, "claude");
    for (const theme of ["light", "dark"]) {
      await expect.poll(dark).toBe(theme === "dark");
      for (const key of ["local", "biz"]) {
        await expect(page.locator(`#choose-${key} .choice-action`)).toBeInViewport({ ratio: 1 });
      }
      expect(await page.locator(".choice-art use").evaluateAll(icons =>
        icons.filter(icon => icon.getBoundingClientRect().width > 0).length)).toBe(3);
      await page.screenshot({ animations: "disabled", path: info.outputPath(`choice-${theme}.png`) });
      await page.click("#theme");
    }
    await expect.poll(dark).toBe(false);
    await page.click("#choose-local");
    await selectFolder(app, page, projects);
    await page.fill('input[name="name"]', "Estudio");
    await page.click('#language button[lang="en"]');
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator('input[name="name"]')).toHaveValue("Estudio");
    await page.click('#language button[lang="es"]');
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await page.clock.install();
    await page.click("#create-submit");
    await expect(page.locator("#create-target")).not.toBeEmpty();
    await expect(page.locator(".stage-segment")).toHaveCount(await page.locator("#create-stages li").count());
    await expect(page.locator('.stage-segment[data-state="now"]')).toHaveCount(1);
    const cards = page.locator("#wizard-team article");
    await expect(cards.first()).toBeVisible();
    await page.screenshot({ animations: "disabled", path: info.outputPath("reading.png") });
    expect((await cards.first().boundingBox())!.x).toBeGreaterThan((await page.locator("#create-stages").boundingBox())!.x);
    await page.clock.runFor(12100);
    await expect(cards.nth(1)).toBeVisible();
    await page.click("#guide-previous");
    await page.clock.runFor(12100);
    await expect(cards.first()).toBeVisible();
    await page.click("#guide-next");
    await expect(cards.nth(1)).toBeVisible();
    await page.click("#theme");
    await expect.poll(dark).toBe(true);
    await expect(page.locator("#wizard-team")).not.toContainText(/Dagu|CLI/i);
    await page.screenshot({ animations: "disabled", path: info.outputPath("dark.png") });
    await page.click('#language button[lang="en"]');
    await expect(page.locator("#guide-title")).toHaveText("Meet the base team");
    await expect(page.locator("#wizard-progress")).toContainText("Step");
    await expect(page.locator("#guide-next")).toHaveAccessibleName("Next agent");
    await expect(cards.nth(1)).toBeVisible();
    await expect(page.locator("#guide-toggle")).toHaveText("Play");
    await page.click('#language button[lang="es"]');
    await expect(page.locator("#wizard-progress")).toContainText("Paso");
    const win = await app.browserWindow(page);
    await win.evaluate(w => w.setSize(560, 480));
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(560);
    await page.screenshot({ animations: "disabled", path: info.outputPath("small.png") });
    await expect(page.locator("#guide-next")).toBeInViewport({ ratio: 1 });
    for (let index = 0; index < 5; index++) {
      await expect(page.locator("#wizard-team blockquote:visible")).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.click("#guide-next");
    }
    await page.click("#create-cancel");
    await expect(page.locator("#create-partial")).toBeVisible();
    await expect(page.locator("#wizard-team")).toBeHidden();
    await page.click('#language button[lang="en"]');
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.locator("#theme")).toHaveAccessibleName("Switch to light theme");
    await expect(page.locator('#language button[aria-pressed="true"]')).toHaveText("EN");
  } finally {
    await quit(app);
  }
});
