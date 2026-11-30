// What the signed-in person may bring from Fyso Business, read over Biz's MCP (Streamable HTTP,
// one JSON or server-sent-event answer per request) with the sign-in's `mcp` grant.
//
// Access is by department (docs/biz-access-delivery.md), as the Swift app reads it
// (installer/macos/app/Fyso.swift, `bizDepartments`): `departamentos_framework` answers
// `{organizacion, departamentos:[{departamento_id, nombre, rol:{name}}]}` and the environment is
// bound to the organization alone. Only a Biz that does not offer that tool falls back to the
// legacy project binding (`proyectos_framework`).
//
// Unlike the Swift app, a refusal is never read as "the tool is missing": `tools/list` decides
// which path applies, and Biz's own refusal text reaches the window.
import type { Fetch } from "./oauth.ts";
import type { BizUrl } from "./origin.ts";

export type BizDepartment = {
  readonly id: string;
  readonly name: string;
  /** The person's role in the department, by name ("Líder", "Miembro", a custom one). */
  readonly role: string;
};

/** Legacy: a framework project the person was given a level in (Biz without departments). */
export type BizProject = {
  readonly id: string;
  readonly name: string;
  readonly level: string;
  readonly teams: readonly string[];
};

export type ReadingError = "unreachable" | "refused" | "tool_error" | "unexpected_response";

export type Reading =
  | {
      readonly kind: "organization";
      readonly organization: string;
      /** Biz's display name for the organization; null when Biz gives none. */
      readonly organizationName: string | null;
      /** The person administers the organization (every department, full access). */
      readonly admin: boolean;
      readonly departments: readonly BizDepartment[];
    }
  | { readonly kind: "projects"; readonly organization: string; readonly projects: readonly BizProject[] }
  /** Legacy: no projects assigned. */
  | { readonly kind: "empty"; readonly organization: string }
  /** No department and not an admin, or Biz refused the grant for that reason. */
  | { readonly kind: "no-access"; readonly organization: string | null; readonly message: string | null }
  /** `message`: Biz's own words, when it gave any. */
  | { readonly kind: "error"; readonly reason: ReadingError; readonly message: string | null };

const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Biz's refusal code for a grant with no current department. */
const NO_DEPARTMENTS = /^acceso_denegado\b/;
/**
 * The admin line the app shows: `contexto` without a department opens with
 * "Sos admin de la organización …" for an admin. Without it, departments still show.
 */
const ADMIN_INFO = /^Sos admin de la organizaci[oó]n\b/;

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\r\n\0]+/g, " ").trim() : "";
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Biz's words, one line, bounded: shown as text, never as markup. */
export function bizMessage(value: unknown): string | null {
  const line = text(value);
  return line ? (line.length > 300 ? `${line.slice(0, 299)}…` : line) : null;
}

/** A refusal Biz put in words: no departments is its own outcome, anything else an error. */
export function refusal(message: string | null): Reading {
  return message && NO_DEPARTMENTS.test(message)
    ? { kind: "no-access", organization: null, message }
    : { kind: "error", reason: "tool_error", message };
}

/** `departamentos_framework`'s answer. `about` is `contexto`'s answer, best effort. */
export function parseDepartments(value: unknown, about: unknown = null): Reading {
  const v = object(value);
  const organization = text(v.organizacion);
  if (!ORGANIZATION.test(organization) || !Array.isArray(v.departamentos)) return { kind: "error", reason: "unexpected_response", message: null };
  const departments: BizDepartment[] = [];
  for (const raw of v.departamentos as unknown[]) {
    const d = object(raw);
    const id = text(d.departamento_id);
    if (id) departments.push({ id, name: text(d.nombre) || id, role: text(object(d.rol).name) });
  }
  const context = object(about);
  const admin = ADMIN_INFO.test(text(context.info));
  // A member's grant always holds a department (Biz refuses it otherwise); an empty list means
  // they were all archived. Only an admin keeps access without one.
  if (!admin && departments.length === 0) return { kind: "no-access", organization, message: null };
  return { kind: "organization", organization, organizationName: text(context.organizacion) || null, admin, departments };
}

