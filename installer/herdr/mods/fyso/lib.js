import { conversationSummaries } from "./conversation-groups.js";
// Pure helpers of the Fyso mod: no Herdr imports, so `node --test` can load them
// (tests/herdr-mod.test.cjs). They mirror the desktop app's readers
// (installer/desktop/src/registry/store.ts, environments/project.ts, environments/state.ts).

/** The desktop app's data folder: same rule as store.ts appDataDir(). */
export function registryPath(platform, home, env = {}) {
  if (env.FYSO_HOME) return `${env.FYSO_HOME}/environments.json`;
  if (platform === "macos" || platform === "darwin") return `${home}/Library/Application Support/Fyso/environments.json`;
  if (platform === "linux") return `${env.XDG_CONFIG_HOME || `${home}/.config`}/Fyso/environments.json`;
  return null; // Windows: environments live in WSL2, not operable from the mod yet
}

/** Registered environments, or { error } when the file is not a registry this mod understands. */
export function parseRegistry(text) {
  if (text == null) return { environments: [] };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "corrupt" };
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.environments)) return { error: "corrupt" };
  if (typeof data.version === "number" && data.version > 2) return { error: "newer" };
  const environments = [];
  for (const e of data.environments) {
    if (!e || typeof e.id !== "string" || typeof e.name !== "string" || typeof e.folder !== "string" || !Number.isInteger(e.port)) continue;
    environments.push({
      id: e.id,
      name: e.name,
      folder: e.folder.replace(/\/+$/, ""),
      port: e.port,
      distribution: typeof e.distribution === "string" ? e.distribution : null,
      biz: e.origin?.kind === "biz",
    });
  }
  return { environments };
}

/** One key of .copier-answers.yml (flat `key: value` lines, as Copier writes them). */
export function answer(text, key) {
  for (const line of (text ?? "").split(/\r?\n/)) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!m || m[1] !== key) continue;
    let v = m[2].replace(/\s+#.*$/, "").trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    return v === "" || v === "null" || v === "~" ? null : v;
  }
  return null;
}

/** Runtime metadata wins. Older panel writers recorded only the other gateway origins. */
export function projectInfo(environment, answersText, panelProjectText, runtime = {}) {
  const slug = answer(answersText, "project_slug") || environment.folder.split("/").pop();
  const port = environment.port;
  const domain = runtime.domain || answer(answersText, "web_domain") || `${slug}-${port}.localhost`;
  const fallback = runtime.scheme === "https" ? `https://panel.${domain}` : `http://panel.${domain}:${port}`;
  const recorded = json(panelProjectText);
  const legacyPanel = recorded?.urls?.dagu?.replace?.(/^(https?:\/\/)dagu\./, "$1panel.");
  const panelUrl = [recorded?.urls?.panel, legacyPanel !== recorded?.urls?.dagu ? legacyPanel : null]
    .find(httpUrl) ?? fallback;
  const urls = { panel: panelUrl };
  for (const app of ["dagu", "omb"]) {
    const url = recorded?.urls?.[app];
    if (httpUrl(url)) urls[app] = url;
    else {
      const origin = panelUrl.replace(/^(https?:\/\/)panel\./, `$1${app}.`);
      if (origin !== panelUrl) urls[app] = origin;
    }
  }
  const engine = runtime.engine || recorded?.engine || answer(answersText, "engine");
  return { slug, panelUrl, urls, engine, socket: `/tmp/fyso-${slug}-${port}.sock` };
}

export function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function httpUrl(value) {
  return typeof value === "string" && /^https?:\/\/[^/\s]+/.test(value);
}

export function processes(code, body) {
  const data = code === 0 ? json(body)?.data : null;
  return Array.isArray(data) ? data.filter((p) => p && typeof p === "object") : [];
}

export function processState(p) {
  if (p.status === "Disabled") return "disabled";
  if (p.status === "Completed") return p.exit_code ? "failed" : "completed";
  if (p.status === "Error" || p.status === "Skipped") return "failed";
  if (p.status === "Running" && (p.is_ready === "Ready" || p.has_ready_probe === false)) return "running";
  return "starting";
}

export function stackState(code, body) {
  const states = processes(code, body).map(processState);
  if (!states.length) return "stopped";
  if (states.includes("failed")) return "failed";
  return states.includes("starting") ? "starting" : "running";
}

