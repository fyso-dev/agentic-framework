// Pure logic of the Bots screen (no herdr imports, so node tests can load it): the roster over the
// live OpenMausBot bots, filters, the connector scope helpers (lib/connector-access.ts), the patch the
// editor sends to `fyso-bot-architect` (scripts/bot-architect.cjs) and its locks. No team.yaml is
// parsed or written in the shell: changes are plans and applies of that workflow.

export const ROOT_CWD = "${FYSO_ROOT}";
export const SOUL_MAX_BYTES = 24000;
export const SOUL_WARN_BYTES = 22000;
export const NAME_MAX = 80;

// ---- small helpers ---------------------------------------------------------------------------

const str = (v) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

export function byteLength(text) {
  let n = 0;
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; } else n += 3;
  }
  return n;
}

function utf8Bytes(text) {
  const out = [];
  const s = String(text);
  for (let i = 0; i < s.length; i += 1) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(i + 1) - 0xdc00);
      i += 1;
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard base64 of the UTF-8 text (BOT_B64 carries a base64 JSON entry). */
export function base64Utf8(text) {
  const bytes = utf8Bytes(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]
      + (b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]) + (c === undefined ? "=" : B64[c & 63]);
  }
  return out;
}

export function splitModel(model) {
  const i = String(model).indexOf("/");
  return i < 0 ? { engine: "", modelId: String(model) } : { engine: model.slice(0, i), modelId: model.slice(i + 1) };
}

export const soulFileLabel = (file) => String(file).replace(/^\$\{FYSO_ROOT\}\/?/, "");

// ---- the roster (live bots) ------------------------------------------------------------------

const key = (name) => String(name ?? "").trim().toLowerCase();

/** Names bot-architect.cjs protects: they cannot be deleted or renamed. */
export const PROTECTED_NAMES = ["mausbot", "workflow architect", "run operator", "builder", "bot architect"];

/** Rows of the list from the live roster (`/api/omb/bots`): the Chief of Staff first, then the roster order. */
export function botRoster(runtime) {
  const rows = (runtime ?? []).map((bot) => ({
    key: bot.id, id: bot.id, name: bot.name, title: str(bot.title) || str(bot.description), team: str(bot.section).trim(),
    model: [bot.modelSelection?.instanceId, bot.modelSelection?.model].filter(Boolean).join("/"), live: bot,
    chief: bot.chiefOfStaff === true, ambiguous: runtime.filter((other) => key(other.name) === key(bot.name)).length !== 1,
  }));
  return [...rows.filter((r) => r.chief), ...rows.filter((r) => !r.chief)];
}

export function groupByTeam(rows) {
  const order = [""];
  for (const row of rows) if (!order.some((t) => key(t) === key(row.team))) order.push(row.team);
  return order.map((team) => ({ team, rows: rows.filter((r) => key(r.team) === key(team)) })).filter((g) => g.rows.length);
}

/** Where a live bot's definition is versioned (bot-versioning.json): project, snapshot or only in OpenMausBot. */
export function versionStatus(row, inventory) {
  if (row.chief && !row.team) return "chief";
  if (!inventory?.commit || row.ambiguous) return "unknown";
  const recorded = (inventory.bots ?? []).find((bot) => bot.name === row.name && bot.team === (row.team || ""));
  return recorded?.project ? "project" : recorded?.snapshot ? "snapshot" : "native";
}

/** Why a bot cannot be changed, by the script's own rules (guardTarget). Managed bots are only known from a failed plan. */
export function lockOf(row, action = "update") {
  if (!row) return null;
  if (key(row.name) === "bot architect") return "architect";
  const protectedBot = row.chief || PROTECTED_NAMES.includes(key(row.name));
  if (action === "delete" && protectedBot) return "protected";
  const live = row.live ?? {};
  if (action === "delete" && (live.busy || live.waitingForTeammates || (live.activity && live.activity !== "idle"))) return "busy";
  if (row.ambiguous) return "ambiguous";
  return null;
}
export const isProtected = (row) => Boolean(row) && (row.chief === true || PROTECTED_NAMES.includes(key(row.name)));

/** Live activity of an OMB bot, in the shell's states. */
export function liveState(bot) {
  if (!bot) return "unavailable";
  if (bot.activity === "waiting-on-you") return "blocked";
  if (bot.busy) return "working";
  return bot.waitingForTeammates ? "waiting" : "idle";
}

// ---- list filters ----------------------------------------------------------------------------

export function filterRows(rows, { query = "", state = "all", team = "all", engine = "all" } = {}) {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (needle && !`${row.name} ${row.title}`.toLowerCase().includes(needle)) return false;
    if (state !== "all") {
      const current = liveState(row.live);
      if (state === "blocked" && current !== "blocked") return false;
      if (state === "working" && current !== "working") return false;
      if (state === "idle" && current !== "idle") return false;
    }
    if (team !== "all" && (row.team || "") !== team) return false;
    if (engine !== "all" && splitModel(row.model).engine !== engine) return false;
    return true;
  });
}

export function stateCounts(rows) {
  const count = { all: rows.length, blocked: 0, working: 0, idle: 0 };
  for (const row of rows) {
    const s = liveState(row.live);
    if (s in count) count[s] += 1;
  }
  return count;
}

// ---- connector scope (lib/connector-access.ts) -----------------------------------------------

export function accessFor(scope, name) {
  const p = `mcp:${name}:`;
  const wildcard = `${p}*`;
  if (scope?.deny?.includes(wildcard)) return "none";
  const selected = scope?.allow?.filter((s) => s.startsWith(p));
  if (selected && !selected.length) return "none";
  if (selected && !selected.includes(wildcard)) return selected.some((s) => !scope?.deny?.includes(s)) ? "some" : "none";
  return scope?.deny?.some((s) => s.startsWith(p)) ? "some" : "all";
}

