// Binding a freshly installed environment to a Fyso Business organization: hand it the grant,
// then install fyso-ext-biz with its managed-access answers, the same the Swift app passes: the
// organization alone (`biz_access_organization`; the extension reads the person's departments
// and policy itself), plus `biz_access_project` only on the legacy project path.
import { execFile } from "node:child_process";
import { lstat, mkdir, open, readFile, rename, symlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import type { Grant } from "./oauth.ts";
import { PRODUCTION_BIZ, type BizUrl } from "./origin.ts";

/**
 * Where the extension comes from. Production: the public catalog id `biz` (the panel's own
 * install path, one commit), at the ref the project's catalogs resolve: the latest release, or,
 * in an environment of a canary build (D114), the ref it follows (`ext:follow`, fyso-ext-biz's
 * `canary` branch). FYSO_EXT_BIZ_SOURCE, for development, names a local fyso-ext-biz checkout;
 * its committed HEAD is installed.
 */
export type ExtensionSource = { readonly kind: "catalog" } | { readonly kind: "checkout"; readonly path: string };

export function extensionSource(env: NodeJS.ProcessEnv): ExtensionSource {
  const path = env.FYSO_EXT_BIZ_SOURCE?.trim();
  return path && isAbsolute(path) ? { kind: "checkout", path: resolve(path) } : { kind: "catalog" };
}

export type Binding = { readonly bizUrl: BizUrl; readonly organization: string; readonly projectId: string | null };

/**
 * Inside the project (`.data` is git-ignored), so Copier records a relative `_src_path`: an
 * absolute one would put a machine path in `.copier-answers.ext-biz.yml` and fail check-paths.
 */
export const CHECKOUT_LINK = ".data/src/fyso-ext-biz";

/**
 * The `mise` arguments that install the extension bound to the organization. Native Windows has no
 * Bash: the catalog install runs ext.sh's own Node entry (ext.cjs).
 */
export function extensionArgs(source: ExtensionSource, binding: Binding, nativeWindows = false): string[] {
  const answers = ["-d", `biz_access_organization=${binding.organization}`];
  if (binding.projectId) answers.push("-d", `biz_access_project=${binding.projectId}`);
  const url = binding.bizUrl === PRODUCTION_BIZ ? [] : ["-d", `biz_url=${binding.bizUrl}`];
  if (source.kind === "catalog") {
    const apply = nativeWindows ? ["node", "framework/scripts/ext.cjs"] : ["framework/scripts/ext.sh"];
    return ["exec", "--", ...apply, "apply", "add", "biz", "--", ...url, ...answers];
  }
  // `--vcs-ref HEAD`: Copier otherwise takes the checkout's newest tag.
  return ["run", "ext:add", CHECKOUT_LINK, "--", "--defaults", "--vcs-ref", "HEAD", "-d", `biz_url=${binding.bizUrl}`, ...answers];
}

export const GRANT_FILE = join(".data", "ext", "biz", "oauth.json");
/** The person's panel session grant, claimed once by the app's panel window (fyso-ext-biz v0.8.10 and later). */
export const PANEL_GRANT_FILE = join(".data", "ext", "biz", "panel-grant.json");

/**
 * Write the grant where the extension reads it, before the install (its connection hook needs
 * it): owner-only file in an owner-only folder, written atomically. `file` is the panel session's
 * grant file for the person's own grant.
 */
export async function handOff(folder: string, grant: Grant, name: string = GRANT_FILE): Promise<void> {
  const file = join(folder, name);
  const dir = join(folder, ".data", "ext", "biz");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  const handle = await open(temp, "w", 0o600);
  try {
    await handle.writeFile(JSON.stringify(grant));
  } finally {
    await handle.close();
  }
  await rename(temp, file);
}

/** Save a panel grant with a one-use secret the extension can validate during local claim. */
export async function handOffPanelGrant(folder: string, grant: Grant): Promise<void> {
  const claimSecret = randomBytes(32).toString("base64url");
  const panelGrant = { ...grant, claimSecret };
  await handOff(folder, panelGrant, PANEL_GRANT_FILE);
}

/** Read only a well-formed claim secret from this environment's private grant file. */
export async function readPanelGrantClaimSecret(folder: string): Promise<string | null> {
  try {
    const saved: unknown = JSON.parse(await readFile(join(folder, PANEL_GRANT_FILE), "utf8"));
    if (!saved || typeof saved !== "object" || !("claimSecret" in saved)) return null;
    const claimSecret = saved.claimSecret;
    return typeof claimSecret === "string" && /^[A-Za-z0-9_-]{43}$/.test(claimSecret) ? claimSecret : null;
  } catch {
    return null;
  }
}

/** The extension's Copier answers file: written before the install is committed, so alone it is no proof. */
export const EXTENSION_ANSWERS = ".copier-answers.ext-biz.yml";

/**
 * ext.cjs's own "installed" criterion: the answers file is in the project's HEAD, which only the
 * install's `ext: add biz` commit puts there. Rendered but uncommitted files are an incomplete install.
 */
export const COMMITTED_CHECK: readonly string[] = ["git", "cat-file", "-e", `HEAD:${EXTENSION_ANSWERS}`];

/** Runs `argv` in `cwd`; its exit code (null: it did not run). */
export type Check = (argv: readonly string[], cwd: string) => Promise<number | null>;

const runHere: Check = ([command, ...args], cwd) =>
  new Promise((resolve) => execFile(command!, args, { cwd, timeout: 20_000, windowsHide: true }, (error) => resolve(error ? (typeof error.code === "number" ? error.code : null) : 0)));

/** Whether fyso-ext-biz's install is committed in the project at `folder` (inside WSL: pass `check`). */
export async function extensionCommitted(folder: string, check: Check = runHere): Promise<boolean> {
  return (await check(COMMITTED_CHECK, folder).catch(() => null)) === 0;
}

export async function linkCheckout(folder: string, source: ExtensionSource): Promise<void> {
  if (source.kind !== "checkout") return;
  const link = join(folder, CHECKOUT_LINK);
  await mkdir(join(folder, ".data", "src"), { recursive: true });
  const present = await lstat(link).then(
    () => true,
    () => false,
  );
  if (!present) await symlink(source.path, link, process.platform === "win32" ? "junction" : "dir");
}

/**
 * Revoke the grant a project holds (a partial Biz install the person removes). Best effort:
 * a missing or foreign file, or Biz unreachable, leaves it to expire in Biz.
 */
export async function revokeGrantFile(folder: string, origin: BizUrl, revokeGrant: (grant: Grant) => Promise<boolean>): Promise<boolean> {
  try {
    const grant = JSON.parse(await readFile(join(folder, GRANT_FILE), "utf8")) as Grant;
    if (grant.origin !== origin || typeof grant.clientId !== "string") return false;
    return await revokeGrant(grant);
  } catch {
    return false;
  }
}

/**
 * The `mise` arguments that make a new environment's catalogs follow `ref` (D114): its extensions
 * then install and update at that branch or tag of their repos (ext.cjs follow, one commit).
 */
export function followArgs(ref: string): string[] {
  return ["run", "ext:follow", ref];
}
