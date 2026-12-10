// Reconcile from the registries the Swift app and install.py keep writing until F7. They are
// only read. Formats:
// - macOS, installer/macos/app/Fyso.swift: <app data>/projects.tsv, `port<TAB>folder` lines,
//   and <app data>/current, one folder.
// - Linux/WSL, installer/qt/runtime/install.py: $XDG_STATE_HOME/fyso/projects.txt, one folder per line.
//   A canary app's install.py keeps its own state folder ($XDG_STATE_HOME/fyso-canary, D114), so
//   neither app imports the other's environments.
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  addEnvironment,
  findByFolder,
  parseName,
  parsePortBase,
  type CanonicalFolder,
  type Environment,
  type EnvironmentId,
  type Origin,
  type PortBase,
  type Registry,
} from "./model.ts";
import { newEnvironmentId, updateRegistry } from "./store.ts";

export type LegacySources = {
  readonly macRegistry: string;
  readonly macCurrent: string;
  readonly linuxRegistry: string;
};

/** `stateFolder` is the channel's install.py state folder (src/shared/channel.ts). */
export function legacySources(dataDir: string, env: NodeJS.ProcessEnv = process.env, home = homedir(), stateFolder = "fyso"): LegacySources {
  return {
    macRegistry: join(dataDir, "projects.tsv"),
    macCurrent: join(dataDir, "current"),
    linuxRegistry: join(env.XDG_STATE_HOME || join(home, ".local", "state"), stateFolder, "projects.txt"),
  };
}

type LegacyLine = { readonly file: string; readonly folder: string; readonly port?: string };

export async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function lines(text: string | null): string[] {
  return (text ?? "").split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
}

async function legacyLines(sources: LegacySources): Promise<LegacyLine[]> {
  const tsv = lines(await readOptional(sources.macRegistry)).flatMap((line): LegacyLine[] => {
    const tab = line.indexOf("\t");
    return tab < 0 ? [] : [{ file: sources.macRegistry, port: line.slice(0, tab), folder: line.slice(tab + 1) }];
  });
  const txt = lines(await readOptional(sources.linuxRegistry)).map((folder) => ({ file: sources.linuxRegistry, folder }));
  return [...tsv, ...txt];
}

/** Absolute folder with symlinks resolved, or null when it does not exist. */
export async function canonicalFolder(path: string): Promise<CanonicalFolder | null> {
  try {
    return (await realpath(resolve(path))) as CanonicalFolder;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** Flat `key: value` lines of a Copier answers file, read the way Fyso.swift reads them. */
export function answers(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || line.startsWith(" ")) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    out.set(line.slice(0, colon), line.slice(colon + 1).trim().replace(/^['"]|['"]$/g, ""));
  }
  return out;
}

type Project = { readonly folder: CanonicalFolder; readonly name: string; readonly port: PortBase; readonly origin: Origin };
type Inspection =
  | { readonly kind: "project"; readonly project: Project }
  | { readonly kind: "missing-folder" | "not-a-project" | "no-port" };

/** Name, port and origin as Fyso.swift derives them, plus the Biz binding of fyso-ext-biz. */
async function inspect(folder: CanonicalFolder, registeredPort: string | undefined): Promise<Inspection> {
  const core = await readOptional(join(folder, ".copier-answers.yml"));
  if (core === null) return { kind: "not-a-project" };
  const a = answers(core);
  const port = parsePortBase(Number(a.get("port_base") || registeredPort || Number.NaN));
  if (port === null) return { kind: "no-port" };
  let panelName: unknown;
  try {
    panelName = JSON.parse((await readOptional(join(folder, ".data", "panel", "project.json"))) ?? "{}").name;
  } catch {
    panelName = undefined;
  }
  const name = parseName(panelName) ?? parseName(a.get("project_name")) ?? parseName(a.get("project_slug")) ?? basename(folder);
  const biz = answers((await readOptional(join(folder, ".copier-answers.ext-biz.yml"))) ?? "");
  const bizUrl = biz.get("biz_url");
  const organization = biz.get("biz_access_organization");
  // Bound to an organization (by department), or legacy to one of its projects too. Without an
  // organization the extension runs unmanaged: a local environment.
  const origin: Origin =
    bizUrl && organization
      ? { kind: "biz", bizUrl, organization, organizationName: null, account: null, projectId: biz.get("biz_access_project") || null, projectName: null }
      : { kind: "local" };
  return { kind: "project", project: { folder, name, port, origin } };
}

export type Skipped = {
  readonly file: string;
  readonly folder: string;
  readonly reason: "missing-folder" | "not-a-project" | "no-port" | "unfinished";
};

export type ReconcileReport = {
  readonly added: readonly Environment[];
  /** Folders already in the registry (also when reached through another path). */
  readonly known: readonly CanonicalFolder[];
  /** Folders the person removed from the registry; left out on purpose. */
  readonly dismissed: readonly CanonicalFolder[];
  /** Legacy lines that were not imported, and why. Nothing is dropped silently. */
  readonly skipped: readonly Skipped[];
  /** Set when the registry had no current environment and the macOS current file named one. */
  readonly current: EnvironmentId | null;
  readonly registry: Registry;
};

/**
 * Add the environments the legacy registries know and this one does not. Add-only: an entry
 * already here is never rewritten, so a rename survives later launches. Safe to run on every
 * launch; a second run changes nothing and writes nothing. `unfinished` names folders of an
 * install the app has not finished: install.py lists them before doctor runs, but they are
 * not environments until the install completes (src/create/pending.ts).
 */
export async function reconcile(dataDir: string, sources: LegacySources, unfinished: readonly string[] = []): Promise<ReconcileReport> {
  const leaveOut = new Set(await Promise.all(unfinished.map(async (f) => (await canonicalFolder(f)) ?? f)));
  const skipped: Skipped[] = [];
  const found = new Map<CanonicalFolder, Project>();
  for (const line of await legacyLines(sources)) {
    const folder = await canonicalFolder(line.folder);
    if (folder === null) {
      skipped.push({ file: line.file, folder: line.folder, reason: "missing-folder" });
      continue;
    }
    if (found.has(folder)) continue;
    if (leaveOut.has(folder)) {
      skipped.push({ file: line.file, folder: line.folder, reason: "unfinished" });
      continue;
    }
    const result = await inspect(folder, line.port);
    if (result.kind === "project") found.set(folder, result.project);
    else skipped.push({ file: line.file, folder: line.folder, reason: result.kind });
  }
  const legacyCurrent = lines(await readOptional(sources.macCurrent))[0];
  const currentFolder = legacyCurrent === undefined ? null : await canonicalFolder(legacyCurrent);

  const added: Environment[] = [];
  const known: CanonicalFolder[] = [];
  const dismissed: CanonicalFolder[] = [];
  let current: EnvironmentId | null = null;
  const registry = await updateRegistry(dataDir, (before) => {
    added.length = known.length = dismissed.length = 0;
    current = null;
    let next = before;
    for (const project of found.values()) {
      if (findByFolder(next, project.folder)) known.push(project.folder);
      else if (next.dismissed.includes(project.folder)) dismissed.push(project.folder);
      else {
        const environment: Environment = { id: newEnvironmentId(), ...project };
        next = addEnvironment(next, environment);
        added.push(environment);
      }
    }
    // Kept for the macOS app and the framework's tools, which read current; this app does not show it.
    const legacy = currentFolder === null ? undefined : findByFolder(next, currentFolder);
    if (next.current === null && legacy) {
      next = { ...next, current: legacy.id };
      current = legacy.id;
    }
    return next;
  });
  return { added, known, dismissed, skipped, current, registry };
}
