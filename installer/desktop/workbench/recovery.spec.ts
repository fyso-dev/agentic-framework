// Real install, with a single failure at the last workflow step. Only the mise
// entry point is wrapped. The installer, workflow scheduler and project are real.
import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { quit, selectFolder } from "../driver/create-flow.ts";
import { appLaunch, packagedApp, passEngineStep, required, row, sandboxFlags, waitState } from "../driver/helpers.ts";
import { readPending } from "../src/create/pending.ts";
import { readRegistry } from "../src/registry/store.ts";
import { environmentEnv } from "./environment-env.ts";
import { freePortBlock } from "./ports.ts";

test("resume the real local workflow after restarting Desktop", { tag: "@recovery" }, async () => {
  test.skip(process.platform === "win32" || packagedApp !== null, "Exercises the development source workflow");
  const root = required("FYSO_SMOKE_DIR", "workbench");
  const dir = await mkdtemp(join(root, "case-"));
  const port = await freePortBlock(Number(required("FYSO_LIVE_PORT", "workbench")), root);
  const home = join(dir, "home");
  const projects = join(dir, "environments");
  const bin = join(dir, "bin");
  await mkdir(bin);
  const calls = join(dir, "commands");
  const mise = execFileSync("which", ["mise"], { encoding: "utf8" }).trim();
  await writeFile(join(bin, "mise"), `#!/bin/sh
set -e
case "$1 $2" in
  "run setup"|"run up"|"run doctor"|"install "*) echo "$1 $2" >> "$TEST_COMMANDS" ;;
esac
if [ "$1 $2" = "run up" ] && mkdir "$TEST_COMMANDS.once" 2>/dev/null; then
  echo "Workbench: stop before starting services" >&2
  exit 41
fi
exec "$TEST_MISE" "$@"
`, { mode: 0o755 });
  const env = environmentEnv(dir, home);
  env.FYSO_DESKTOP_EXTRA_PATH = bin;
  env.TEST_COMMANDS = calls;
  env.TEST_MISE = mise;
  env.DAGU_ENV_PASSTHROUGH_PREFIXES += ",TEST_COMMANDS,TEST_MISE";
  const { flags } = process.platform === "linux" ? await sandboxFlags() : { flags: [] };
  const launch = () => electron.launch({ ...appLaunch(flags), chromiumSandbox: !flags.length, env });
  const app = await launch();
  let original: string;
  let beforeRetry: string;
  try {
    const page = await app.firstWindow();
    await passEngineStep(page, "claude");
    await page.click("#choose-local");
    await selectFolder(app, page, projects);
    await page.fill('input[name="name"]', "Recover once");
    await page.fill('input[name="port"]', String(port));
    await page.check("#create-choose-password");
    await page.fill('input[name="chosen-password"]', "local recovery fixture");
    await page.click("#create-submit");
    await expect(page.locator("#create-partial:visible, #create-done:visible")).toBeVisible({ timeout: 240_000 });
    const pending = await readPending(home);
    console.log("Interrupted", pending?.phase, pending?.failedStep, pending?.checkpoint?.next, dir);
    await expect(page.locator("#create-resume")).toBeVisible();
    expect(pending?.checkpoint?.mode).toBe("dagu");
    expect(pending?.requiresPassword).toBe(false);
    expect(JSON.stringify(pending)).not.toContain("local recovery fixture");
    expect((await readRegistry(home)).environments).toHaveLength(0);
    original = pending!.folder;
    beforeRetry = await readFile(calls, "utf8");
    expect(beforeRetry).toContain("run up");
    expect(beforeRetry).toContain("install core:node");
    await writeFile(join(original, "preserve-me"), "untouched");
  } finally {
    await quit(app);
  }

  const again = await launch();
  try {
    const page = await again.firstWindow();
    await page.click("#create-pending-open", { timeout: 15000 });
    await page.click("#create-resume");
    await expect(page.locator("#create-running, #create-done").filter({ visible: true })).toBeVisible();
    await expect(page.locator("#create-running")).toBeHidden({ timeout: 180_000 });
    const retry = await readPending(home);
    if (retry) console.log("Retry stopped", retry.phase, retry.failedStep, retry.message);
    await expect(page.locator("#create-done")).toBeVisible();
    const { environments } = await readRegistry(home);
    expect(environments).toHaveLength(1);
    expect(environments[0]).toMatchObject({ folder: original, port });
    expect((await readdir(projects)).filter(name => !name.startsWith("."))).toEqual(["recover-once"]);
    expect(await readFile(join(original, "preserve-me"), "utf8")).toBe("untouched");
    expect(await readPending(home)).toBeNull();
    const commands = (await readFile(calls, "utf8")).trim().split("\n");
    console.log("Recovery", commands);
    expect(commands.filter(c => c === "run setup")).toHaveLength(1);
    expect(commands.filter(c => c === "run up")).toHaveLength(2);
    expect(commands.filter(c => c === "run doctor")).toHaveLength(1);
    expect((await readFile(calls, "utf8")).slice(beforeRetry.length).trim().split("\n"))
      .toEqual(["run up", "run doctor"]);
  } finally {
    const page = await again.firstWindow();
    const [environment] = (await readRegistry(home)).environments;
    try {
      if (environment) {
        if (await page.isVisible("#create-to-list")) await page.click("#create-to-list");
        await row(page, environment.id).locator('[data-action="stop"]').click({ timeout: 15000 });
        await waitState(page, environment.id, "stopped", 90_000);
      }
    } finally {
      await quit(again);
    }
  }
});