/** A herdr-core agent template (`---` header with `command`, `description`; body = role). */
export function parseRole(name, text) {
  const lines = (text ?? "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const fields = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([a-z_]+)\s*:\s*(.*)$/.exec(line.trim());
    if (m) fields[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  const argv = (fields.command ?? "").split(/\s+/).filter(Boolean);
  if (argv.length === 0) return null;
  return { name, description: fields.description ?? "", argv, instructions: lines.slice(end + 1).join("\n").trim() };
}

/** Run an agent with the project's mise environment (tools and variables of its mise.toml). */
export function withProjectEnv(argv) {
  return ["mise", "exec", "--", ...argv];
}

/** True when a Herdr space works inside the environment's folder. */
export function inFolder(spaceFolder, folder) {
  const f = (spaceFolder ?? "").replace(/\/+$/, "");
  return f === folder || f.startsWith(`${folder}/`);
}

/** Agent statuses of the environment's spaces, most urgent first. */
export function agentSummary(agents, spaceIds) {
  const counts = { blocked: 0, working: 0, done: 0, idle: 0 };
  for (const a of agents) if (spaceIds.has(a.space) && a.status in counts) counts[a.status] += 1;
  return counts;
}

/** `es` unless the locale names English. */
export function language(locale) {
  return /^en\b|^en[_-]/i.test(locale ?? "") ? "en" : "es";
}

/** `{name}` placeholders. */
export function format(text, values = {}) {
  return String(text).replace(/\{(\w+)\}/g, (_, k) => (k in values ? String(values[k]) : `{${k}}`));
}

export function workflowStatus(status) {
  if (["running", "queued", "waiting"].includes(status)) return "running";
  if (status === "succeeded") return "completed";
  if (status === "partially_succeeded") return "partial";
  if (["failed", "aborted", "rejected", "cancelled", "canceled"].includes(status)) return "failed";
  return status && status !== "not_started" ? "unknown" : "never";
}

export function projectWorkflows(workflows) {
  return (workflows ?? []).filter(({ name, owner }) =>
    typeof name === "string" && name && owner === "project" && !/^(fyso|ext)-/.test(name));
}

// Only offer a parameterless run for declarations with known defaults.
export function workflowCanRun(spec) {
  if (!spec || typeof spec !== "object" || spec.paramSchema) return false;
  const { params } = spec;
  const hasDefault = (value) => value != null &&
    (typeof value !== "object" || Object.hasOwn(value, "default"));
  const defaults = (entry) => entry && typeof entry === "object" &&
    !Array.isArray(entry) && Object.values(entry).every(hasDefault);
  if (params == null) return true;
  if (typeof params === "string") {
    return !params.trim() || /^[A-Za-z_][\w]*=\S*$/.test(params.trim());
  }
  if (Array.isArray(params)) {
    return params.every((entry) => typeof entry === "string"
      ? /^[A-Za-z_][\w]*=/.test(entry) : defaults(entry));
  }
  return !!defaults(params);
}

const text = (value) => typeof value === "string" && value.trim() ? value.trim() : null;

/** The bots OMB reports, with the identity facts the home draws. Missing facts stay null. */
export function botRoster(data) {
  if (!Array.isArray(data?.bots)) return null;
  return data.bots.filter((bot) => typeof bot?.id === "string" && bot.id &&
    !/^\-|[\x00-\x1f]/.test(bot.id) && typeof bot.name === "string" && bot.name)
    .map((bot) => ({
      id: bot.id, name: bot.name, ...(Array.isArray(bot.tasks) ? { tasks: conversationSummaries(bot.tasks) } : {}),
      ...(Number.isFinite(bot.lastActivityAt) ? { lastActivityAt: bot.lastActivityAt } : {}),
      state: bot.activity === "waiting-on-you" ? "blocked" :
        bot.busy ? "working" : bot.waitingForTeammates ? "waiting" : "idle",
      title: text(bot.title), description: text(bot.description),
      model: text(bot.modelSelection?.model),
      color: text(bot.color), mascotBody: text(bot.mascotBody), mascotFace: text(bot.mascotFaceColor),
      chief: bot.chiefOfStaff === true,
    }));
}

/** The line under a bot's name: its title, else its description, else nothing. */
export function botRole(bot) {
  return bot?.title ?? bot?.description ?? (bot?.chief ? "Chief of Staff" : null);
}

/** Turn a model id into a short label; the id itself when unknown. */
export function modelLabel(model) {
  return text(model);
}

export function monthlyUsage(summary, now = new Date()) {
  const totals = summary?.usage?.totals;
  if (summary?.from !== now.toISOString().slice(0, 7) + "-01" || !totals) return null;
  const number = (value) => Number.isFinite(value) && value >= 0 ? value : null;
  return {
    turns: number(totals.turns), input: number(totals.input), output: number(totals.output),
    api: number(totals.apiReportedUsd), equivalent: number(totals.subscriptionEquivalentUsd),
    estimated: number(totals.estimatedApiUsd), unclassified: number(totals.unclassifiedUsd),
    daily: Array.isArray(summary.daily) ? summary.daily.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d?.day ?? "") && number(d.turns) !== null) : [],
  };
}

export function setupStep(ok) {
  return ok === true ? "setup.ready" : "setup.pending";
}

/** Match the declared name to the live ID or name, retaining live-only bots. */
export function mergeBots(declared = [], roster = []) {
  const remaining = [...(roster ?? [])];
  const merged = declared.map(({ name }) => {
    const exactId = remaining.findIndex((bot) => bot.id === name);
    const index = exactId >= 0 ? exactId : remaining.findIndex((bot) => bot.name === name);
    return index < 0 ? { name, state: "unavailable" } : remaining.splice(index, 1)[0];
  });
  return [...merged, ...remaining];
}

export function metricSummary(state, counts, usage, snapshot, pending) {
  return {
    state,
    blocked: counts.blocked,
    working: counts.working,
    turns: usage?.turns ?? null,
    savedAt: /^\d{4}-\d{2}-\d{2}/.test(snapshot?.finishedAt ?? "") ? snapshot.finishedAt.slice(0, 10) : null,
    saveState: pending ? "running" : snapshot?.unavailable || snapshot === undefined
      ? "unknown" : workflowStatus(snapshot?.status),
  };
}

/** Follow a change of active space, retaining an explicit selection otherwise. */
export function switcherState(projects, selectedId, activeProjectId, spaceChanged) {
  const preferred = spaceChanged ? activeProjectId : selectedId;
  return [preferred, selectedId, activeProjectId].map((id) =>
    projects.find((project) => project.id === id)).find(Boolean) ?? projects[0];
}

