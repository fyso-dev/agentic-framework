// D109 in the real app: a create that fails, "Que lo arregle Claude Code" with a fake `claude`
// that streams a few stream-json records and writes report.md, the report shown redacted, and
// "Publicar en GitHub" through a fake `gh` that records its arguments.
// The failure comes from test/create/fake-install.py standing in for install.py
// (FYSO_DESKTOP_INSTALLER_RESOURCES), and the fakes come first on the PATH
// (FYSO_DESKTOP_EXTRA_PATH): both development-only hooks of main.ts, refused by a package.
import assert from "node:assert/strict";
import { test, expect } from "@playwright/test";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { quit } from "../driver/create-flow.ts";
import { appLaunch, appRoot, packagedApp, passEngineStep, required, sandboxFlags } from "../driver/helpers.ts";
import { environmentEnv } from "./environment-env.ts";

const header = "the workbench launchers";
const cases = [
  { mode: "fail-workflow", label: "after creating a folder", view: "#create-partial", error: "#create-partial-message", message: /tool_node/ },
  { mode: "refuse", label: "before creating a folder", view: "#create-form", error: "#create-error", message: /already open/ },
];

for (const scenario of cases) {
  test(`a failed create ${scenario.label}: the engine reports and the app publishes on a click`, {
    tag: "@local",
    annotation: { type: "issue", description: "D109" },
  }, async ({}, testInfo) => {
    test.skip(process.platform === "win32", "the failure is forced with fake-install.py, which stands in for install.py; native Windows creates through its PowerShell installer");
    test.skip(packagedApp !== null, "the failing installer and fake commands are development-only hooks a package refuses");
    const dir = await mkdtemp(join(required("FYSO_SMOKE_DIR", header), "case-"));
    const home = join(dir, "home");
    const resources = join(dir, "installer");
    const bin = join(dir, "bin");
    const calls = join(dir, "calls");
    const projects = join(dir, "environments");
    await Promise.all([resources, bin, projects].map((d) => mkdir(d, { recursive: true })));
    await copyFile(join(appRoot, "test", "create", "fake-install.py"), join(resources, "install.py"));
    const cli = join(appRoot, "test", "create", "fake-cli.mjs");
    for (const role of ["claude", "gh"]) await writeFile(join(bin, role), `#!/bin/sh\nexec "${process.execPath}" "${cli}" ${role} "$@"\n`, { mode: 0o755 });
    const env = {
      ...environmentEnv(dir, home),
      FYSO_DESKTOP_INSTALLER_RESOURCES: resources,
      FYSO_DESKTOP_EXTRA_PATH: bin,
      FYSO_DESKTOP_SKIP_PREFLIGHT: "1",
      FAKE_MODE: scenario.mode,
      FAKE_RECORD: join(dir, "install-record.json"),
      FAKE_CLI_RECORD: calls,
    };
    const sandbox = process.platform === "linux" ? await sandboxFlags() : { flags: [], label: "on" };
    const app = await electron.launch({ ...appLaunch(sandbox.flags), chromiumSandbox: sandbox.flags.length === 0, env, timeout: 60_000 });
    try {
      const page = await app.firstWindow();
      await test.step("Create an environment that fails", async () => {
        await page.waitForSelector("#new-view:not([hidden]) #new-choice:not([hidden])", { timeout: 30_000 });
        await page.click("#choose-local");
        await passEngineStep(page, "claude");
        await app.evaluate(async ({ dialog }, path) => {
          const show = dialog.showOpenDialog;
          dialog.showOpenDialog = async () => {
            dialog.showOpenDialog = show;
            return { canceled: false, filePaths: [path] };
          };
        }, projects);
        await page.click("#create-choose");
        await expect(page.locator("#create-folder")).toHaveText(projects);
        await page.fill('input[name="name"]', "Fix me");
        await page.click("#create-submit");
        await expect(page.locator(scenario.view)).toBeVisible({ timeout: 60_000 });
        await expect(page.locator(scenario.error)).toContainText(scenario.message);
      });
      await test.step("Offer the environment's engine", async () => {
        const start = page.locator("#fix-start");
        await expect(start).toBeVisible({ timeout: 60_000 });
        await expect(start).toHaveText(/Claude Code/);
        await expect(page.locator("#fix-hint")).toBeHidden();
        await testInfo.attach("Fix offered", { body: await page.screenshot(), contentType: "image/png" });
        await start.click();
      });
      await test.step("Stream its lines, then show the report redacted", async () => {
        await expect(page.locator("#fix-lines")).toContainText("Reading the install log.", { timeout: 60_000 });
        await expect(page.locator("#fix-lines")).toContainText("→ Bash: mise run doctor");
        await expect(page.locator("#fix-report")).toBeVisible({ timeout: 60_000 });
        await expect(page.locator("#fix-report-title")).toContainText("mise could not install node on a fresh machine");
        const body = page.locator("#fix-report-body");
        await expect(body).toContainText("Token seen: [redacted]");
        await expect(body).toContainText("~/fyso/create.log");
        await expect(body).not.toContainText("sk-ant-oat01-");
        await expect(page.locator("#report-open")).toBeHidden();
        assert.equal((await readFile(join(calls, "calls.jsonl"), "utf8")).includes('"issue","create"'), false, "nothing published before the click");
        await testInfo.attach("Fix report", { body: await page.screenshot(), contentType: "image/png" });
      });
      await test.step("Publish with gh on the click", async () => {
        await page.click("#report-publish");
        const url = "https://github.com/fyso-dev/agentic-framework/issues/4242";
        await expect(page.locator("#report-view-issue")).toHaveText(url, { timeout: 30_000 });
        const recorded = (await readFile(join(calls, "calls.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { role: string; args: string[]; cwd: string });
        const engine = recorded.find((c) => c.role === "claude" && c.args[0] === "-p");
        assert.ok(engine, "the fake claude ran headless");
        const cwd = await realpath(engine.cwd);
        if (scenario.mode === "fail-workflow") {
          assert.equal(cwd, await realpath(join(projects, "fake-project")), "it worked in the project folder");
          assert.equal(engine.args[7], "--add-dir");
        } else {
          assert.ok(cwd.startsWith(await realpath(dir) + "/"), "it worked inside the isolated fixture");
          assert.match(cwd, /\/fix\/[^/]+$/);
          assert.match(await readFile(join(cwd, "context.md"), "utf8"), /Only diagnose and report/);
          assert.equal(engine.args.includes("--add-dir"), false);
        }
        assert.deepEqual(engine.args.slice(2, 7), ["--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits"]);
        const create = recorded.find((c) => c.role === "gh" && c.args[0] === "issue");
        assert.ok(create, "gh issue create ran");
        assert.deepEqual(create.args.slice(0, 6), ["issue", "create", "--repo", "fyso-dev/agentic-framework", "--title", "mise could not install node on a fresh machine"]);
        assert.equal(create.args[6], "--body-file");
        assert.deepEqual(create.args.slice(8), ["--label", "installer"]);
        assert.equal((await readFile(create.args[7]!, "utf8")).includes("sk-ant-oat01-"), false, "gh got the redacted body");
        await testInfo.attach("Published", { body: await page.screenshot(), contentType: "image/png" });
      });
    } finally {
      await quit(app);
    }
  });
}
