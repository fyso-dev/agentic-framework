import { appHome, exec, readTextFile, writeTextFile } from "herdr";
import { randomUUID } from "crypto";
import { json, parseRole } from "./lib.js";

const read = (folder, file) => readTextFile(`${folder}/${file}`).catch(() => null);

export async function runtimeMetadata(folder) {
  // Print only these three public values. Never return the full mise environment.
  const script = 'printf "%s\\n%s\\n%s" "$FYSO_WEB_DOMAIN" "$FYSO_WEB_SCHEME" "$FYSO_FRAMEWORK_ENGINE"';
  const result = await exec("mise", ["exec", "--", "sh", "-c", script], { cwd: folder, timeout: 5000 }).catch(() => null);
  if (result?.code !== 0) return {};
  const [domain, scheme, engine] = result.stdout.split("\n");
  return { domain, scheme, engine };
}

export function inventory(project) {
  return service(project, "inventory");
}

export async function roles(folder) {
  const script = 'for f in project/agents/*.md; do [ -f "$f" ] && basename "$f" .md; done; true';
  const result = await exec("sh", ["-c", script], { cwd: folder }).catch(() => null);
  const names = (result?.stdout ?? "").split("\n").filter((name) => name && name.toLowerCase() !== "readme");
  return (await Promise.all(names.map(async (name) =>
    parseRole(name, await read(folder, `project/agents/${name}.md`))))).filter(Boolean);
}

/**
 * `node <script>` under the project's mise environment, told which environment and gateway it
 * serves (services.mjs, session.mjs read these). The session jar lives under the app home.
 */
function nodeArgs(project, script, args) {
  return ["mise", "exec", "--", "env", "NODE_NO_WARNINGS=1", `FYSO_HERDR_HOME=${appHome()}`,
    `FYSO_HERDR_ENV=${project.id}`, `FYSO_HERDR_PANEL=${project.panelUrl}`,
    "node", `${appHome()}/mods/fyso/${script}`, ...args];
}

function serviceArgs(project, action, args) {
  return nodeArgs(project, "services.mjs", [action, ...args]);
}

export async function service(project, action, ...args) {
  const [command, ...argv] = serviceArgs(project, action, args);
  const result = await exec(command, argv, { cwd: project.folder, timeout: 12000 }).catch(() => null);
  return result?.code === 0 ? json(result.stdout) : undefined;
}

/** The person's session with the environment (session.mjs): status, sign-in or sign-out. */
export async function session(project, command) {
  const [program, ...argv] = nodeArgs(project, "session.mjs", [command]);
  // A browser sign-in waits for the person (session.mjs gives up after five minutes).
  const timeout = command === "sign-in" ? 330000 : 30000;
  const result = await exec(program, argv, { cwd: project.folder, timeout }).catch(() => null);
  const lines = String(result?.stdout ?? "").trim().split("\n");
  return json(lines[lines.length - 1]) ?? { state: "unreachable" };
}

/** The environment's cookie jar, for herdr-chat's `--cookie-jar` (never read by the mod itself). */
export function sessionJar(project) {
  return `${appHome()}/data/fyso/sessions/${project.id}.cookies`;
}

export function logTab(project, name, id, unavailable, pause) {
  return ["sh", "-c", '"$@" 2>/dev/null; printf "\\n%s " "$0"; IFS= read -r _', pause,
    ...serviceArgs(project, "log", [name, id, unavailable])];
}

export function processLogTab(project, name, unavailable) {
  return serviceArgs(project, "process-log", [name, "", unavailable]);
}

export function messageTab(project, id, prompt, unavailable, pause) {
  return ["sh", "-c", 'printf "%s " "$0"; if IFS= read -r message; then pause=$1; shift; printf "%s" "$message" | "$@" 2>/dev/null; printf "\\n%s " "$pause"; IFS= read -r _; fi',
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
  const result = await exec(command, argv, { cwd: project.folder, timeout }).catch(() => null);
  if (file) await exec("rm", ["-f", file]).catch(() => null);
  const answer = result?.code === 0 ? json(result.stdout) : undefined;
  return answer && typeof answer.status === "number" ? answer : { status: 0 };
}

/** The tail of a process's log from the project's process-compose socket, redacted (services.mjs). */
export async function processLogs(project, name, limit = 400) {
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
  const result = await exec(command, argv, { cwd: project.folder, timeout: 20000 }).catch(() => null);
  return result?.code === 0 ? json(result.stdout) : undefined;
}