/** Turns per day for the last `count` days ending at `now` (UTC); the bars of the usage card. */
export function recentDays(daily = [], now = new Date(), count = 7) {
  const turns = new Map(daily.map(({ day, turns }) => [day, turns]));
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (count - 1 - i)));
    const day = date.toISOString().slice(0, 10);
    return { day, label: String(date.getUTCDate()), turns: turns.get(day) ?? 0 };
  });
}

/** Minutes, hours or days since `iso`, as a key and a count for the locale files; null when unknown. */
export function elapsed(iso, now = Date.now()) {
  const then = Date.parse(iso ?? "");
  if (!Number.isFinite(then)) return null;
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return { key: "ago.now", count: 0 };
  if (seconds < 3600) return { key: "ago.minutes", count: Math.floor(seconds / 60) };
  if (seconds < 86400) return { key: "ago.hours", count: Math.floor(seconds / 3600) };
  return { key: "ago.days", count: Math.floor(seconds / 86400) };
}

/** "today" or "yesterday" key for a local date, else null, plus its HH:MM. */
export function clockLabel(iso, now = new Date()) {
  const date = new Date(iso ?? "");
  if (Number.isNaN(date.getTime())) return null;
  const day = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const when = day(date) === day(now) ? "today" : day(date) === day(yesterday) ? "yesterday" : null;
  return { when, time, date: date.toISOString().slice(0, 10) };
}

/** Run duration in whole seconds between two ISO stamps; null when either is missing. */
export function durationSeconds(startedAt, finishedAt) {
  const a = Date.parse(startedAt ?? ""), b = Date.parse(finishedAt ?? "");
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
}

/** Chip text of an agent entry: initials of its words (CamelCase counts), else its first two letters. */
export function initials(name) {
  const words = String(name ?? "").trim().replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s\-_.]+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length > 1) return words.slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join("");
  const [first, second = ""] = Array.from(words[0]);
  return first.toUpperCase() + second.toLowerCase();
}

