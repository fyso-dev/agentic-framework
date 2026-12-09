import { appHome, exec, readTextFile, writeTextFile } from "herdr";
import { randomUUID } from "crypto";
import { json, parseRole, projectWorkflows, redactText, REMOTE_SHELL, remoteEnv, remoteScript, workflowCanRun } from "./lib.js";

const read = (folder, file, machine) => readTextFile(`${folder}/${file}`, machine ? { on: machine } : undefined).catch(() => null);

/**
 * Runs a program in the project's folder: here, or on its machine (D113) through that machine's own
 * interactive login shell, where mise is on the PATH. The folder and argv are quoted word by word.
 */
export function hostExec(project, command, argv, options = {}) {
  if (!project.machine) return exec(command, argv, options);
  const { cwd, ...rest } = options;
  return exec("sh", [...REMOTE_SHELL, remoteScript([command, ...argv], cwd)], { ...rest, on: project.machine });
}

export async function runtimeMetadata(folder, machine = null) {
  // Print only these four public values. Never return the full mise environment.
  const script = 'printf "%s\\n%s\\n%s\\n%s" "$FYSO_WEB_DOMAIN" "$FYSO_WEB_SCHEME" "$FYSO_FRAMEWORK_ENGINE" "$FYSO_HTTP_PORT"';
  const result = await hostExec({ machine }, "mise", ["exec", "--", "sh", "-c", script], { cwd: folder, timeout: machine ? 20000 : 5000 }).catch(() => null);
  if (result?.code !== 0) return {};
  // An interactive remote shell may print its own noise first: the four values are the last four lines.
  const [domain, scheme, engine, port] = result.stdout.split("\n").slice(-4);
  return { domain, scheme, engine, port };
}

/**
 * What the remote project declares, read on its machine with its own mise node: the project map and
 * each project workflow's spec (the same files `services.mjs inventory` reads for a local project).
 */
const REMOTE_INVENTORY = `
const fs = require("fs"), path = require("path"), cp = require("child_process");
const cli = cp.execFileSync("which", ["yaml"], { encoding: "utf8" }).trim();
const yaml = require("module").createRequire(fs.realpathSync(cli))("yaml");
const parse = (file) => yaml.parse(fs.readFileSync(file, "utf8").replaceAll("\${FYSO_ROOT}", process.cwd()));
const mapFile = path.resolve("framework/scripts/project-map.cjs");
const map = fs.existsSync(mapFile) ? require(mapFile).map(process.cwd()) : null;
const bots = map?.bots.declared ?? parse("project/bots/team.yaml").bots ?? [];
const entries = map?.workflows ?? fs.globSync("project/workflows/*.yaml").map((file) => ({
  name: path.basename(file, ".yaml"), owner: fs.lstatSync(file).isSymbolicLink() ? "framework" : "project" }));
const workflows = entries.map(({ name, owner }) => {
  let spec = null;
  try { if (owner === "project") spec = parse(path.join("project/workflows", name + ".yaml")); } catch {}
  return { name, owner, spec };
});
console.log(JSON.stringify({ bots: bots.map(({ name }) => ({ name })), workflows }));
`;

export async function inventory(project) {
  if (!project.machine) return service(project, "inventory");
  const result = await hostExec(project, "mise", ["exec", "--", "node", "-e", REMOTE_INVENTORY], { cwd: project.folder, timeout: 20000 }).catch(() => null);
  const data = result?.code === 0 ? json(result.stdout.split("\n").filter(Boolean).at(-1)) : null;
  if (!data) return undefined;
  const workflows = projectWorkflows(data.workflows).map(({ name, owner }) => ({
    name, owner, runnable: workflowCanRun(data.workflows.find((flow) => flow.name === name)?.spec) }));
  return { bots: data.bots, workflows };
}

