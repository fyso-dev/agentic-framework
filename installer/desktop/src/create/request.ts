// The create form and the one JSON line it becomes on install.py's stdin. The rules mirror
// install.py's own validation, so a refusal shows up on the form instead of after a spawn.
// Nobody types a panel password: the app generates one per environment, and the project keeps
// it encrypted (D64), from where "Copy password" reads it again. It exists here only in the
// returned line.
import { randomInt } from "node:crypto";

export const ENGINES = ["claude", "codex", "pi"] as const;
export type Engine = (typeof ENGINES)[number];

/** What the window sends. The folder is not here: the main process owns it (native dialog). */
export type CreateForm = {
  readonly name: string;
  readonly engine: Engine;
  /** Blank: install.py picks the first free block. */
  readonly port: string;
};

export type FormField = keyof CreateForm | "folder";

export type InstallSource = { readonly source: string; readonly ref: string; readonly dev: boolean };

/** The panel user of every environment the app creates (install.py's own default). */
export const PANEL_USER = "admin";

/**
 * A password nobody typed, in the shape `web-auth:password -- --new` gives (D64): four groups of
 * four from an alphabet without look-alikes, about 79 bits.
 */
export function generatePanelPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("")).join("-");
}

export const PUBLISHED_SOURCE = "gh:fyso-dev/agentic-framework";

/**
 * Where install.py takes the framework from. FYSO_SOURCE and FYSO_REF are the Qt wizard's own
 * overrides for isolated validation (installer/qt/README.md); without them, the published repo.
 */
export function installSource(env: NodeJS.ProcessEnv): InstallSource {
  const source = env.FYSO_SOURCE?.trim() || PUBLISHED_SOURCE;
  const ref = env.FYSO_REF?.trim() || "main";
  return { source, ref, dev: source !== PUBLISHED_SOURCE || ref !== "main" };
}

const LINE_BREAKS = /[\r\n\0]/;

function field(raw: Record<string, unknown>, key: string): string {
  return typeof raw[key] === "string" ? (raw[key] as string) : "";
}

/** Parse what the window sent. Returns the fields that are wrong, or the form. */
export function parseForm(raw: unknown, folder: string): { ok: true; form: CreateForm } | { ok: false; fields: FormField[] } {
  const r = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const form: CreateForm = {
    name: field(r, "name").trim(),
    engine: field(r, "engine") as Engine,
    port: field(r, "port").trim(),
  };
  const port = Number(form.port);
  const wrong: FormField[] = [];
  if (!form.name || LINE_BREAKS.test(form.name)) wrong.push("name");
  if (!folder || LINE_BREAKS.test(folder)) wrong.push("folder");
  if (!ENGINES.includes(form.engine)) wrong.push("engine");
  if (form.port && !(/^\d+$/.test(form.port) && port % 10 === 0 && port >= 1030 && port <= 65520)) wrong.push("port");
  return wrong.length ? { ok: false, fields: wrong } : { ok: true, form };
}

export type RequestContext = {
  readonly folder: string;
  /** The generated panel password (generatePanelPassword); 12 to 72 bytes, one line. */
  readonly password: string;
  readonly lang: "es" | "en";
  readonly source: InstallSource;
  /** Ports of the blocks the registry reserves (first and last of each), stopped ones included. */
  readonly excludedPorts: readonly number[];
  /** Windows: install.py runs in WSL, so it refuses a folder on a Windows drive (/mnt/c/...). */
  readonly wsl?: boolean;
};

/** The request line for `install.py --watch-stdin`: one JSON object and a newline. */
export function requestLine(form: CreateForm, context: RequestContext): string {
  const request = {
    name: form.name,
    folder: context.folder,
    engine: form.engine,
    admin: PANEL_USER,
    password: context.password,
    ...(form.port ? { port: Number(form.port) } : {}),
    lang: context.lang,
    source: context.source.source,
    ref: context.source.ref,
    excluded_ports: context.excludedPorts,
    events: true,
    ...(context.wsl ? { wsl: true } : {}),
  };
  return JSON.stringify(request) + "\n";
}