/** Palette entries that match every word of `query` in their label or keywords. */
export function filterEntries(entries, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    const hay = `${entry.label} ${entry.words ?? ""}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

/** Names of the failed processes, which the home can restart. */
export function stoppedProcesses(list = []) {
  return list.filter((p) => typeof p?.name === "string" && /^[\w.@:-]+$/.test(p.name) && processState(p) === "failed").map((p) => p.name);
}

/** The Fyso key bindings the installer merges into the layout's own section of keys.json. */
export const LAYOUT_KEYS = {
  "cmd-shift-p": "fyso.palette",
  "cmd-k": "fyso.palette",
  "cmd-shift-c": "fyso.chat",
  "cmd-shift-r": "fyso.runflow",
  "cmd-n": "fyso.newAgent",
};

/** A keys.json binding such as "cmd-shift-p" as the glyphs a kbd chip shows. */
export function formatShortcut(binding, mac = true) {
  const glyph = mac
    ? { cmd: "⌘", super: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧", escape: "Esc", enter: "↵" }
    : { cmd: "Super", super: "Super", ctrl: "Ctrl", alt: "Alt", shift: "⇧", escape: "Esc", enter: "↵" };
  const parts = String(binding ?? "").trim().split("-").filter(Boolean);
  if (!parts.length) return "";
  const key = parts.pop();
  const order = ["ctrl", "alt", "cmd", "super", "shift"];
  const held = parts.map((p) => p.toLowerCase()).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const label = (glyph[key.toLowerCase()] ?? key.toUpperCase());
  return mac ? [...held.map((p) => glyph[p] ?? p), label].join("") : [...held.map((p) => glyph[p] ?? p), label].join("+");
}

/** The first binding of `action` in the layout's section, else the global one. */
export function bindingFor(keys, layoutName, action) {
  const pick = (section) => (keys ?? []).find((k) => k.section === section && k.action === action)?.keys;
  return pick(`layout:${layoutName}`) ?? pick("global") ?? null;
}

/** Group thousands as the UI language does (the mod runtime has no Intl). Spanish leaves four digits ungrouped. */
export function formatNumber(value, lang = "es") {
  if (!Number.isFinite(value)) return String(value);
  const [whole, fraction] = String(value).split(".");
  const sign = whole.startsWith("-") ? "-" : "";
  const digits = whole.replace("-", "");
  const grouped = lang === "en" || digits.length > 4 ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, lang === "en" ? "," : ".") : digits;
  return sign + grouped + (fraction ? (lang === "en" ? "." : ",") + fraction : "");
}

// ---- identity and access (docs/herdr-shell.md, "Identity and access") ------------------

/**
 * The person's state from what the gateway answered (session.mjs gathers it):
 * `access` = GET /api/panel-access {status, data}; `biz` = GET /api/ext/biz/profile/status
 * {connected} or null; `hadBizCookie` = the jar held a Biz panel session before; `previous` =
 * the last state written. Anything not understood is a denial: fail closed.
 */
export function accessState({ access, biz, hadBizCookie, previous, signedOut }) {
  const status = access?.status ?? 0;
  if (status === 204) return "unmanaged";
  if (status === 401 || (status >= 300 && status < 400)) return signedOut ? "signed-out" : "expired";
  if (status !== 200) return "unreachable";
  const data = access.data;
  const capabilities = Array.isArray(data?.capabilities) && data.capabilities.every((value) => typeof value === "string")
    ? data.capabilities : null;
  if (!capabilities) return "unreachable";
  if (capabilities.includes("app:panel")) return "signed-in";
  if (data.reauthorizeRequired === true) return "expired";
  if (biz?.connected === true) return previous === "signed-in" || previous === "revoked" ? "revoked" : "no-access";
  if (signedOut) return "signed-out";
  return hadBizCookie || previous === "signed-in" ? "expired" : "signed-out";
}

/** A grant check with the panel's rule: unmanaged allows all; otherwise the exact capability. */
export function allowed(access, capability) {
  if (!access) return false;
  if (access.state === "unmanaged") return true;
  if (access.state !== "signed-in") return false;
  return Array.isArray(access.capabilities) && access.capabilities.includes(capability);
}

/**
 * Host actions that never reach the gateway (start/stop, restart, logs, terminal agents) follow
 * the person's framework-freedom policy, as fyso-ext-biz names it: `framework:machine:read`,
 * `framework:machine:write`, `framework:shell`, each optionally `:ask` (the click is the ask).
 * A Biz that sends no policy gates nothing beyond the panel itself (project-policy.cjs does the same).
 */
export function hostAllowed(access, kind) {
  if (!access) return false;
  if (access.state === "unmanaged") return true;
  if (access.state !== "signed-in" || !Array.isArray(access.capabilities) || !access.capabilities.includes("app:panel")) return false;
  if (!access.policy) return true;
  const has = (name) => access.capabilities.includes(name) || access.capabilities.includes(`${name}:ask`);
  if (kind === "machine:read") return has("framework:machine:read") || has("framework:machine:write");
  if (kind === "machine:write") return has("framework:machine:write");
  if (kind === "shell") return has("framework:shell");
  return false;
}

/** What each Herdr nav entry and action needs (the panel's capability names). */
export const NAV_ACCESS = {
  home: { capability: "app:panel" },
  bots: { capability: "page:panel:bots" },
  flows: { capability: "action:workflows:list" },
  processes: { host: "machine:read" },
  logs: { host: "machine:read" },
  usage: { capability: "page:panel:observability" },
};

export function navAllowed(access, id) {
  const need = NAV_ACCESS[id];
  if (!need) return true;
  return need.host ? hostAllowed(access, need.host) : allowed(access, need.capability);
}

// ---- remote environments over SSH (D113, docs/adr/0008-herdr-remote-environments-ssh.md) ----------

/** One argument quoted for a POSIX shell. */
export function shQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

/** The script a remote non-terminal command runs: `cd <folder> && exec <argv…>`, quoted word by word. */
export function remoteScript(argv, cwd) {
  const command = `exec ${argv.map(shQuote).join(" ")}`;
  if (!cwd) return command;
  return `cd ${cwd.startsWith("~/") ? `"$HOME"${shQuote(cwd.slice(1))}` : shQuote(cwd)} && ${command}`;
}

/** `~/x` on a machine whose home is `home`. */
export function expandHome(folder, home) {
  return home && (folder === "~" || folder.startsWith("~/")) ? home.replace(/\/+$/, "") + folder.slice(1) : folder;
}

/**
 * The remote machine's own `$SHELL -ilc`: mise is on the PATH only in an interactive shell there
 * (.zshrc). `$1` is the script, so nothing the caller passes is parsed by the outer shell.
 */
export const REMOTE_SHELL = ["-c", 'exec "${SHELL:-/bin/sh}" -ilc "$1"', "sh"];

/**
 * The one secret filter of the Herdr mod (D113), kept as source text because it runs in three
 * places: on a remote machine inside REMOTE_PROCESS_LOG, in services.mjs (local logs, workflow logs,
 * bot replies) and through `redactText` (project.js). Herdr's QuickJS need not keep function source,
 * so the text is the single definition and the callers instantiate it (`loadRedactor`).
 *
 * `redactor(values)` masks:
 *  - each known secret value on the whole text, before any split into lines, in its plain,
 *    URL-encoded, base64 and JSON-escaped forms (once and twice escaped), and then each line of a
 *    multiline value on its own as a fallback (a PEM key re-indented or with other line endings);
 *  - Bearer/Basic credentials, Cookie and Set-Cookie headers, and secret-named keys: plain
 *    (`password=…`, `token: …`) or quoted JSON (`"password":"…"`, escaped `\"password\":\"…\"`).
 * `text(value)` filters a complete text; `stream()` returns `{ push(chunk), end() }` for a stream:
 * it emits each whole line as soon as it arrives and holds back only the lines where a multiline
 * value may have started, so a value split between chunks is still masked. `envSecrets(env)` are the values of secret-named variables.
 */
export const REDACTOR = String.raw`
function envSecrets(env) {
  return Object.entries(env || {})
    .filter(([key, value]) => /auth|key|token|pass|secret|credential/i.test(key) && typeof value === "string" && value)
    .map(([, value]) => value);
}
function redactor(values) {
  const base64 = (value) => typeof Buffer !== "undefined" ? Buffer.from(value).toString("base64") : null;
  const escaped = (value) => JSON.stringify(value).slice(1, -1);
  const known = [...new Set((values || []).filter((value) => typeof value === "string" && value).flatMap((value) => [
    value, encodeURIComponent(value), base64(value), escaped(value), escaped(escaped(value)),
    ...value.split(/\r?\n|\r/).map((line) => line.trim()).filter((line) => line.length >= 4),
  ]).filter(Boolean))].sort((a, b) => b.length - a.length);
  const mask = (text) => known.reduce((out, secret) => out.split(secret).join("[redacted]"), text);
  const text = (value) => mask(mask(String(value)).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""))
    .replace(/\b(Bearer|Basic) [A-Za-z0-9+/=_.-]+/gi, "$1 [redacted]")
    .replace(/(^|[^\w"'\\-])((?:set-)?cookie)\s*:\s*(?![\s"'\\])[^\r\n]*/gim, "$1$2: [redacted]")
    .replace(/\b([\w-]*(?:password|passwd|token|secret|api[_-]?key|cookie))(\\?["'])?(\s*[:=]\s*)(?!\[redacted\])(?:(?=(\\?["']))(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\\"(?:\\\\(?:\\[\s\S]|[^\\])|\\(?!")[\s\S]|[^\\])*\\"|\\'(?:\\\\(?:\\[\s\S]|[^\\])|\\(?!')[\s\S]|[^\\])*\\')|\[[^\]]*\]|[^\s,;}]+)/gi,
      (_, key, quote, sep, open) => quote || open ? key + (quote ?? "") + sep + (open ?? "") + "[redacted]" + (open ?? "") : key + "=[redacted]");
  // The end of the text that may be emitted now: after the last line break, but never inside a known
  // value or before text that may still grow into one. Only a value with a line break can cross a
  // line end, so the held back suffix starts at the line where such a (partial) multiline value starts.
  const multiline = known.filter((secret) => secret.includes("\n"));
  const cutAt = (buffer) => {
    let cut = buffer.lastIndexOf("\n") + 1;
    for (let moved = true; moved && cut > 0;) {
      moved = false;
      for (const secret of multiline) {
        for (let at = buffer.indexOf(secret[0], Math.max(0, cut - secret.length + 1)); at !== -1 && at < cut; at = buffer.indexOf(secret[0], at + 1)) {
          if (secret.startsWith(buffer.slice(at, at + secret.length))) { cut = at === 0 ? 0 : buffer.lastIndexOf("\n", at - 1) + 1; moved = true; break; }
        }
        if (moved) break;
      }
    }
    return cut;
  };
  const stream = () => {
    let buffer = "";
    return {
      push(chunk) {
        buffer += String(chunk);
        const cut = cutAt(buffer);
        const head = buffer.slice(0, cut);
        buffer = buffer.slice(cut);
        return head ? text(head) : "";
      },
      end() {
        const rest = buffer;
        buffer = "";
        return rest ? text(rest) : "";
      },
    };
  };
  return { text, stream };
}
`;

let compiled;
/** The REDACTOR functions, compiled once; `null` where the runtime cannot compile source text. */
export function loadRedactor() {
  if (compiled === undefined) {
    try {
      compiled = new Function(`${REDACTOR}\nreturn { envSecrets, redactor };`)();
    } catch {
      compiled = null;
    }
  }
  return compiled;
}

/**
 * A remote process log, redacted on that machine with its mise node (REDACTOR with the project's
 * secret-named environment variables) before any text is shown or leaves it, so no secret reaches
 * the terminal (D113). With only a name (argv[1]) it streams `mise run logs -- <name>` (the log
 * tab); with a count and the process-compose socket too (argv[2], argv[3]) it prints `{"lines":[…]}`
 * of that tail; with no argument it prints `{"lines":[…]}` of its stdin (a remote workflow log read
 * through the gateway, services.mjs `log`). Shared by project.js and services.mjs.
 */
export const REMOTE_PROCESS_LOG = REDACTOR + String.raw`
const { spawn } = require("child_process");
const filter = redactor(envSecrets(process.env));
const redactLines = (lines) => filter.text(lines.join("\n")).split("\n");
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
    console.log(JSON.stringify({ lines: redactLines((data.logs ?? []).map(String)) }));
  });
} else if (!name) {
  let input = "";
  process.stdin.setEncoding("utf8").on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => console.log(JSON.stringify({ lines: filter.text(input).split("\n") })));
} else {
  const child = spawn("mise", ["run", "logs", "--", name], { stdio: ["ignore", "pipe", "pipe"] });
  for (const input of [child.stdout, child.stderr]) {
    const lines = filter.stream();
    input.setEncoding("utf8").on("data", (chunk) => process.stdout.write(lines.push(chunk)));
    input.on("end", () => process.stdout.write(lines.end()));
  }
  const stop = () => child.kill();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // exitCode, not exit(): Node then drains what is still queued on stdout before it ends.
  child.on("error", () => { process.exitCode = 1; });
  child.on("close", (code) => { process.exitCode = code ?? 1; });
}
`;

/** A stable, filename-safe environment id for `{machine, folder}`: `r-<machine>-<hash>`. */
export function remoteId(machine, folder) {
  let hash = 0x811c9dc5;
  for (const char of `${machine}\n${folder}`) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const slug = String(machine).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "m";
  return `r-${slug}-${hash.toString(36)}`;
}

/** `hc machine ls --json`: the SSH machines (operable) and the ones added with --via (listed, not operable). */
export function parseMachines(text) {
  const data = json(text);
  if (!Array.isArray(data?.machines)) return [];
  return data.machines.filter((m) => typeof m?.name === "string" && m.name && !/^-/.test(m.name)).map((m) => ({
    name: m.name,
    target: typeof m.target === "string" && m.target && !/^-/.test(m.target) ? m.target : null,
    state: typeof m.state === "string" ? m.state : "unknown",
    via: m.via === true,
  })).map((m) => ({ ...m, operable: !m.via && m.target !== null }));
}

/** The person's list of remote environments (`data/fyso/remote-environments.json`). */
export function parseRemoteList(text) {
  const data = json(text);
  const list = Array.isArray(data?.environments) ? data.environments : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    if (typeof entry?.machine !== "string" || typeof entry?.folder !== "string") continue;
    const folder = entry.folder.replace(/\/+$/, "");
    if (!entry.machine || /^-/.test(entry.machine) || !folder.startsWith("/") && !folder.startsWith("~") || folder.includes("\0")) continue;
    const id = remoteId(entry.machine, folder);
    if (seen.has(id)) continue;
    seen.add(id);
    // `resolved`: the `~` folder as expanded the last time the machine's home was known.
    const resolved = typeof entry.resolved === "string" ? entry.resolved.replace(/\/+$/, "") : "";
    const keep = folder.startsWith("~") && resolved.startsWith("/") && !resolved.includes("\0");
    out.push(keep ? { machine: entry.machine, folder, resolved } : { machine: entry.machine, folder });
  }
  return out;
}

