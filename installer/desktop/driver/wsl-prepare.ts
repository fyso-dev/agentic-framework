// The Windows preparation (src/setup/setup.ts) against the real wsl.exe of a CI runner, headless:
// what the computer says first (raw, to see wsl.exe's own answers with no distribution), then
// the preparation from wherever that is, timed. Prints JSON and writes it to the evidence folder.
//   FYSO_SMOKE_DIR          an empty folder for this run's data, the distribution and evidence
//   FYSO_WSL_CHECK_SCRIPT   the staged windows.ps1, for the preflight inside the distribution
import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { missingPrerequisites, windowsHostFacts } from "../src/create/preflight.ts";
import { runWsl } from "../src/environments/wsl.ts";
import { bootTime } from "../src/setup/resume.ts";
import { WindowsSetup, type SetupView } from "../src/setup/setup.ts";
import { FYSO_DISTRIBUTION } from "../src/setup/windows.ts";

const dir = process.env.FYSO_SMOKE_DIR;
const script = process.env.FYSO_WSL_CHECK_SCRIPT;
if (!dir || !script) throw new Error("FYSO_SMOKE_DIR and FYSO_WSL_CHECK_SCRIPT are required");
const evidence = join(dir, "evidence");
await mkdir(evidence, { recursive: true });

async function raw(args: string[]) {
  const ran = await runWsl(args, { timeoutMs: 60_000 });
  return { args: args.join(" "), code: ran.code, stdoutHex: ran.stdout.subarray(0, 120).toString("hex"), stdout: ran.stdout.toString("utf8").slice(0, 400), stderr: ran.stderr.toString("utf8").slice(0, 400) };
}

const result: Record<string, unknown> = {};
result.before = await Promise.all([raw(["--version"]), raw(["--list", "--quiet"]), raw(["--list", "--verbose"]), raw(["--status"])]);
const views: { atS: number; view: SetupView }[] = [];
const t0 = performance.now();
const at = () => Math.round((performance.now() - t0) / 100) / 10;
const ready = async () => missingPrerequisites("win32", await windowsHostFacts(script, FYSO_DISTRIBUTION, "en")()).length === 0;
const setup = new WindowsSetup(
  {
    dataDir: join(dir, "setup-home"),
    localDir: join(dir, "setup-local"),
    fetch: (url, init) => fetch(url, init),
    ready,
    bootTime: () => bootTime(),
    selfExe: null,
    openUrl: async () => {},
  },
  (view) => {
    const last = views.at(-1)?.view;
    // One line per step, plus the end of the download.
    if (view.kind !== "working" || last?.kind !== "working" || last.step !== view.step || view.done === view.total) {
      views.push({ atS: at(), view });
      console.log(`${at()} s ${JSON.stringify(view)}`);
    }
  },
);
result.facts = await setup.facts();
result.checked = await setup.check();
if ((result.checked as SetupView).kind === "needed") await setup.prepare();
result.final = setup.view();
result.seconds = at();
result.views = views;
const log = (setup.view() as { log?: string | null }).log;
if (log) result.log = (await readFile(log, "utf8").catch(() => "")).split("\n").slice(-80);
const vhd = join(dir, "setup-local", "distributions", FYSO_DISTRIBUTION, "ext4.vhdx");
result.vhdxBytes = await stat(vhd).then((s) => s.size, () => null);
result.user = (await runWsl(["--distribution", FYSO_DISTRIBUTION, "--exec", "id", "-un"], { timeoutMs: 60_000 })).stdout.toString("utf8").trim();
result.after = await Promise.all([raw(["--list", "--verbose"])]);
result.again = await setup.check();
await writeFile(join(evidence, "wsl-prepare.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
assert.equal((result.final as SetupView).kind, "ready", "the preparation did not end ready");
assert.equal(result.user, "fyso", "the default user is not fyso");
assert.equal((result.again as SetupView).kind, "ready", "a second check is not ready");
