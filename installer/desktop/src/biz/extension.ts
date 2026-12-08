// Binding a freshly installed environment to a Fyso Business organization: hand it the grant,
// then install fyso-ext-biz with its managed-access answers, the same the Swift app passes: the
// organization alone (`biz_access_organization`; the extension reads the person's departments
// and policy itself), plus `biz_access_project` only on the legacy project path.
import { lstat, mkdir, open, readFile, rename, symlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { Grant } from "./oauth.ts";
import { PRODUCTION_BIZ, type BizUrl } from "./origin.ts";

/**
 * Where the extension comes from. Production: the public catalog id `biz` (the panel's own
 * install path, one commit), at the catalog's latest release. A canary build (D114) installs the
 * same catalog extension at its baked ref (`bizRef`, fyso-ext-biz's `canary` branch).
 * FYSO_EXT_BIZ_SOURCE, for development, names a local fyso-ext-biz checkout; its committed HEAD
 * is installed.
 */
export type ExtensionSource =
  | { readonly kind: "catalog"; readonly ref?: string }
  | { readonly kind: "checkout"; readonly path: string };

export function extensionSource(env: NodeJS.ProcessEnv, bizRef: string | null = null): ExtensionSource {
  const path = env.FYSO_EXT_BIZ_SOURCE?.trim();
  if (path && isAbsolute(path)) return { kind: "checkout", path: resolve(path) };
  return bizRef ? { kind: "catalog", ref: bizRef } : { kind: "catalog" };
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
  // `ext:add biz` resolves the catalog's source as `apply add` does; `--vcs-ref` replaces its
  // latest release with the canary ref. Like a checkout, the install is left uncommitted.
  if (source.kind === "catalog" && source.ref) return ["run", "ext:add", "biz", "--", "--defaults", "--vcs-ref", source.ref, ...url, ...answers];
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