export function serializeRemoteList(list) {
  return JSON.stringify({ version: 1, environments: parseRemoteList(JSON.stringify({ environments: list })) }, null, 2) + "\n";
}

/**
 * An entry's absolute folder: `~` expanded with the machine's home when known, else the expansion
 * persisted earlier, so the environment keeps its id (and its grant, jar and state) when the
 * machine is gone from `hc`.
 */
export function remoteFolder({ machine, folder, resolved }, homes = {}) {
  return homes[machine] ? expandHome(folder, homes[machine]) : resolved ?? folder;
}

/** The list with each `~` entry's current expansion recorded; the same array when nothing changed. */
export function resolveRemoteList(list, homes = {}) {
  let changed = false;
  const next = list.map((entry) => {
    if (!entry.folder.startsWith("~") || !homes[entry.machine]) return entry;
    const resolved = expandHome(entry.folder, homes[entry.machine]);
    if (resolved === entry.resolved) return entry;
    changed = true;
    return { ...entry, resolved };
  });
  return changed ? next : list;
}

/** The list without the entry whose environment id is `id` (see `remoteFolder`). */
export function removeRemote(list, id, homes = {}) {
  return list.filter((entry) => remoteId(entry.machine, remoteFolder(entry, homes)) !== id);
}

export function addRemote(list, machine, folder) {
  return parseRemoteList(JSON.stringify({ environments: [...list, { machine, folder }] }));
}

