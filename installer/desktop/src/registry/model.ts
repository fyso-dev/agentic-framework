// The environment registry (docs/desktop-app-plan.md, "Data shape"): its types, the parser
// that turns the file's JSON into them, and the pure operations on a parsed registry.
import { isAbsolute } from "node:path";

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type EnvironmentId = Brand<string, "EnvironmentId">;
/** An absolute folder with symlinks resolved, so one project has one spelling. */
export type CanonicalFolder = Brand<string, "CanonicalFolder">;
/** First port of the environment's 20-port block (D30); same rule as install.py's free_block. */
export type PortBase = Brand<number, "PortBase">;

export const PORT_BLOCK_SIZE = 20;

export type LocalOrigin = { readonly kind: "local" };
export type BizOrigin = {
  readonly kind: "biz";
  readonly bizUrl: string;
  /** The organization slug the extension is bound to (`biz_access_organization`). */
  readonly organization: string;
  /** Biz's display name for it; null when unknown (Biz gave none, or registry version 1). */
  readonly organizationName: string | null;
  /** null: unknown. The app's grant does not tell it the signed-in account. */
  readonly account: string | null;
  /** Legacy project binding (`biz_access_project`); null for access by department. */
  readonly projectId: string | null;
  /** null: unknown, or no project. A project brought before F4 stores only the project id. */
  readonly projectName: string | null;
};
export type Origin = LocalOrigin | BizOrigin;

export type Environment = {
  readonly id: EnvironmentId;
  readonly name: string;
  readonly folder: CanonicalFolder;
  /** Windows only: the WSL2 distribution that holds the folder. */
  readonly distribution?: string;
  readonly port: PortBase;
  readonly origin: Origin;
};

/**
 * 2 since access by department: a Fyso Business environment may have no project. Version 1
 * files still read (their project is always set); an app that knows only 1 refuses a version
 * 2 file as newer ("update the app") instead of calling it corrupt.
 */
export const REGISTRY_VERSION = 2;

export type Registry = {
  readonly version: typeof REGISTRY_VERSION;
  /**
   * The macOS app's "current" environment. Kept so files stay readable both ways (that app and
   * the framework's tools may still use it); this app never sets it and does not show it.
   */
  readonly current: EnvironmentId | null;
  readonly environments: readonly Environment[];
  /**
   * Folders the person removed. The legacy registries are never edited, so without this
   * list every launch's reconcile would bring a removed environment back.
   */
  readonly dismissed: readonly CanonicalFolder[];
};

export const EMPTY_REGISTRY: Registry = { version: REGISTRY_VERSION, current: null, environments: [], dismissed: [] };

export type RegistryErrorCode =
  | "corrupt"
  | "unsupported-version"
  | "not-found"
  | "duplicate-folder"
  | "invalid-name"
  | "lock-timeout";

export class RegistryError extends Error {
  readonly code: RegistryErrorCode;
  constructor(code: RegistryErrorCode, message: string) {
    super(message);
    this.name = "RegistryError";
    this.code = code;
  }
}

export function parsePortBase(value: unknown): PortBase | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1030 && value <= 65520 && value % 10 === 0
    ? (value as PortBase)
    : null;
}

export function parseName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && !/[\r\n\0]/.test(name) ? name : null;
}

// --- Parsing the file (the only boundary; everything after it trusts the types) ---

function fail(where: string, problem: string): never {
  throw new RegistryError("corrupt", `${where}: ${problem}`);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(where, "expected an object");
  return value as Record<string, unknown>;
}

function text(value: unknown, where: string): string {
  if (typeof value !== "string" || value === "") fail(where, "expected a non-empty string");
  return value;
}

function folder(value: unknown, where: string): CanonicalFolder {
  const path = text(value, where);
  if (!isAbsolute(path)) fail(where, "expected an absolute path");
  return path as CanonicalFolder;
}

function origin(value: unknown, where: string): Origin {
  const o = record(value, where);
  if (o.kind === "local") return { kind: "local" };
  if (o.kind !== "biz") fail(`${where}.kind`, 'expected "local" or "biz"');
  const optional = (key: string) => (o[key] === null || o[key] === undefined ? null : text(o[key], `${where}.${key}`));
  return {
    kind: "biz",
    bizUrl: text(o.bizUrl, `${where}.bizUrl`),
    organization: text(o.organization, `${where}.organization`),
    organizationName: optional("organizationName"),
    account: optional("account"),
    projectId: optional("projectId"),
    projectName: optional("projectName"),
  };
}

