import { spawnSync } from "node:child_process";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PORT_BLOCK_SIZE } from "../src/registry/model.ts";
import { appRoot, devElectron, exists, repo, sandboxFlags } from "../driver/helpers.ts";
import { loadLocalBiz } from "./local-biz.ts";
import { checkPortStart, freePortBlock } from "./ports.ts";

function run(command: string, args: string[], env = process.env): number {
  const result = spawnSync(command, args, { cwd: appRoot, env, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function hostMiseData(): string {
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "mise");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "mise");
}

/**
 * mise before 2026.12.2 built with native-tls (Homebrew's) cannot reach Sigstore's TLS 1.3-only
 * CDN on macOS, so a clean install of tools verified by attestations fails (jdx/mise#16409).
 */
function warnOldMise(): void {
  if (process.platform !== "darwin") return;
  const out = spawnSync("mise", ["--version"], { encoding: "utf8" }).stdout ?? "";
  const version = out.match(/(\d{4})\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  if (!version) return;
  const [y, m, p] = version as [number, number, number];
  if (y * 10_000 + m * 100 + p < 20_261_202) {
    console.warn(`Fyso Workbench: mise ${y}.${m}.${p} may fail to verify tools with Sigstore on macOS (jdx/mise#16409, fixed in 2026.12.2). Update mise if the create stops at the tool install.`);
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: {
    workbench: { type: "boolean" }, keep: { type: "boolean" },
    "biz-local": { type: "boolean" }, "biz-root": { type: "string" },
    app: { type: "string" }, port: { type: "string" }, grep: { type: "string" },
    "clean-mise": { type: "boolean" },
  } });
  let bizRoot: string | undefined;
  if (values["biz-local"]) {
    const root = values["biz-root"] ?? process.env.FYSO_BUSINESS_ROOT;
    if (!root) throw new Error("--biz-local requires --biz-root or FYSO_BUSINESS_ROOT.");
    bizRoot = resolve(root);
    await loadLocalBiz(bizRoot);
  }
  const start = Number(values.port ?? process.env.FYSO_LIVE_PORT ?? 47700);
  checkPortStart(start);
  const path = values.app ?? process.env.FYSO_LIVE_APP;
  const app = path ? resolve(path) : "";
  if (app) await access(app);
  const cli = join(appRoot, "node_modules", "@playwright", "test", "cli.js");
  if (!(await exists(cli))) {
    const npm = process.platform === "win32" ? "cmd.exe" : "npm";
    const args = ["ci", "--no-audit", "--no-fund"];
    if (run(npm, process.platform === "win32" ? ["/d", "/c", "npm", ...args] : args)) return 1;
  }
  if (!app) {
    if (!(await exists(devElectron)) && run(process.execPath, ["node_modules/electron/install.js"])) return 1;
    if (process.platform === "linux" && (await sandboxFlags()).flags.length) {
      console.warn("Fyso Workbench: chrome-sandbox is not root-owned 4755. Running without Chromium's OS sandbox (development only).");
    }
    if (process.platform !== "win32" && run("python3", ["../qt/build.py", "--target", "linux", "--prepare-only", "--output", ".data/installer"])) return 1;
  }
  if (values.workbench && run(process.execPath, [cli, "install", "chromium", "--no-shell"], {
    ...process.env, PLAYWRIGHT_SKIP_BROWSER_GC: "1",
  })) return 1;
  // The pinned tools come from this machine's mise installs unless --clean-mise asks for a
  // from-scratch install (what a new machine does). Only installed tool versions are shared: mise's
  // config, state and cache, the registry and the project stay in the run folder.
  if (values["clean-mise"]) {
    delete process.env.MISE_DATA_DIR;
    warnOldMise();
  } else {
    process.env.MISE_DATA_DIR ||= hostMiseData();
  }
  const port = await freePortBlock(start);
  const dir = await mkdtemp(join(tmpdir(), "fyso-workbench-"));
  const env: NodeJS.ProcessEnv = { ...process.env, FYSO_SMOKE_DIR: dir, FYSO_LIVE_PORT: String(port), FYSO_LIVE_APP: app };
  delete env.FYSO_WORKBENCH_BIZ_ROOT;
  if (bizRoot) env.FYSO_WORKBENCH_BIZ_ROOT = bizRoot;
  if (!app) {
    env.FYSO_SOURCE ||= repo;
    env.FYSO_REF ||= "HEAD";
  }
  console.log(`Fyso Workbench run: ${dir} (first candidate block: ${port}–${port + PORT_BLOCK_SIZE - 1})`);
  let code = 1;
  try {
    code = run(process.execPath, [
      cli, "test", "--config", "workbench/playwright.config.ts",
      ...(values.workbench ? ["--ui"] : []),
      ...(values.grep ? ["--grep", values.grep] : []),
    ], env);
    return code;
  } finally {
    if (!values.keep && code === 0) {
      for (const entry of await readdir(dir)) {
        if (entry.startsWith("case-") || entry.startsWith("port-") || entry === "test-results") await rm(join(dir, entry), { recursive: true, force: true });
      }
    }
    const report = join(dir, "report", "index.html");
    if (await exists(report)) console.log(`HTML report: ${report}`);
    if (values.keep || code !== 0) console.log(`Kept run folder: ${dir}`);
    else if ((await readdir(dir)).length === 0) await rm(dir, { recursive: true });
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
