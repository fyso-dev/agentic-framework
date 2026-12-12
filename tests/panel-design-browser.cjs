// Render the committed panel with its offline scenarios using Desktop's Playwright.
const assert = require("node:assert/strict");
const { chromium } = require("../installer/desktop/node_modules/playwright-core");
const { join, resolve, sep } = require("node:path");
const { mkdtemp } = require("node:fs/promises");
const { tmpdir } = require("node:os");

async function main() {
  const dist = resolve(__dirname, "../template/framework/panel/dist");
  const output = await mkdtemp(join(tmpdir(), "fyso-panel-design-"));
  console.log(output);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
  try {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      const path = resolve(dist, url.pathname.slice(1) || "index.html");
      if (url.origin !== "http://panel.localhost" || !path.startsWith(dist + sep)) return route.abort();
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ path });
    });
    page.setDefaultTimeout(5000);
    for (const [width, theme, lang] of [[1280, "light", "es"], [390, "dark", "en"]]) {
      await page.setViewportSize({ width, height: 860 });
      for (const [name, route, selector] of [
        ["failed", "", ".step.is-failed"], ["ready", "", "#ready-t"],
        ["bots", "bots", "a.bots-pick"], ["apps", "apps", "a.ap-tile"],
        ["usage", "observability", "main .banner-down"], ["ai", "mcp", ".as-card"], ["connectors", "connectors", ".connectors-page"],
      ]) {
        const scenario = name === "failed" ? "failed" : "ready";
        await page.goto(`http://panel.localhost/?mock=${scenario}&theme=${theme}&lang=${lang}#/${route}`);
        await page.locator(selector).first().waitFor();
        if (name === "bots") {
          await page.locator(selector).first().click();
          await page.locator(".bd-tabs button[aria-selected=true]").first().waitFor();
        }
        await page.locator(".fy-" + theme).first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(output, name + "-" + theme + ".png") });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + " " + theme);
        if (name === "failed") {
          const states = sel => page.locator(sel).evaluateAll(nodes => nodes.map(n => n.dataset.state));
          const steps = await states(".steps > li");
          const shadow = await page.locator(".step.is-failed").first().evaluate(n => getComputedStyle(n).boxShadow);
          assert.match(shadow, /inset/);
          assert.deepEqual(await states(".progress-bar > span"), steps);
          assert.equal(Number(await page.locator(".progress-bar").getAttribute("aria-valuenow")), steps.filter(s => s === "done").length);
        }
        if (name === "apps") {
          assert.equal(await page.locator("a.ap-tile .ap-go").count(), await page.locator("a.ap-tile").count());
          assert.equal(await page.locator(".ap-tile.off .ap-go").count(), 0);
        }
        assert.deepEqual(errors, []);
        console.log(name, theme, "passed");
      }
    }
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
