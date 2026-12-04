// A local environment created end to end from the packaged app on a machine with no coding
// engine signed in (a CI runner): the install workflow generates, starts and checks the
// project, and doctor's only failures must be the missing engine sign-in. The app then
// leaves a stopped partial install to resume after signing in. Then, as if the person had
// signed in and resumed, the project goes on the list, and the list's Start, the panel behind
// the gateway and Stop are checked. Used on macOS and native Windows by .github/workflows/desktop.yml; it runs
// on any system whose preflight passes.
//
//   FYSO_LIVE_APP      the packaged executable
//   FYSO_SMOKE_DIR     an empty folder for this run's app data and evidence
//   FYSO_LIVE_PORT     the port block to ask for (a multiple of 10)
//
// The project goes to the form's default folder (a native folder dialog
// is not driven), from FYSO_SOURCE/FYSO_REF when set. Evidence: <FYSO_SMOKE_DIR>/evidence/create.json and .png.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { checkLifecycle, createEnvironment, startWindowsWatch } from "./create-flow.ts";
import { required } from "./helpers.ts";

const header = "driver/live-create.ts";
const executablePath = required("FYSO_LIVE_APP", header);
const dir = required("FYSO_SMOKE_DIR", header);
const port = required("FYSO_LIVE_PORT", header);
const evidence = join(dir, "evidence");
const home = join(dir, "create-home");
await mkdir(evidence, { recursive: true });
const env: Record<string, string> = { ...(process.env as Record<string, string>), FYSO_HOME: home, FYSO_LANG: "en" };
delete env.ELECTRON_RUN_AS_NODE;
if (process.platform === "win32") {
  env.SOPS_AGE_KEY_FILE = join(home, "age.txt");
  env.MISE_SOPS_AGE_KEY_FILE = env.SOPS_AGE_KEY_FILE;
}

const result: Record<string, unknown> = { platform: process.platform, arch: process.arch };
const launch = () => electron.launch({ executablePath, args: [], env, chromiumSandbox: true, timeout: process.platform === "win32" ? 120_000 : 60_000 });

const watch = await startWindowsWatch();
try {
  const environment = await createEnvironment({ launch, home, evidence, port, watch, result });
  assert.ok(environment);
  await checkLifecycle({ launch, evidence, watch, environment, result });
  console.log(`create: ${String(result.final)} after ${String(result.seconds)} s, doctor checks ${JSON.stringify((result.pending as { checks?: unknown } | null)?.checks)}`);
  console.log(`list: ${JSON.stringify(result.list)}`);
} finally {
  await watch?.stop();
}
