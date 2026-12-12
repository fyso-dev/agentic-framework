import assert from "node:assert/strict";
import { test as base, expect, type TestInfo } from "@playwright/test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { checkLifecycle, createEnvironment, finishWindowsWatch, quit, startWindowsWatch } from "../driver/create-flow.ts";
import { appLaunch, packagedApp, passEngineStep, required, sandboxFlags } from "../driver/helpers.ts";
import { freePortBlock } from "./ports.ts";

import { environmentEnv } from "./environment-env.ts";

const header = "the workbench launchers";

type Desktop = {
  launch: () => ReturnType<typeof electron.launch>;
  close: (app: ElectronApplication) => Promise<void>;
  home: string;
  evidence: string;
  projectParent: string;
};

const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({}, use, testInfo) => {
    const root = required("FYSO_SMOKE_DIR", header);
    const dir = await mkdtemp(join(root, "case-"));
    const home = join(dir, "home");
    const evidence = join(dir, "evidence");
    const env = environmentEnv(dir, home);
    await mkdir(evidence);
    const sandbox = process.platform === "linux" ? await sandboxFlags() : { flags: [], label: "on" };
    console.log(`Artifacts: ${evidence}. Chromium sandbox: ${sandbox.label}.`);
    let traceNumber = 0;
    const traces = new Map<ElectronApplication, string>();
    const launch = async () => {
      const app = await electron.launch({
        ...appLaunch(sandbox.flags),
        chromiumSandbox: packagedApp !== null || sandbox.flags.length === 0,
        env,
        timeout: process.platform === "win32" ? 120_000 : 60_000,
      });
      const trace = testInfo.outputPath(`electron-${++traceNumber}.zip`);
      traces.set(app, trace);
      await app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
      for (const [stream, output] of [[app.process().stdout, process.stdout], [app.process().stderr, process.stderr]] as const) {
        stream?.on("data", (chunk: Buffer) => output.write(chunk));
      }
      return app;
    };
    // Stop the trace while Electron's browser context still exists.
    const close = async (app: ElectronApplication) => {
      const path = traces.get(app);
      try {
        if (path) {
          await app.context().tracing.stop({ path });
          await testInfo.attach("trace", { path, contentType: "application/zip" });
        }
      } finally {
        traces.delete(app);
        await quit(app);
      }
    };
    try {
      await use({ launch, close, home, evidence, projectParent: join(dir, "environments") });
    } finally {
      for (const app of traces.keys()) await close(app).catch(() => {});
    }
  },
});

test("first-run smoke", { tag: "@local" }, async ({ desktop }, testInfo) => {
  const app = await test.step("Launch Fyso with a fresh registry", desktop.launch);
  try {
    const page = await app.firstWindow();
    await test.step("Show the engine first, then the local and Business choices", async () => {
      await expect(page.locator("#new-view:not([hidden]) #engine-step:not([hidden])")).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("#new-choice")).toBeHidden();
      await testInfo.attach("First-run engine", { body: await page.screenshot(), contentType: "image/png" });
      await passEngineStep(page);
      await expect(page.locator("#choose-local")).toBeVisible();
      await expect(page.locator("#choose-biz")).toBeVisible();
      await testInfo.attach("First-run choice", { body: await page.screenshot(), contentType: "image/png" });
    });
    await test.step("Navigate back and change the engine from the local form", async () => {
      await page.click("#choose-local");
      await expect(page.locator("#create-form")).toBeVisible();
      await page.click("#create-engine-change");
      await passEngineStep(page, "codex", "form");
      await expect(page.locator('#create-form input[name="engine"]:checked')).toHaveValue("codex");
      await page.click("#back-choice");
      await expect(page.locator("#new-choice")).toBeVisible();
      await page.click("#back-choice");
      await expect(page.locator("#engine-step")).toBeVisible();
    });
    await test.step("Open a new environment from the list", async () => {
      await page.click("#back");
      await page.click("#new");
      await expect(page.locator("#engine-step")).toBeVisible();
      await expect(page.locator("#new-choice")).toBeHidden();
    });
  } finally {
    await desktop.close(app);
  }
});

async function runCreate(desktop: Desktop, testInfo: TestInfo, lifecycle: boolean) {
  const port = await freePortBlock(Number(required("FYSO_LIVE_PORT", header)), required("FYSO_SMOKE_DIR", header));
  console.log(`Environment port block starts at ${port}`);
  const watch = await startWindowsWatch();
  const result: Record<string, unknown> = { platform: process.platform, arch: process.arch };
  const hooks = {
    ...desktop, watch, result, step: test.step,
    capture: async (name: string, page: Page) => {
      await testInfo.attach(name, { body: await page.screenshot({ timeout: 10_000 }), contentType: "image/png" });
    },
  };
  try {
    const environment = await createEnvironment({
      ...hooks, port: String(port), registerPartial: lifecycle,
    });
    if (lifecycle) {
      assert.ok(environment);
      await checkLifecycle({ ...hooks, environment });
    } else if (watch) {
      try {
        await finishWindowsWatch(watch, result);
      } finally {
        await writeFile(join(desktop.evidence, "create.json"), JSON.stringify(result, null, 2) + "\n");
      }
    }
  } finally {
    await watch?.stop();
    await testInfo.attach("Create evidence", { path: join(desktop.evidence, "create.json"), contentType: "application/json" }).catch(() => {});
  }
}

test("create a local environment", { tag: "@local" }, async ({ desktop }, testInfo) => {
  await runCreate(desktop, testInfo, false);
});

test("run the environment lifecycle from the list", { tag: "@local" }, async ({ desktop }, testInfo) => {
  await runCreate(desktop, testInfo, true);
});