export function selectServer(scope, name, enabled) {
  const p = `mcp:${name}:`;
  const next = { ...scope };
  if (next.allow) next.allow = next.allow.filter((s) => !s.startsWith(p));
  next.deny = (next.deny || []).filter((s) => !s.startsWith(p));
  if (enabled) { if (next.allow) next.allow.push(`${p}*`); } else next.deny.push(`${p}*`);
  if (!next.deny.length) delete next.deny;
  return next;
}

export function scopeServers(scope) {
  return [...new Set([...(scope?.allow ?? []), ...(scope?.deny ?? [])].flatMap((s) => { const m = /^mcp:([^:]+):/.exec(s); return m ? [m[1]] : []; }))];
}

// ---- the editor form -------------------------------------------------------------------------

/** Validation of the form, with the panel's rules and limits (BotForm.tsx). Returns an error key map. */

// ---- the editor and its patch ----------------------------------------------------------------

/** The native entry `OP=read` returns, reduced to what the form shows. */
export function nativeBot(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const model = str(e.model);
  const { engine, modelId } = splitModel(model);
  const soul = typeof e.soul === "string" ? { kind: "inline", text: e.soul } : e.soul && typeof e.soul.file === "string" ? { kind: "file", file: e.soul.file } : { kind: "none" };
  return { name: str(e.name), title: str(e.title), model, engine, modelId, approval: e.approval === "full" ? "full" : "ask", team: str(e.team).trim(), soul,
    usesWorkflows: str(e.cwd) === ROOT_CWD, tools: e.tools && typeof e.tools === "object" && !Array.isArray(e.tools) ? e.tools : undefined,
    skills: (Array.isArray(e.skills) ? e.skills : []).map((s) => (s && typeof s === "object" ? str(s.file ?? s.name) : str(s))).filter(Boolean) };
}

/**
 * The BOT_B64 entry for `OP=plan`: only fields the script accepts (name, title, description, model, soul,
 * approval, computer, cwd, tools, team). An update carries only what changed; a create carries the form.
 */
export function buildPatch(form, original) {
  const patch = {};
  const create = !original;
  const put = (field, value, was) => { if (create ? value !== undefined && value !== "" : value !== was) patch[field] = value; };
  put("name", form.name.trim(), original?.name);
  put("title", form.title.trim(), original?.title);
  put("model", form.model, original?.model);
  put("approval", form.approval, original?.approval);
  const soulChanged = create ? form.soul.trim() !== "" : original.soul.kind === "file" ? form.soul.trim() !== "" : form.soul !== (original.soul.text ?? "");
  if (soulChanged && form.soul.trim()) patch.soul = form.soul;
  if (form.team.trim() && form.team.trim() !== (original?.team ?? "")) patch.team = form.team.trim();
  if (form.uses && !(original?.usesWorkflows)) patch.cwd = ROOT_CWD;
  if (form.scopeChanged) patch.tools = form.scope ?? {};
  if (create && !patch.approval) patch.approval = "ask";
  return patch;
}

/** Validation of the form with the script's rules. Returns an error key map. */
export function validateForm(form, { roster, selfId, creating, original }) {
  const errors = {};
  const name = form.name.trim();
  if (!name) errors.name = "edit.errNameRequired";
  else if (name.length > NAME_MAX || !/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(name)) errors.name = "edit.errNameInvalid";
  else if (roster.some((r) => key(r.name) === key(name) && r.id !== selfId)) errors.name = "edit.errNameDup";
  else if (!creating && original && key(name) !== key(original.name) && isProtected({ name: original.name, chief: form.chief })) errors.name = "edit.errProtectedRename";
  if (!form.model || !/^[\w.-]+\/[\w./:_-]+$/.test(form.model)) errors.model = "edit.errModel";
  if (byteLength(form.soul) > SOUL_MAX_BYTES) errors.soul = "edit.errSoulLong";
  else if (creating && !form.soul.trim()) errors.soul = "edit.errSoulRequired";
  if (original?.team && !form.team.trim()) errors.team = "edit.teamLeave";
  return errors;
}


/** Parse a workflow output (a JSON string, or already a value). */
export function parseOutput(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** "+ / ~ / -" marker of a native plan line (Preview.tsx). */
export function planMarker(line) {
  if (/:\s*create\b/i.test(line)) return "+";
  if (/:\s*(delete|remove)\b/i.test(line)) return "-";
  if (/:\s*update\b/i.test(line)) return "~";
  return "·";
}

export function warningText(w) {
  return typeof w === "string" ? w : w && typeof w === "object" && "message" in w ? String(w.message) : JSON.stringify(w);
}


// ---- framework bots and activity -------------------------------------------------------------


/** Per-bot activity from the observability snapshot (lib/bot-activity.ts). */
export function botActivity(data, bot) {
  if (!data || !Array.isArray(data.traces) || !data.usage || !Array.isArray(data.usage.groups)) return null;
  const traces = data.traces.filter((trace) => (trace.bots ?? []).some((b) => (bot.id && b.id === bot.id) || b.name === bot.name));
  let usd = null;
  for (const group of data.usage.groups) {
    if (group.bot !== bot.name && group.bot !== bot.id) continue;
    const value = group.apiReportedUsd ?? group.estimatedApiUsd ?? group.subscriptionEquivalentUsd ?? null;
    if (value !== null && value !== undefined) usd = (usd ?? 0) + value;
  }
  return { conversations: traces.length, tools: traces.reduce((n, trace) => n + (trace.tools ?? 0), 0), failed: traces.filter((trace) => trace.errors > 0).length, usd };
}

