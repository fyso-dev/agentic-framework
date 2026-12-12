// Live check of "Conectar Claude" (D100) on this machine, confinement on. A disposable FYSO_HOME,
// XDG_STATE_HOME and project folder; CLAUDE_CONFIG_DIR points at an empty folder, so the app and
// its environments see no Claude login, as on a Mac whose login is in the Keychain. A stub stands
// in for `claude setup-token` (FYSO_DESKTOP_CLAUDE, development only): through the app's real
// script(1) pseudo-terminal it prints a sign-in URL, reads a code and prints a DUMMY token. Every
// other `claude` call (doctor, the panel's engine check, the probe) is the real CLI.
//
//   1. Engine step with no environment: Claude "Sin conectar", "Conectar Claude", the code typed,
//      the token kept for the next create.
//   2. Create: the install's doctor passes on the token; it lands in secrets.enc.yaml.
//   3. Inside the sandbox: OpenMausBot's process has the variable; a confined Dagu step sees it
//      and `claude auth status` there says oauth_token; the panel's own engine check is ok.
//   4. The token removed by hand: the card says "Claude no está conectado"; its button connects
//      again, writes it and restarts the running environment, which has it again.
// The token's value is never printed: only "set"/"unset" and whether the values match.
//
//   FYSO_LIVE_WORKSPACE  disposable workspace (a run folder cc-<time> is made inside)
//   FYSO_LIVE_PORT       port block (default 8700)
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, type Page } from "playwright-core";
import { readRegistry } from "../src/registry/store.ts";
import { appLaunch, evidence, log, passEngineStep, repo, required, row, sandboxFlags, scrubber, waitState } from "./helpers.ts";

