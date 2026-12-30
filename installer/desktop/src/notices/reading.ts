// What a running Fyso Business environment says is waiting for its person: GET /colaboracion/avisos on
// the extension's private API, asked the same way as its access (../environments/access.ts). The
// strings come from other people through Fyso Business, so everything is checked, cut and cleaned
// here; past this file a notice is plain, short text.
import { askBiz } from "../environments/access.ts";

export type Notice = {
  /** What it is about: the same key again is the same matter. */
  readonly key: string;
  /** Changes only when there is something new under that key. */
  readonly mark: string;
  /** The kind the extension names; the texts know some, any other reads as a generic one (text.ts). */
  readonly type: string;
  /** The thread to open, or null for the collaboration page itself. */
  readonly thread: string | null;
  readonly title: string;
  readonly person: string | null;
  readonly count: number;
};

/** `person`: who the environment is connected as; null when it has no collaboration to tell about now. */
export type Reading = { readonly person: string | null; readonly pending: number; readonly notices: readonly Notice[] };

const MAX_NOTICES = 200;
const MAX_COUNT = 9999;
const MAX_ID = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Control characters, line breaks, and the marks that reorder text around them. */
const UNSAFE = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+/gu;

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const clean = [...value.slice(0, max * 4).toWellFormed().replace(UNSAFE, " ").replace(/\s+/g, " ").trim()];
  return clean.length > max ? `${clean.slice(0, max - 1).join("")}…` : clean.join("");
}

/** An identifier is compared, never cut: a longer one, or one with control characters, is not one. */
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID && !/\p{Cc}/u.test(value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function parseNotice(value: unknown): Notice | null {
  if (typeof value !== "object" || value === null) return null;
  const n = value as Record<string, unknown>;
  if (!identifier(n.clave) || !identifier(n.marca)) return null;
  return {
    key: n.clave,
    mark: n.marca,
    type: text(n.tipo, 40),
    thread: typeof n.hilo === "string" && UUID.test(n.hilo) ? n.hilo.toLowerCase() : null,
    title: text(n.titulo, 120),
    person: text(n.persona, 60) || null,
    count: count(n.cuantos) ? Math.min(Math.max(n.cuantos, 1), MAX_COUNT) : 1,
  };
}

/** The extension's reply, or null when it is not one the app understands (nothing is said then). */
export function parseReading(body: unknown): Reading | null {
  if (typeof body !== "object" || body === null) return null;
  const { disponible, yo, pendientes, avisos } = body as Record<string, unknown>;
  if (disponible === false) return { person: null, pending: 0, notices: [] };
  if (disponible !== true || !identifier(yo) || !count(pendientes) || !Array.isArray(avisos)) return null;
  const notices = avisos.slice(0, MAX_NOTICES).map(parseNotice).filter((n): n is Notice => n !== null);
  return { person: yo, pending: Math.min(pendientes, MAX_COUNT), notices };
}

// It answers from what the extension already read, without asking Fyso Business.
const TIMEOUT_MS = 10_000;

/** Null: no answer, no such route (an older extension), or a shape the app does not know. */
export async function readNotices(socket: string, distribution?: string, folder?: string): Promise<Reading | null> {
  const asked = await askBiz("/colaboracion/avisos", TIMEOUT_MS, socket, distribution, folder);
  return asked.kind === "json" ? parseReading(asked.body) : null;
}
