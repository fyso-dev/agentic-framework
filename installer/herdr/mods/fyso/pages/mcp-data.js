// Pure logic of "Conectar tu IA" (panel screens/Mcp.tsx, ManagedMcp.tsx, api/agentRemote.ts).
// No Herdr imports: tests/herdr-pages-connectors.test.cjs loads it with node.

/** The three clients of fyso-agent-connect; `open` = the workflow can open a conversation. */
export const AGENTS = [
  { id: "claude-desktop", tone: "warm", open: true },
  { id: "codex", tone: "ink", open: true },
  { id: "claude-code", tone: "warm", open: false },
];

/** The panel runs on the host of the stack only when it is reached through a loopback name. */
export function isLocalPanel(panelUrl) {
  const host = /^https?:\/\/([^/:?#]+|\[[^\]]+\])/i.exec(String(panelUrl ?? ""))?.[1]?.toLowerCase() ?? "";
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host) || host.endsWith(".localhost");
}

export const isHttps = (panelUrl) => /^https:\/\//i.test(String(panelUrl ?? ""));

/** The remote MCP address of a project: `<panel origin>/mcp`. */
export function mcpEndpoint(panelUrl) {
  const origin = /^(https?:\/\/[^/?#]+)/i.exec(String(panelUrl ?? ""))?.[1];
  return origin ? `${origin}/mcp` : null;
}

/** Card state of one client from the workflow's `status` output: loading | on | off | missing. */
export function clientState(status) {
  if (!status) return "loading";
  if (status.connected) return "on";
  return status.found ? "off" : "missing";
}

/** `status` output: { server, agents } with only the fields the screen reads. */
export function parseStatus(out) {
  if (!out || out.mode !== "status" || !Array.isArray(out.agents)) return null;
  return {
    server: typeof out.server === "string" && /^[\w.-]{1,80}$/.test(out.server) ? out.server : null,
    agents: out.agents.filter((a) => a && typeof a.id === "string").map((a) => ({ id: a.id, found: a.found === true, connected: a.connected === true })),
  };
}

/** The access report's personal-credential path, validated as the panel does (lib/access.ts). */
export function credentialPath(report) {
  const path = report?.remoteCredentialPath;
  return typeof path === "string" && /^\/api\/ext\/[a-z][a-z0-9-]{1,30}\/[a-z0-9/-]+$/.test(path) && !path.includes("//") ? path : null;
}

const NOTES = ["env", "json", "oauth", "oauthHub", "oauthCli"];
const REMOTE_ERRORS = ["httpsRequired", "noToken", "origin", "unauthorized"];

/** The commands the setup adapter returned, reduced to the shapes the screen draws. */
export function parseRemote(data) {
  if (!data || !Array.isArray(data.clients)) return null;
  const clients = data.clients.filter((c) => c && typeof c.id === "string" && Array.isArray(c.commands) && c.commands.every((x) => typeof x === "string"))
    .map((c) => ({ id: c.id, label: typeof c.label === "string" ? c.label : c.id, note: NOTES.includes(c.note) ? c.note : null, commands: c.commands }));
  return { server: typeof data.server === "string" ? data.server : null, clients };
}

/** The adapter's own error code, else the generic one: arbitrary bodies are never displayed. */
export function remoteErrorCode(json) {
  return typeof json?.error === "string" && REMOTE_ERRORS.includes(json.error) ? json.error : "failed";
}

/** A personal credential answer: { token, expiresAt } or null. */
export function parseCredential(data) {
  return typeof data?.token === "string" && data.token && typeof data?.expiresAt === "number" ? { token: data.token, expiresAt: data.expiresAt } : null;
}

/** How long a revealed command or token stays on screen before the screen drops it. */
export const REVEAL_MS = 120000;