const exec = promisify(execFile);
const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/claude-connect.ts"));
const port = Number(process.env.FYSO_LIVE_PORT || 8700);
const runDir = join(workspace, `cc-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const home = join(runDir, "home");
const state = join(runDir, "state");
const projects = join(runDir, "projects");
const claudeDir = join(runDir, "claude-config-empty");
const stub = join(runDir, "stub-claude");
for (const dir of [home, state, projects, claudeDir]) await mkdir(dir, { recursive: true });
const ref = (await exec("git", ["-C", repo, "rev-parse", "HEAD"])).stdout.trim();
const dummy = (n: number) => `sk-ant-oat01-DUMMY${n}-${"x".repeat(80)}`;
let issued = 0;
// The stub prints a different dummy each time; the driver tells them apart without printing them.
await writeFile(
  stub,
  `#!/bin/sh
[ "$1" = setup-token ] || exec claude "$@"
[ -t 0 ] && [ -t 1 ] || { echo "setup-token needs a terminal"; exit 3; }
echo "Browser didn't open? Use the url below to sign in"
echo "https://claude.ai/oauth/authorize?code=true&state=live-check"
printf 'Paste code here if prompted > '
read code
[ "$code" = "live-code" ] || { echo "wrong code"; exit 4; }
n=$(cat "$0.n" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "$0.n"
printf '\\nYour OAuth token (valid for 1 year):\\n\\n\\033[33msk-ant-oat01-DUMMY%s-%s\\033[39m\\n' "$n" "$(printf 'x%.0s' $(seq 1 80))"
`,
);
await chmod(stub, 0o755);

const result: Record<string, unknown> = { startedAt: new Date().toISOString(), ref, port };
const scrub = scrubber({ [runDir]: "<run>", [repo]: "<repo>" });
const { flags } = await sandboxFlags();
const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  FYSO_HOME: home,
  XDG_STATE_HOME: state,
  FYSO_LANG: "es",
  FYSO_SOURCE: repo,
  FYSO_REF: ref,
  CLAUDE_CONFIG_DIR: claudeDir,
  FYSO_DESKTOP_CLAUDE: stub,
};
delete env.CLAUDE_CODE_OAUTH_TOKEN;
const app = await electron.launch({ ...appLaunch(flags), env, timeout: 30_000 });
const output: string[] = [];
app.process().stdout?.on("data", (c: Buffer) => output.push(c.toString()));
app.process().stderr?.on("data", (c: Buffer) => output.push(c.toString()));
const page: Page = await app.firstWindow();
await app.evaluate(({ dialog, shell }, folder) => {
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog;
  shell.openExternal = async () => {}; // the stub's URL is not opened
}, projects);
const shot = (name: string) => page.screenshot({ path: join(evidence, name), fullPage: true, mask: [page.locator("#create-folder"), page.locator("#create-tail"), page.locator(".hint")] });
await mkdir(evidence, { recursive: true });

/** In the project folder, through its own mise (its secrets and pinned tools). */
const inProject = (folder: string, args: string[], extra: Record<string, string> = {}) =>
  exec("mise", args, { cwd: folder, env: { ...env, ...extra }, timeout: 300_000, maxBuffer: 16 << 20 });
const secretToken = async (folder: string) =>
  (await inProject(folder, ["exec", "--", "sh", "-c", 'SOPS_AGE_KEY_FILE="${MISE_SOPS_AGE_KEY_FILE:-$HOME/.config/mise/age.txt}" sops decrypt --extract \'["CLAUDE_CODE_OAUTH_TOKEN"]\' secrets.enc.yaml']).catch(() => ({ stdout: "" }))).stdout.trim();

/** The confined OpenMausBot (`openmausbot serve` under bwrap): is the variable in its environment? */
async function ombHasToken(folder: string): Promise<{ pid: number; token: "set" | "unset"; matches: number | null } | null> {
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const cmd = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
    if (!cmd.includes("serve") || !cmd.includes(join(folder, ".data", "omb"))) continue;
    const environ = (await readFile(`/proc/${name}/environ`, "utf8").catch(() => "")).split("\0");
    const status = await readFile(`/proc/${name}/status`, "utf8").catch(() => "");
    if (!/NSpid:\s+\d+\s+\d+/.test(status)) continue; // the process inside the namespace, not the shell around it
    const value = environ.find((l) => l.startsWith("CLAUDE_CODE_OAUTH_TOKEN="))?.slice(24) ?? null;
    return { pid: Number(name), token: value ? "set" : "unset", matches: value ? [1, 2, 3].find((n) => value === dummy(n)) ?? 0 : null };
  }
  return null;
}

/** Run a workflow on the project's running (confined) Dagu and return one step output. */
async function runDag(folder: string, dag: string, key: string): Promise<{ start: number; output: string | null }> {
  const vars = (await inProject(folder, ["exec", "--", "sh", "-c", 'printf "%s\\n%s\\n%s" "$FYSO_DAGU_PORT" "$FYSO_ADMIN_USER" "$FYSO_ADMIN_PASSWORD"'])).stdout.split("\n");
  const [daguPort, user, password] = vars;
  const auth = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  const api = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`http://127.0.0.1:${daguPort}/api/v1${path}`, { ...init, headers: { authorization: auth, "content-type": "application/json" } });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };
  let started = { status: 0, body: {} as Record<string, unknown> };
  for (let i = 0; i < 20 && started.status !== 200; i++) {
    started = await api(`/dags/${dag}/start`, { method: "POST", body: "{}" });
    if (started.status !== 200) await new Promise((r) => setTimeout(r, 1500));
  }
  for (let i = 0; i < 120 && started.status === 200; i++) {
    const outputs = (await api(`/dag-runs/${dag}/${String(started.body.dagRunId)}/outputs`)).body.outputs as Record<string, string> | undefined;
    const value = outputs?.[key] ?? outputs?.[key.toLowerCase()];
    if (value) return { start: started.status, output: value };
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { start: started.status, output: null };
}

/** The panel's own engine check ("Motores autenticados"), confined in Dagu: Claude's entry. */
async function panelCheck(folder: string): Promise<unknown> {
  const run = await runDag(folder, "fyso-setup-check", "CHECK");
  try {
    return (JSON.parse(run.output ?? "{}").engines ?? []).filter((e: { id: string }) => e.id === "claude");
  } catch {
    return run;
  }
}

/** A confined Dagu step (the project's running Dagu): the variable, and `claude auth status` there. */
async function daguProbe(folder: string): Promise<Record<string, unknown>> {
  const workflow = join(folder, "project", "workflows", "zz-claude-probe.yaml");
  await writeFile(workflow, [
    "name: zz-claude-probe",
    "steps:",
    "  - id: probe",
    "    command: >-",
    '      sh -c \'echo "token=${CLAUDE_CODE_OAUTH_TOKEN:+set}"; echo "confined=${FYSO_CONFINED:-no}";',
    '      claude auth status | grep -E "loggedIn|authMethod"\'',
    "    output: PROBE",
    "",
  ].join("\n"));
  return runDag(folder, "zz-claude-probe", "PROBE");
}

try {
  // 1. The engine step, no environment yet.
  await page.waitForSelector("#new-view:not([hidden]) #engine-step:not([hidden])", { timeout: 30_000 });
  await page.waitForSelector('.engine-row[data-engine="claude"]:not([data-state="checking"])', { timeout: 60_000 });
  result.engineStep = {
    claude: await page.getAttribute('.engine-row[data-engine="claude"]', "data-state"),
    text: await page.locator('.engine-row[data-engine="claude"] small').innerText(),
    connectOffered: await page.locator("#claude-connect-start").isVisible(),
    continueEnabled: await page.locator("#engine-continue").isEnabled(),
  };
  await shot("d100-engines-signed-out.png");
  await page.click("#claude-connect-start");
  await page.waitForSelector('#claude-connect[data-claude="signing-in"] #claude-reopen:not([disabled])', { timeout: 30_000 });
  await shot("d100-signing-in.png");
  await page.fill('input[name="claude-code"]', "live-code");
  await page.click("#claude-code-send");
  await page.waitForSelector('#claude-connect[data-claude="saved"]', { timeout: 30_000 });
  issued = 1;
  result.connected = {
    saved: await page.locator("#claude-saved-text").innerText(),
    claude: await page.getAttribute('.engine-row[data-engine="claude"]', "data-state"),
    continueEnabled: await page.locator("#engine-continue").isEnabled(),
  };
  await shot("d100-saved-for-next.png");

  // 2. Create; the install's doctor runs with the token.
  await passEngineStep(page, "claude");
  await page.click("#choose-local");
  await page.waitForSelector("#create-form", { timeout: 5000 });
  await page.click("#create-choose");
  await page.fill('input[name="name"]', "Claude Connect");
  await page.fill('input[name="port"]', String(port));
  const t0 = performance.now();
  await page.click("#create-submit");
  const final = await page.waitForFunction(() => {
    const s = document.getElementById("create-local")?.getAttribute("data-create");
    return s === "done" || s === "partial" ? s : null;
  }, null, { timeout: 1_200_000, polling: 2000 });
  result.create = { final: await final.jsonValue(), seconds: Math.round((performance.now() - t0) / 1000) };
  assert.equal(result.create && (result.create as { final: string }).final, "done", await page.locator("#create-local").innerText());
  const environment = (await readRegistry(home)).environments[0]!;
  const folder = environment.folder;
  const createLog = (await readdir(join(home, "logs"))).map((f) => join(home, "logs", f));
  const logs = (await Promise.all(createLog.map((f) => readFile(f, "utf8")))).join("\n");
  result.secrets = {
    holds: /^CLAUDE_CODE_OAUTH_TOKEN:/m.test(await readFile(join(folder, "secrets.enc.yaml"), "utf8")),
    isTheDummy: (await secretToken(folder)) === dummy(1),
    committed: (await exec("git", ["-C", folder, "log", "--oneline", "-1", "--", "secrets.enc.yaml"])).stdout.includes("Claude Code token"),
    createLogSaysSaved: /claude: token saved in secrets.enc.yaml/.test(logs),
    doctorInCreateLog: (logs.match(/✓ claude signed in|claude signed in/g) ?? []).length,
  };
  await waitState(page, environment.id, "running", 300_000).catch(() => {});

  // 3. Inside the sandbox.
  result.inside = { omb: await ombHasToken(folder), dagu: await daguProbe(folder) };
  const doctor = await inProject(folder, ["run", "doctor"]).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "" }));
  result.doctor = doctor.stdout.split("\n").filter((l) => /claude|engine/i.test(l)).map((l) => l.trim());
  result.panelEngines = await panelCheck(folder);

  // 4. The token removed by hand: the card, its button, the restart.
  await inProject(folder, ["exec", "--", "sh", "-c", 'SOPS_AGE_KEY_FILE="${MISE_SOPS_AGE_KEY_FILE:-$HOME/.config/mise/age.txt}" sops unset secrets.enc.yaml \'["CLAUDE_CODE_OAUTH_TOKEN"]\'']);
  await page.click("#back").catch(() => {});
  await page.waitForSelector(`article[data-env-id="${environment.id}"] [data-claude="not-connected"]`, { timeout: 30_000 });
  result.card = { text: await row(page, environment.id).locator("[data-claude]").innerText() };
  await shot("d100-card-not-connected.png");
  await row(page, environment.id).locator('button[data-action="connect-claude"]').click();
  await page.waitForSelector('#claude-card-slot #claude-connect[data-claude="signing-in"]', { timeout: 30_000 });
  await page.fill('input[name="claude-code"]', "live-code");
  await page.click("#claude-code-send");
  await page.waitForSelector('#claude-card-slot #claude-connect[data-claude="saved"]', { timeout: 60_000 });
  issued = 2;
  const restart = await waitState(page, environment.id, "running", 300_000).catch((e: Error) => ({ error: e.message }));
  await shot("d100-card-saved.png");
  result.afterCard = {
    saved: await page.locator("#claude-saved-text").innerText(),
    restart,
    isTheSecondDummy: (await secretToken(folder)) === dummy(2),
    cardNoticeGone: (await row(page, environment.id).locator("[data-claude]").count()) === 0,
    omb: await ombHasToken(folder),
    dagu: await daguProbe(folder),
    panelEngines: await panelCheck(folder),
  };
  await inProject(folder, ["run", "down"]).catch(() => {});
} finally {
  const all = output.join("");
  result.tokenInAppOutput = [1, 2, 3].some((n) => all.includes(dummy(n)));
  result.issued = issued;
  result.finishedAt = new Date().toISOString();
  await writeFile(join(evidence, "d100-claude-connect.json"), JSON.stringify(scrub(result), null, 2) + "\n");
  console.log(JSON.stringify(scrub(result), null, 2));
  await app.close();
}