export async function roles(folder, machine = null) {
  const script = 'for f in project/agents/*.md; do [ -f "$f" ] && basename "$f" .md; done; true';
  const result = await hostExec({ machine }, "sh", ["-c", script], { cwd: folder }).catch(() => null);
  const names = (result?.stdout ?? "").split("\n").filter((name) => name && name.toLowerCase() !== "readme");
  return (await Promise.all(names.map(async (name) =>
    parseRole(name, await read(folder, `project/agents/${name}.md`, machine))))).filter(Boolean);
}

/**
 * `node <script>` under the project's mise environment, told which environment and gateway it
 * serves (services.mjs, session.mjs read these). The session jar lives under the app home.
 */
function nodeArgs(project, script, args) {
  const env = ["NODE_NO_WARNINGS=1", `FYSO_HERDR_HOME=${appHome()}`, `FYSO_HERDR_ENV=${project.id}`, `FYSO_HERDR_PANEL=${project.panelUrl}`];
  // A remote environment's helper runs on this computer, outside any project: no mise, no folder.
  // The tunnel to its gateway and its sign-in are the helper's (tunnel.mjs, session.mjs).
  if (project.machine) {
    return ["env", ...env, `FYSO_HERDR_REMOTE=${remoteEnv(project)}`, `FYSO_HERDR_FOLDER=${project.folder}`,
      "node", `${appHome()}/mods/fyso/${script}`, ...args];
  }
  return ["mise", "exec", "--", "env", ...env, "node", `${appHome()}/mods/fyso/${script}`, ...args];
}

/** The helper's own exec: always on this computer; in the project folder only when the project is here. */
function helper(project, command, argv, options) {
  return exec(command, argv, project.machine ? options : { ...options, cwd: project.folder });
}

function serviceArgs(project, action, args) {
  return nodeArgs(project, "services.mjs", [action, ...args]);
}

export async function service(project, action, ...args) {
  const [command, ...argv] = serviceArgs(project, action, args);
  const result = await helper(project, command, argv, { timeout: 12000 }).catch(() => null);
  return result?.code === 0 ? json(result.stdout) : undefined;
}

/**
 * Starts a workflow run. A remote environment's workflow is checked against that machine's own
 * inventory here, since the helper runs on this computer, away from the project's files.
 */
export async function startWorkflow(project, name) {
  if (project.machine && !["fyso-setup-check", "fyso-snapshot"].includes(name)) {
    const data = await inventory(project);
    if (!data?.workflows.some((workflow) => workflow.name === name && workflow.runnable)) return undefined;
  }
  return service(project, "start", name);
}

/** The person's session with the environment (session.mjs): status, sign-in or sign-out. */
export async function session(project, command) {
  const [program, ...argv] = nodeArgs(project, "session.mjs", [command]);
  // A browser sign-in waits for the person (session.mjs gives up after five minutes).
  const timeout = command === "sign-in" ? 330000 : 30000;
  const result = await helper(project, program, argv, { timeout }).catch(() => null);
  const lines = String(result?.stdout ?? "").trim().split("\n");
  return json(lines[lines.length - 1]) ?? { state: "unreachable" };
}

/** The environment's cookie jar, for herdr-chat's `--cookie-jar` (never read by the mod itself). */
export function sessionJar(project) {
  return `${appHome()}/data/fyso/sessions/${project.id}.cookies`;
}

/**
 * The log and message tabs run the local helper, which talks to the gateway (through the SSH tunnel
 * for a remote environment). A remote environment's tab is therefore a LOCAL terminal: `openTab`
 * puts it in the environment's local companion space.
 */
export function logTab(project, name, id, unavailable, pause) {
  return ["sh", "-c", '"$@" 2>/dev/null; printf "\\n%s " "$0"; IFS= read -r _', pause,
    ...serviceArgs(project, "log", [name, id, unavailable])];
}

