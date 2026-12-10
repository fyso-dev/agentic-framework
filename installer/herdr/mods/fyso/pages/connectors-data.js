// Pure logic for the Conectores, Conectar tu IA, Skills and Apps screens. No Herdr imports, so
// `node --test` can load it (tests/herdr-pages-connectors.test.cjs). It mirrors the panel's own
// helpers: api/connectors.ts, lib/connector-access.ts, lib/app-connection-state.ts,
// lib/recommended-connectors.ts and lib/useDaguAction.ts.
import { finished } from "../dag.js";

// Official hosted MCP entries shipped in OMB's plugins panel (the panel's `directMcp`).
export const DIRECT_MCP = [
  { id: "whop", label: "Whop", url: "https://mcp.whop.com/mcp" },
  { id: "agentcard", label: "Agentcard", url: "https://mcp.agentcard.sh/mcp" },
];

// Curated common work apps, not a usage ranking (panel lib/recommended-connectors.ts).
export const RECOMMENDED_APPS = ["gmail", "github", "slack", "googlecalendar", "googledrive", "googlesheets", "notion", "jira", "outlook", "microsoft_teams"];

export const isRecommendedApp = (slug) => RECOMMENDED_APPS.includes(slug);

/** A gateway answer is usable when it is 2xx. */
export const okStatus = (answer) => Number.isInteger(answer?.status) && answer.status >= 200 && answer.status < 300;

/** One notice key for a failed gateway answer: no provider body is ever shown. */
export function failureKey(answer) {
  const status = answer?.status ?? 0;
  if (status === 0) return "unreachable";
  if (status === 401) return "expired";
  if (status === 403) return "forbidden";
  return "requestFailed";
}

// ---- connection states (lib/app-connection-state.ts) ----------------------------------

export function accountConnectionState(status) {
  switch (String(status ?? "").toLowerCase()) {
    case "active": return "accountActive";
    case "initiated": case "initializing": case "pending": return "accountPending";
    case "expired": return "accountExpired";
    case "failed": case "error": case "rejected": return "accountFailed";
    case "inactive": case "disabled": case "revoked": return "accountInactive";
    default: return "accountUnknown";
  }
}

export function appConnectionState(catalog, accounts, slug) {
  if (catalog?.configured === false || accounts?.configured === false) return "needsSetup";
  if (!catalog || !accounts) return "unknownState";
  const state = accounts.services?.[slug];
  if (state?.connected) return "connected";
  if (state?.pending || state?.accounts?.some((a) => accountConnectionState(a.status) === "accountPending")) return "pending";
  if (state?.accounts?.length) {
    return state.accounts.some((a) => ["accountUnknown", "accountActive"].includes(accountConnectionState(a.status))) ? "unknownState" : "needsAttention";
  }
  if (accounts.inventoryComplete === false) return "unknownState";
  return "notConnected";
}

/** Badge tone of a connection state. */
export function stateTone(state) {
  if (state === "connected") return "success";
  if (state === "pending" || state === "needsAttention") return "warning";
  return "neutral";
}

// ---- the apps catalog ------------------------------------------------------------------

/** Catalog cards for the filters of the screen (recommended / all, search, only connected). */
export function filterApps({ catalog, accounts, query = "", connectedOnly = false, recommendedOnly = true }) {
  const needle = String(query).trim().toLowerCase();
  const rank = (slug) => { const i = RECOMMENDED_APPS.indexOf(slug); return i < 0 ? RECOMMENDED_APPS.length : i; };
  return (catalog?.cards ?? []).filter((card) => {
    const service = accounts?.services?.[card.slug];
    const held = service?.connected || (service?.accounts?.length ?? 0) > 0;
    if (recommendedOnly && !needle && !isRecommendedApp(card.slug) && !held) return false;
    if (connectedOnly && !service?.connected) return false;
    return `${card.label} ${card.slug}`.toLowerCase().includes(needle);
  }).sort((a, b) => rank(a.slug) - rank(b.slug));
}

// ---- safe values -----------------------------------------------------------------------