/**
 * The environments to show for one machine: the desktop registry read there plus the person's
 * own `{machine, folder}` entries. Registry entries win by folder; a WSL entry is skipped.
 */
export function remoteEnvironments(list, registries, machines) {
  const byName = new Map((machines ?? []).map((m) => [m.name, m]));
  const out = [];
  const seen = new Set();
  const push = (machine, environment) => {
    const info = byName.get(machine);
    const id = remoteId(machine, environment.folder);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({
      ...environment, id, machine, remote: true,
      target: info?.target ?? null, machineState: info?.state ?? "unknown", operable: info?.operable === true,
    });
  };
  for (const [machine, text] of Object.entries(registries ?? {})) {
    for (const environment of parseRegistry(text).environments ?? []) {
      if (!environment.distribution) push(machine, environment);
    }
  }
  for (const { machine, folder } of list ?? []) {
    push(machine, { name: folder.split("/").filter(Boolean).pop() ?? folder, folder, port: null, distribution: null, biz: false });
  }
  return out;
}

/** The three values a helper needs to reach a remote environment, as the `FYSO_HERDR_REMOTE` JSON. */
export function remoteEnv(project) {
  return project.machine ? JSON.stringify({ machine: project.machine, target: project.target, port: project.port }) : null;
}

/** A cache key for an environment: its folder, qualified by the machine when it is not on this one. */
export function projectKey(project) {
  return project.machine ? `${project.machine}:${project.folder}` : project.folder;
}

/** Whether `url` is on the same site (the same `<app>.<domain>` family) as the panel address. */
export function sameSite(url, panelUrl) {
  try {
    const a = new URL(url);
    const b = new URL(panelUrl);
    const domain = (host) => host.replace(/^[^.]+\./, "");
    return a.port === b.port && domain(a.hostname) === domain(b.hostname);
  } catch {
    return false;
  }
}

/** A lock: each task passed to the returned function starts after the previous one settles. */
export function serialized() {
  let queue = Promise.resolve();
  return (task) => {
    const result = queue.then(task);
    queue = result.catch(() => null);
    return result;
  };
}

/**
 * Text through the REDACTOR rules (no known values: this process does not hold a project's
 * secrets). `null` where the runtime cannot compile REDACTOR: callers then show nothing.
 */
export function redactText(value) {
  const shared = loadRedactor();
  return shared ? shared.redactor([]).text(value) : null;
}

// ---- sub-agents of the focused agent (docs/herdr-shell.md#sub-agents-in-the-parents-layout) ----

/** The layout node that shows the focused agent's sub-agents. */
export const SUBAGENTS_NODE = "subagents";
/** Last screen lines shown per sub-agent. */
export const SUBAGENT_LINES = 8;

/** The terminal the person is looking at: a `terminal.show` replacement, else the focused terminal. */
export function subagentParent(focus) {
  return focus?.shown ?? focus?.terminal ?? null;
}