/**
 * A remote process log, redacted on that machine with its mise node before any line is shown or
 * leaves it: first the values of the project's secret-named environment variables (as services.mjs
 * `redact` does locally, plain, URL-encoded and base64), then the same rules as lib.js `redactText`
 * (kept as text: Herdr's QuickJS need not keep function source), so no secret reaches the terminal
 * (D113). With only a name (argv[1]) it streams `mise run logs -- <name>` (the log tab); with a
 * count and the process-compose socket too (argv[2], argv[3]) it prints `{"lines":[…]}` of that tail.
 */
export const REMOTE_PROCESS_LOG = String.raw`
const { spawn } = require("child_process"), { createInterface } = require("readline");
const known = Object.entries(process.env)
  .filter(([key, value]) => /auth|key|token|pass|secret|credential/i.test(key) && value)
  .flatMap(([, value]) => [value, encodeURIComponent(value), Buffer.from(value).toString("base64")])
  .sort((a, b) => b.length - a.length);
const redactText = (value) => known.reduce((text, secret) => text.replaceAll(secret, "[redacted]"),
  String(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""))
  .replace(/\b(Bearer|Basic) [A-Za-z0-9+/=_.-]+/gi, "$1 [redacted]")
  .replace(/(^|[^\w"'\\-])((?:set-)?cookie)\s*:\s*(?![\s"'\\])[^\r\n]*/gim, "$1$2: [redacted]")
  .replace(/\b([\w-]*(?:password|passwd|token|secret|api[_-]?key|cookie))(\\?["'])?(\s*[:=]\s*)(?!\[redacted\])(?:(?=(\\?["']))(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\"(?:\\\\(?:\\[\s\S]|[^\\])|\\(?!")[\s\S]|[^\\])*\\"|\\'(?:\\\\(?:\\[\s\S]|[^\\])|\\(?!')[\s\S]|[^\\])*\\')|\[[^\]]*\]|[^\s,;}]+)/gi,
    (_, key, quote, sep, open) => quote || open ? key + (quote ?? "") + sep + (open ?? "") + "[redacted]" + (open ?? "") : key + "=[redacted]");
const [, name, count, socket] = process.argv;
if (socket) {
  const curl = spawn("curl", ["-fsS", "--max-time", "5", "--unix-socket", socket,
    "http://localhost/process/logs/" + encodeURIComponent(name) + "/0/" + count], { stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  curl.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
  curl.on("error", () => process.exit(1));
  curl.on("close", (code) => {
    let data;
    try { data = JSON.parse(out); } catch { process.exit(1); }
    if (code !== 0 || !data) process.exit(1);
    console.log(JSON.stringify({ lines: (data.logs ?? []).map(redactText) }));
  });
} else {
  const child = spawn("mise", ["run", "logs", "--", name], { stdio: ["ignore", "pipe", "pipe"] });
  for (const input of [child.stdout, child.stderr]) createInterface({ input }).on("line", (line) => console.log(redactText(line)));
  const stop = () => child.kill();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  child.on("error", () => process.exit(1));
  child.on("close", (code) => process.exit(code ?? 1));
}
`;

export function processLogTab(project, name, unavailable) {
  // On a remote machine the tab is a terminal of that machine's space: the logs are read and redacted there.
  if (project.machine) return ["mise", "exec", "--", "node", "-e", REMOTE_PROCESS_LOG, name];
  return serviceArgs(project, "process-log", [name, "", unavailable]);
}

/**
 * The helper starts when the tab opens and reads the message itself (services.mjs `message`), so it
 * holds the environment's lifetime from then: a tab opened before a removal never sends with the
 * session of the same environment added again.
 */
export function messageTab(project, id, prompt, unavailable, pause) {
  return ["sh", "-c", 'printf "%s " "$0"; pause=$1; shift; "$@" 2>/dev/null; printf "\\n%s " "$pause"; IFS= read -r _',
    prompt, pause, ...serviceArgs(project, "message", [id, "", unavailable])];
}

export async function botChatConfig() {
  const config = json(await read(appHome(), "mods/chat/config.json"));
  return Boolean(config?.host && Array.isArray(config.providers) && config.providers.includes("omb"));
}