/** Legacy `proyectos_framework`: `{organizacion, proyectos:[{proyecto_id, nombre, nivel:{nombre}, equipos}]}`. */
export function parseProjects(value: unknown): Reading {
  const v = object(value);
  const organization = text(v.organizacion);
  if (!ORGANIZATION.test(organization) || !Array.isArray(v.proyectos)) return { kind: "error", reason: "unexpected_response", message: null };
  const projects: BizProject[] = [];
  for (const raw of v.proyectos as unknown[]) {
    const p = object(raw);
    const id = text(p.proyecto_id).toLowerCase();
    if (!PROJECT_ID.test(id)) continue;
    const teams = Array.isArray(p.equipos) ? (p.equipos as unknown[]).map((t) => text(object(t).nombre)).filter(Boolean) : [];
    projects.push({ id, name: text(p.nombre) || id, level: text(object(p.nivel).nombre), teams });
  }
  return projects.length ? { kind: "projects", organization, projects } : { kind: "empty", organization };
}

/** One Streamable HTTP answer: JSON, or the last `data:` line of an event stream. */
function decode(body: string): Record<string, unknown> | null {
  const line = body
    .split("\n")
    .reverse()
    .find((l) => l.startsWith("data:"));
  try {
    const value: unknown = JSON.parse(line ? line.slice(5) : body || "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Thrown inside `readAccess` to end it with this outcome. */
class Stop {
  readonly reading: Reading;
  constructor(reading: Reading) {
    this.reading = reading;
  }
}

export async function readAccess(origin: BizUrl, accessToken: string, transport: Fetch = fetch): Promise<Reading> {
  let session: string | null = null;
  let id = 0;
  const post = async (payload: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${accessToken}`,
    };
    if (session) headers["Mcp-Session-Id"] = session;
    const response = await transport(`${origin}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    session = response.headers.get("mcp-session-id") ?? session;
    const body = await response.text();
    if (response.status < 200 || response.status >= 300) throw new Stop({ kind: "error", reason: "refused", message: null });
    return decode(body);
  };
  /** A request's `result`; a JSON-RPC error (Biz refuses this way, inside a 200) ends the reading. */
  const request = async (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const answer = await post({ jsonrpc: "2.0", id: ++id, method, params });
    if (answer?.error) throw new Stop(refusal(bizMessage(object(answer.error).message)));
    if (!answer?.result) throw new Stop({ kind: "error", reason: "unexpected_response", message: null });
    return object(answer.result);
  };
  /** A tool's answer, decoded from its structured or text content. */
  const call = async (name: string): Promise<unknown> => {
    const result = await request("tools/call", { name, arguments: {} });
    const content = Array.isArray(result.content) ? (result.content as unknown[]).map(object) : [];
    const said = content.find((c) => c.type === "text")?.text;
    if (result.isError === true) throw new Stop(refusal(bizMessage(said)));
    if (result.structuredContent) return result.structuredContent;
    try {
      return JSON.parse(typeof said === "string" ? said : "");
    } catch {
      throw new Stop({ kind: "error", reason: "unexpected_response", message: null });
    }
  };
  try {
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fyso-desktop", version: "0" } });
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    const tools = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const listed = await request("tools/list", cursor ? { cursor } : {});
      for (const tool of Array.isArray(listed.tools) ? (listed.tools as unknown[]) : []) tools.add(text(object(tool).name));
      cursor = typeof listed.nextCursor === "string" && listed.nextCursor ? listed.nextCursor : undefined;
      if (!cursor) break;
    }
    if (tools.has("departamentos_framework")) {
      const departments = await call("departamentos_framework");
      const about = tools.has("contexto") ? await call("contexto").catch(() => null) : null;
      return parseDepartments(departments, about);
    }
    if (tools.has("proyectos_framework")) return parseProjects(await call("proyectos_framework"));
    return { kind: "error", reason: "unexpected_response", message: null };
  } catch (error) {
    return error instanceof Stop ? error.reading : { kind: "error", reason: "unreachable", message: null };
  }
}