/** `vps/t7` -> "vps"; a terminal of this computer has a bare address and no machine. */
export function terminalMachine(address) {
  const at = String(address ?? "").lastIndexOf("/");
  return at > 0 ? String(address).slice(0, at) : null;
}

function childOf(t, state = t.state === "finished" ? "finished" : "live") {
  return {
    address: t.address,
    name: t.name || t.template || t.program?.name || t.address,
    machine: terminalMachine(t.address),
    state,
    status: state === "live" ? (t.status ?? null) : null,
    exitCode: Number.isInteger(t.exit_code) ? t.exit_code : null,
  };
}

/**
 * Direct children of `parent` as Herdr's `terminals()` reports them (`parent` field, machine-qualified
 * for other machines), in Herdr's order. `gone` holds children seen before and no longer listed, as
 * `hc get` answered for them: finished ones stay (with their exit code), removed ones do not show.
 */
export function subagentsOf(terminals, parent, gone = new Map()) {
  if (!parent) return [];
  const listed = (terminals ?? []).filter((t) => t && t.address && t.address !== parent && t.parent === parent);
  const out = listed.map((t) => childOf(t));
  const seen = new Set(out.map((c) => c.address));
  for (const [address, entry] of gone) {
    if (seen.has(address) || entry?.parent !== parent || entry.state !== "finished") continue;
    out.push({ ...entry.child, state: "finished", status: null, exitCode: entry.exitCode ?? entry.child.exitCode ?? null });
  }
  return out;
}

/** What `hc get <t> --json` says about a child that left `terminals()`: finished, removed or unknown. */
export function goneState(result) {
  if (!result) return { state: "unknown" };
  const data = json(result.stdout);
  if (result.code === 0 && data?.state) {
    return { state: data.state === "finished" ? "finished" : "live", exitCode: Number.isInteger(data.exit_code) ? data.exit_code : null };
  }
  const error = json(result.stderr)?.error ?? json(result.stdout)?.error;
  return result.code === 3 || error?.kind === "not_found" ? { state: "removed" } : { state: "unknown" };
}

/** The state word a sub-agent shows (each has a `subagents.state.<word>` string). */
export function subagentState(child) {
  if (child.state === "removed") return "removed";
  if (child.state === "finished") return child.exitCode && child.exitCode !== 0 ? "failed" : "finished";
  return ["working", "blocked", "done", "idle", "error"].includes(child.status) ? child.status : "running";
}

/**
 * The last screen lines of `hc read <t> --json` (`{text, complete, how}`; plain text from older cores),
 * redacted like logs. `removed` when the core no longer knows the terminal.
 */
export function readLines(result, count = SUBAGENT_LINES) {
  if (!result) return { error: "unreadable" };
  if (result.code !== 0) return goneState(result).state === "removed" ? { error: "removed" } : { error: "unreadable" };
  const data = json(result.stdout);
  const text = typeof data?.text === "string" ? data.text : String(result.stdout ?? "");
  const redacted = redactText(text);
  if (redacted === null) return { error: "unreadable" };
  const lines = redacted.split("\n").map((line) => line.replace(/\s+$/, ""));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return { lines: lines.slice(-count) };
}

/** A read's cache key: the parent is part of it, so one parent's reads never show under another. */
export function readKey(parent, address) {
  return `${parent}\n${address}`;
}

/** The layout node with this id, or null (an older installed layout has no sub-agents block). */
export function layoutNode(tree, id) {
  if (!tree || typeof tree !== "object") return null;
  if (tree.id === id) return tree;
  for (const child of tree.children ?? []) {
    const found = layoutNode(child, id);
    if (found) return found;
  }
  return null;
}

/**
 * The layout command that makes the sub-agents block match `want` (shown when the focused agent
 * has children), or null. A request is not repeated for `retryMs` while Herdr applies it.
 */
export function visibilityCommand(node, want, last, now, retryMs = 3000) {
  if (!node) return null;
  const shown = !node.hidden;
  if (shown === want) return null;
  if (last && last.want === want && now - last.at < retryMs) return null;
  return want ? "layout.show" : "layout.hide";
}

/** A fresh record of the shown sub-agents: the parent they belong to and what was read for it. */
export function subagentRecord() {
  return { parent: null, generation: 0, round: 0, seen: new Map(), gone: new Map(), reads: new Map(), served: new Map() };
}

/** Follows the focused parent. A new parent starts from nothing (true), so nothing of another one shows. */
export function followParent(record, parent) {
  if (parent === record.parent) return false;
  Object.assign(record, { parent, generation: record.generation + 1, round: 0, seen: new Map(), gone: new Map(), reads: new Map(), served: new Map() });
  return true;
}

/**
 * The children the view shows now for `parent` (removed ones drop out; another parent's memory is ignored).
 * Each child shown for the record's own parent is registered as seen, so a child that finishes and leaves
 * `terminals()` before the next read round is still asked about (`hc get`) and keeps its final card.
 */
export function shownSubagents(record, terminals, parent) {
  const own = record.parent === parent;
  const shown = subagentsOf(terminals, parent, own ? record.gone : new Map())
    .filter((c) => !(own && record.gone.get(c.address)?.state === "removed"));
  if (own) for (const child of shown) if (!record.seen.has(child.address)) record.seen.set(child.address, child);
  return shown;
}

