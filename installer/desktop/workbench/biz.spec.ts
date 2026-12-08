import { test, type TestInfo } from "@playwright/test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { runBizFlow } from "../driver/biz-flow.ts";
import { fakeBizTarget } from "../driver/fake-biz.ts";
import { required, run } from "../driver/helpers.ts";
import { environmentEnv } from "./environment-env.ts";
import { loadLocalBiz } from "./local-biz.ts";
import { freePortBlock } from "./ports.ts";

const initialRef = "2a2e9648b35d2f30493585506b0d098cd1d6170e"; // desktop.yml's Biz fixture
const updatedRef = "e196bba422883cfd87cef3a17eae3560facbc42a";
const header = "the workbench launchers";

async function runWorkbenchBiz(testInfo: TestInfo, sessionRecovery = false): Promise<void> {
  const localRoot = process.env.FYSO_WORKBENCH_BIZ_ROOT;
  const root = required("FYSO_SMOKE_DIR", header);
  const dir = await mkdtemp(join(root, "case-"));
  const home = join(dir, "biz-home");
  const systemHome = join(dir, "system-home");
  const config = join(systemHome, ".config");
  const key = join(config, "mise", "age.txt");
  const isolatedEnv = {
    ...environmentEnv(dir, home),
    // Unconfined Unix services clear custom key variables. Use mise's default key
    // location inside the test home so the desktop and its Dagu jobs share the key.
    ...(process.platform === "win32" ? {} : {
      HOME: systemHome,
      XDG_CONFIG_HOME: config,
      MISE_CONFIG_DIR: join(config, "mise"),
      SOPS_AGE_KEY_FILE: key,
      MISE_SOPS_AGE_KEY_FILE: key,
    }),
    PI_CODING_AGENT_DIR: join(systemHome, ".pi", "agent"),
    CLAUDE_CONFIG_DIR: join(dir, "claude"),
    CODEX_HOME: join(dir, "codex"),
  };
  await mkdir(systemHome);
  const port = await freePortBlock(Number(required("FYSO_LIVE_PORT", header)), root);
  const biz = localRoot ? await loadLocalBiz(localRoot) : await fakeBizTarget(true);
  try {
    const source = await test.step("Prepare a disposable extension checkout", async () => {
      const folder = join(dir, "extension");
      await run("git", ["clone", "--no-local", "--no-checkout", "--no-tags", "--", process.env.FYSO_EXT_BIZ_SOURCE || "https://github.com/fyso-dev/fyso-ext-biz.git", folder]);
      const ref = sessionRecovery ? updatedRef : initialRef;
      await run("git", ["-C", folder, "checkout", "--detach", ref]);
      await run("git", ["-C", folder, "tag", sessionRecovery ? "v0.8.10" : "v0.8.8", ref]);
      return folder;
    });
    await runBizFlow({
      dir, port: String(port), biz, extensionSource: source, isolatedEnv, privateRun: Boolean(localRoot), sessionRecovery,
      step: (name, fn) => test.step(name, async () => {
        if (!localRoot) return fn();
        try { return await fn(); }
        catch { throw new Error(`${name} failed against local Biz.`); }
      }),
      advanceExtension: async () => {
        await run("git", ["-C", source, "checkout", "--detach", updatedRef]);
        await run("git", ["-C", source, "tag", "v0.8.10", updatedRef]);
        return "v0.8.10";
      },
    });
  } finally {
    await biz.close();
    if (!localRoot) {
      const evidence = join(dir, "evidence");
      await mkdir(evidence, { recursive: true });
      await testInfo.attach("Biz evidence", { path: join(evidence, `biz-${process.platform}.json`), contentType: "application/json" }).catch(() => {});
      for (const name of ["choice", "organization", "form", "create-end", "list-connected"]) {
        await testInfo.attach(name, { path: join(evidence, `biz-${name}.png`), contentType: "image/png" }).catch(() => {});
      }
    }
  }
}

test("create an environment from Fyso Business", { tag: "@biz" }, async ({}, testInfo) => {
  await runWorkbenchBiz(testInfo);
});

test("recover the Fyso Business panel session after restarting Desktop and the stack", { tag: "@biz-session-recovery" }, async ({}, testInfo) => {
  await runWorkbenchBiz(testInfo, true);
});

if (process.env.FYSO_WORKBENCH_BIZ_ROOT) {
  test("refuse Fyso Business access to a person without departments", { tag: "@biz" }, async () => {
    const biz = await loadLocalBiz(required("FYSO_WORKBENCH_BIZ_ROOT", header));
    await test.step("Verify the seeded person's MCP grant is refused", async () => {
      await biz.checkRefusal();
    });
  });
}