/** An http(s) URL without credentials; null otherwise. The mod runtime has no URL class. */
export function safeUrl(value) {
  const text = String(value ?? "").trim();
  const m = /^(https?):\/\/([^/?#\s]+)([^\s]*)$/i.exec(text);
  if (!m || m[2].includes("@")) return null;
  return text;
}

/** Query parameters that look like credentials are refused: secrets go in a header. */
export function hasCredentialQuery(url) {
  const query = /\?([^#]*)/.exec(String(url ?? ""))?.[1] ?? "";
  return query.split("&").some((pair) => /token|key|secret|password|authorization/i.test(pair.split("=")[0]));
}

/** An MCP server entry from the add form, or {error} with a locale key (connectors.<error>). */
export function serverEntry({ name, kind, url, command, args, header, credential }) {
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name ?? "")) return { error: "invalidName" };
  const entry = { name };
  if (kind === "command") {
    if (!String(command ?? "").trim()) return { error: "invalidCommand" };
    entry.command = command.trim();
    entry.args = String(args ?? "").split("\n").map((line) => line.replace(/\r$/, "")).filter(Boolean);
    return { entry };
  }
  if (!["http", "sse"].includes(kind) || !safeUrl(url) || hasCredentialQuery(url)) return { error: "invalidUrl" };
  entry.type = kind;
  entry.url = url.trim();
  if (credential) {
    if (!/^[A-Za-z0-9-]{1,128}$/.test(header ?? "") || /[\r\n]/.test(credential)) return { error: "invalidHeader" };
    entry.headers = { [header]: credential };
  }
  return { entry };
}

/** UTF-8 base64 (the panel's base64Utf8): the mod runtime may lack btoa and TextEncoder. */
export function base64Utf8(text) {
  const bytes = [];
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    out += table[a >> 2] + table[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : table[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : table[c & 63];
  }
  return out;
}

// ---- MCP servers -----------------------------------------------------------------------

/** "http" | "sse" | "stdio" for the card's transport label. */
export function transportOf(server) {
  return server?.type === "http" || server?.type === "sse" ? server.type : "stdio";
}

/** Where a declared server comes from, from the inventory's `sources`: project, extension id or null. */
export function sourceOf(declared) {
  const sources = Array.isArray(declared?.sources) ? declared.sources : [];
  if (sources.some((s) => /^project\//.test(s))) return { kind: "project" };
  const ext = sources.map((s) => /(?:^|\/)extensions?\/([a-z][\w-]*)/i.exec(s)?.[1]).find(Boolean);
  return ext ? { kind: "extension", id: ext } : null;
}

/** Declared project servers the native list does not hold (the panel's "projectServers" line). */
export function declaredOnly(declared, servers) {
  const native = new Set((servers ?? []).map((s) => s.name));
  return (declared ?? []).filter((s) => !native.has(s.name)).map((s) => s.name);
}

/** The probe line key for a card: tool count, sign-in required or failure. */
export function probeLine(probe) {
  if (!probe) return null;
  if (probe.ok) return { key: "toolCount", count: probe.tools?.length ?? 0 };
  return { key: probe.auth === "required" ? "signInRequired" : "testFailed" };
}

/** A phase of the OAuth hand-off for MCP: has it finished? Mirrors the panel's list. */
export const signInDone = (phase) => ["succeeded", "connected", "signed-in", "complete"].includes(phase);

/** The app flow is done when the account (by alias) is active, or the service connected. */
export function appAuthDone(accounts, slug, alias) {
  const state = accounts?.services?.[slug];
  if (alias) return !!state?.accounts?.some((a) => (a.alias ?? "").toLowerCase() === alias.toLowerCase() && /^active$/i.test(a.status));
  return !!state?.connected;
}

// ---- per-bot app grants (components/ConnectedApplications.tsx, fyso-app-access) --------

/** Level of one app for a bot profile: off | read | write. */
export function appLevel(profile, slug) {
  if (!profile || !profile.composio) return "off";
  if ((profile.connectorScopes && !Object.hasOwn(profile.connectorScopes.apps, slug)) ||
      (profile.connectorTools && !Object.hasOwn(profile.connectorTools, slug))) return "off";
  return profile.connectorScopes?.apps[slug] || "write";
}

/** Rows of the grants list: connected, pending or already granted apps, sorted by label. */
export function grantRows(profile, accounts, catalog) {
  const granted = [...Object.keys(profile?.connectorScopes?.apps ?? {}), ...Object.keys(profile?.connectorTools ?? {})];
  const services = { ...Object.fromEntries(granted.map((slug) => [slug, { connected: false }])), ...(accounts?.services ?? {}) };
  return Object.entries(services)
    .filter(([slug, s]) => s.connected || s.pending || s.accounts?.length || profile?.connectorScopes?.apps?.[slug] || profile?.connectorTools?.[slug])
    .map(([slug, s]) => ({
      slug, connected: !!s.connected,
      label: catalog?.cards?.find((c) => c.slug === slug)?.label || slug,
      state: appConnectionState(catalog, accounts, slug),
      limited: Array.isArray(profile?.connectorTools?.[slug]?.tools),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// ---- Dagu actions (lib/useDaguAction.ts) ------------------------------------------------

/** Outputs are JSON strings (contract §3); plain strings stay as they are. */
export function parseOutput(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

/**
 * One action = one Dagu workflow: start (or enqueue, D80), poll until it ends, read its output.
 * `dag` is the client of dag.js; `sleep(ms)` is cx.sleep. Rejects when the run did not succeed.
 */
export async function runAction(dag, name, params, key, sleep, { maxPolls = 240 } = {}) {
  const id = await dag.start(name, params);
  for (let poll = 0; poll < maxPolls; poll += 1) {
    const run = await dag.run(name, id);
    if (finished(run.status)) {
      if (String(run.status).toLowerCase() !== "succeeded") throw Object.assign(new Error("run"), { run });
      const outputs = await dag.outputs(name, id);
      return parseOutput(outputs[key] ?? outputs[key.toLowerCase()]);
    }
    await sleep(Math.min(1200, Math.round(200 * 1.5 ** poll)));
  }
  throw new Error("timeout");
}

/** Plain text of a long block as display lines: capped so a hostile file cannot flood the UI. */
export function textLines(text, { maxLines = 400, maxChars = 24000 } = {}) {
  const lines = String(text ?? "").slice(0, maxChars).split(/\r?\n/);
  const truncated = String(text ?? "").length > maxChars || lines.length > maxLines;
  return { lines: lines.slice(0, maxLines), truncated };
}