/** herdr-chat's OpenMausBot options: the gateway's OMB host with this environment's session. */
export function botChatArgs(project, botId) {
  const omb = project.panelUrl.replace(/^(https?:\/\/)panel\./, "$1omb.");
  return ["--bot", botId, "--url", omb, "--cookie-jar", sessionJar(project), "--mise"];
}

// ---- generic gateway access for the native screens ---------------------------------------

/** A private scratch file under the app home (folder 0700): bodies and clipboard text never travel in argv. */
async function scratch(text) {
  const dir = `${appHome()}/data/fyso/tmp`;
  await exec("mkdir", ["-p", "-m", "700", dir]).catch(() => null);
  const file = `${dir}/${randomUUID()}`;
  await writeTextFile(file, text, null);
  return file;
}

/**
 * A request to the project's gateway with this person's session (services.mjs `api`):
 * `{status, json, text}`; status 0 when nothing answered. `host` is "panel" (default) or "omb".
 * The body (an object or a string) goes through a private file, so credentials stay out of argv.
 */
export async function api(project, method, path, { body, host = "panel", timeout = 30000 } = {}) {
  const file = body === undefined ? null : await scratch(typeof body === "string" ? body : JSON.stringify(body));
  const [command, ...argv] = serviceArgs(project, "api", [method, path, host, ...(file ? [file] : [])]);
  const result = await helper(project, command, argv, { timeout }).catch(() => null);
  if (file) await exec("rm", ["-f", file]).catch(() => null);
  const answer = result?.code === 0 ? json(result.stdout) : undefined;
  return answer && typeof answer.status === "number" ? answer : { status: 0 };
}

/** The tail of a process's log from the project's process-compose socket, redacted (services.mjs). */
export async function processLogs(project, name, limit = 400) {
  if (project.machine) {
    // process-compose's socket is on the remote machine: read it there.
    if (!/^[\w.@-]+$/.test(name)) return undefined;
    const count = Math.max(1, Math.min(2000, Number(limit) || 200));
    // Read and redacted there (REMOTE_PROCESS_LOG): the project's secret values never leave the machine.
    const result = await hostExec(project, "mise", ["exec", "--", "node", "-e", REMOTE_PROCESS_LOG, name, String(count), project.socket],
      { cwd: project.folder, timeout: 20000 }).catch(() => null);
    const data = result?.code === 0 ? json(result.stdout.split("\n").filter(Boolean).at(-1)) : null;
    return data ? { lines: (data.lines ?? []).map((line) => redactText(line)) } : undefined;
  }
  return service(project, "proc-logs", name, String(limit), project.socket);
}

/** Puts text on the system clipboard through the platform's own tool; true when it worked. */
export async function copyText(text, platform) {
  const file = await scratch(text);
  const script = platform === "macos" || platform === "darwin" ? 'pbcopy < "$0"'
    : 'if command -v wl-copy >/dev/null; then wl-copy < "$0"; elif command -v xclip >/dev/null; then xclip -selection clipboard < "$0"; else exit 1; fi';
  const result = await exec("sh", ["-c", script, file]).catch(() => null);
  await exec("rm", ["-f", file]).catch(() => null);
  return result?.code === 0;
}

/**
 * The command prefix of an extension's Herdr view (slot C): it appends `<op> <args…>` and runs it
 * with `exec` in the project folder. Ends in the extension id, which narrows what the view may reach
 * (ext-host.mjs); the view never receives the session cookies.
 */
export function extensionHost(project, ext) {
  return nodeArgs(project, "ext-host.mjs", [ext]);
}

/** Copies the project's declared extension views into the app home (ext-views.mjs); `{views, removed}` or undefined. */
export async function syncExtensionViews(project) {
  const [command, ...argv] = nodeArgs(project, "ext-views.mjs", ["sync"]);
  const result = await helper(project, command, argv, { timeout: 20000 }).catch(() => null);
  return result?.code === 0 ? json(result.stdout) : undefined;
}