function environment(value: unknown, where: string): Environment {
  const e = record(value, where);
  const name = parseName(e.name) ?? fail(`${where}.name`, "expected a one-line name");
  const port = parsePortBase(e.port) ?? fail(`${where}.port`, "expected a port block base (1030-65520, multiple of 10)");
  const env: Environment = {
    id: text(e.id, `${where}.id`) as EnvironmentId,
    name,
    folder: folder(e.folder, `${where}.folder`),
    port,
    origin: origin(e.origin, `${where}.origin`),
  };
  return e.distribution === undefined ? env : { ...env, distribution: text(e.distribution, `${where}.distribution`) };
}

/** Parse the registry file's text. Throws RegistryError "corrupt" or "unsupported-version". */
export function parseRegistry(raw: string, where: string): Registry {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    fail(where, "not valid JSON");
  }
  const r = record(json, where);
  if (typeof r.version === "number" && Number.isInteger(r.version) && r.version > REGISTRY_VERSION) {
    throw new RegistryError(
      "unsupported-version",
      `${where}: registry version ${r.version} is newer than this app understands (${REGISTRY_VERSION}); update the app`,
    );
  }
  if (r.version !== 1 && r.version !== 2) fail(`${where}.version`, "expected 1 or 2");
  if (!Array.isArray(r.environments)) fail(`${where}.environments`, "expected an array");
  const environments = r.environments.map((e, i) => environment(e, `${where}.environments[${i}]`));
  const dismissedRaw = r.dismissed ?? [];
  if (!Array.isArray(dismissedRaw)) fail(`${where}.dismissed`, "expected an array");
  const dismissed = dismissedRaw.map((d, i) => folder(d, `${where}.dismissed[${i}]`));
  const ids = new Set(environments.map((e) => e.id));
  const folders = new Set(environments.map((e) => e.folder));
  if (ids.size !== environments.length) fail(`${where}.environments`, "duplicate id");
  if (folders.size !== environments.length) fail(`${where}.environments`, "duplicate folder");
  const current = r.current === null ? null : (text(r.current, `${where}.current`) as EnvironmentId);
  if (current !== null && !ids.has(current)) fail(`${where}.current`, "names no environment");
  return { version: REGISTRY_VERSION, current, environments, dismissed };
}

export function serializeRegistry(registry: Registry): string {
  return JSON.stringify(registry, null, 2) + "\n";
}

// --- Pure operations ---

export function findById(registry: Registry, id: string): Environment | undefined {
  return registry.environments.find((e) => e.id === id);
}

export function findByFolder(registry: Registry, folder: CanonicalFolder): Environment | undefined {
  return registry.environments.find((e) => e.folder === folder);
}

function existing(registry: Registry, id: EnvironmentId): Environment {
  return findById(registry, id) ?? notFound(id);
}

function invalidName(): never {
  throw new RegistryError("invalid-name", "a name is one non-empty line");
}

function notFound(id: string): never {
  throw new RegistryError("not-found", `no environment with id ${id}`);
}

/** Add an environment. Adding a folder the person once removed takes it off the dismissed list. */
export function addEnvironment(registry: Registry, environment: Environment): Registry {
  const name = parseName(environment.name) ?? invalidName();
  const same = findByFolder(registry, environment.folder);
  if (same) throw new RegistryError("duplicate-folder", `${environment.folder} is already environment ${same.id}`);
  return {
    ...registry,
    environments: [...registry.environments, { ...environment, name }],
    dismissed: registry.dismissed.filter((d) => d !== environment.folder),
  };
}

/** Remove an environment; reconcile will not bring it back. */
export function removeEnvironment(registry: Registry, id: EnvironmentId): Registry {
  const gone = existing(registry, id);
  return {
    ...registry,
    // Still cleared here: a file whose current names no environment is corrupt.
    current: registry.current === id ? null : registry.current,
    environments: registry.environments.filter((e) => e.id !== id),
    dismissed: registry.dismissed.includes(gone.folder) ? registry.dismissed : [...registry.dismissed, gone.folder],
  };
}

export function renameEnvironment(registry: Registry, id: EnvironmentId, name: string): Registry {
  existing(registry, id);
  const clean = parseName(name) ?? invalidName();
  return { ...registry, environments: registry.environments.map((e) => (e.id === id ? { ...e, name: clean } : e)) };
}

export type PortBlock = { readonly first: number; readonly last: number; readonly environment: EnvironmentId };

/** Every environment's 20-port block, running or not, ordered by port. */
export function reservedPortBlocks(registry: Registry): PortBlock[] {
  return registry.environments
    .map((e) => ({ first: e.port, last: e.port + PORT_BLOCK_SIZE - 1, environment: e.id }))
    .sort((a, b) => a.first - b.first);
}