/** Up to `max` of `items`, least recently served first (never served before all), Herdr's order on ties; marks them served. */
function leastServed(record, items, max, key = (x) => x) {
  const last = (x) => record.served.get(key(x)) ?? -1;
  const picked = items.map((x, i) => [x, i]).sort((a, b) => last(a[0]) - last(b[0]) || a[1] - b[1]).slice(0, max).map(([x]) => x);
  for (const x of picked) record.served.set(key(x), record.round);
  return picked;
}

/**
 * One read round for `parent` with Herdr's `hc(args)` (main.js gives each call a short timeout, so a stalled
 * machine answers "unreadable" instead of holding the round or a parent switch): children that left
 * `terminals()` are asked about (`hc get`: finished stays, removed goes; a finished card keeps being asked
 * about, within the same bound, so an `hc rm` after its last read removes it), live ones are read
 * (`hc read --json`, the screen only, which sends no input), a finished one once more for its last screen.
 * Calls use the machine-qualified address, run in parallel and are bounded to `max` per kind, least recently
 * served first, so every child gets its turn. A failed read keeps the last good screen; a finished child is
 * then read again later. Answers that arrive after the focus moved to another parent (or a newer round
 * started) are dropped and false is returned.
 */
export async function readRound(record, parent, generation, listed, hcCall, max = 8) {
  const stale = () => record.generation !== generation || record.parent !== parent;
  record.round += 1;
  const current = new Set((listed ?? []).filter((t) => t?.parent === parent).map((t) => t.address));
  const missing = leastServed(record, [...record.seen].filter(([address]) => !current.has(address) && record.gone.get(address)?.state !== "removed"),
    max, ([address]) => `get\n${address}`);
  const answers = await Promise.all(missing.map(([address, child]) =>
    hcCall(["get", address, "--json"]).then((result) => [address, child, goneState(result)], () => [address, child, goneState(null)])));
  if (stale()) return false;
  for (const [address, child, answer] of answers) {
    // Unknown (an unreachable machine): asked again in a later round.
    if (answer.state === "finished" || answer.state === "removed") record.gone.set(address, { parent, child, ...answer });
  }
  const children = subagentsOf(listed, parent, record.gone);
  for (const child of children) record.seen.set(child.address, child);
  const due = leastServed(record, children.filter((c) => c.state === "live" || !record.reads.get(readKey(parent, c.address))?.final),
    max, (c) => c.address);
  const results = await Promise.all(due.map((c) =>
    hcCall(["read", c.address, "--json"]).then((result) => [c, result], () => [c, null])));
  if (stale()) return false;
  for (const [child, result] of results) {
    const read = readLines(result);
    const key = readKey(parent, child.address);
    if (read.error === "removed") record.gone.set(child.address, { parent, child, state: "removed" });
    const previous = record.reads.get(key)?.lines;
    const kept = read.error === "unreadable" && previous ? { lines: previous } : read;
    record.reads.set(key, { ...kept, final: child.state !== "live" && !read.error });
  }
  return true;
}

/** Original OMB client inside a real native web pane. Only public identity is persisted. */
export function botWebPane(project, botId, threadId = null) {
  if (typeof botId !== "string" || !botId || /[\/\x00-\x1f\x7f]/.test(botId)) return null;
  const panel = project?.panelUrl;
  if (typeof panel !== "string" || !/^https?:\/\/panel\./.test(panel)) return null;
  if (threadId !== null && (typeof threadId !== "string" || !threadId || /[\/\x00-\x1f\x7f]/.test(threadId))) return null;
  const link = threadId === null ? `openmausbot://bot/${encodeURIComponent(botId)}`
    : `openmausbot://thread/${encodeURIComponent(threadId)}?bot=${encodeURIComponent(botId)}`;
  return {
    url: panel.replace(/^(https?:\/\/)panel\./, "$1omb."),
    key: JSON.stringify(threadId === null ? [project.id, botId] : [project.id, botId, threadId]),
    script: `(() => { const mount = () => { const style = document.createElement("style"); style.id = "herdr-conversation-layout"; style.textContent = "aside[data-sidebar] { display: none !important; }"; document.documentElement.appendChild(style); }; if (document.documentElement) mount(); else document.addEventListener("DOMContentLoaded", mount, { once: true }); })(); Object.defineProperty(window, "ogb", { value: Object.freeze({ onChatLink(callback) { callback(${JSON.stringify(link)}); return () => {}; } }) });`,
  };
}

/** Herdr's live agent states, ordered by attention; retain agents from every space. */
export function spaceAgentGroups(live) {
  return ["blocked", "done", "working", "idle", "unknown"].map((status) => ({
    status,
    members: live.filter((agent) => (["blocked", "done", "working", "idle"].includes(agent.status) ? agent.status : "unknown") === status)
      .sort((a, b) => Math.max(b.lastUsedAt ?? 0, b.lastActivityAt ?? 0, b.since ?? 0) - Math.max(a.lastUsedAt ?? 0, a.lastActivityAt ?? 0, a.since ?? 0)),
  })).filter((group) => group.members.length);
}

/** Bot identity and activity outlive any chat pane; opening a chat is a row action. */
export function persistentBotAgents(project, bots) {
  return [...new Map(bots.filter((bot) => bot.id).map((bot) => [bot.id, bot])).values()].map((bot) => ({
    address: `fyso-${project.id}-${bot.id}`, space_name: project.name,
    pane_name: bot.name, fysoBot: true, botName: bot.name, bot, lastActivityAt: bot.lastActivityAt,
    status: bot.state === "waiting" ? "blocked" : bot.state === "unavailable" ? "unknown" : bot.state,
  }));
}
