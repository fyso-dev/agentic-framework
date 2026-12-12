// An install the app started and has not finished: written the moment install.py names the
// project folder, deleted when the environment is registered or the person removes it. While
// it exists the folder is not an environment: the launch reconcile skips it (install.py lists
// it in projects.txt before doctor runs), and the window offers to resume or remove it instead
// of creating a duplicate. It never holds the password.
import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Origin } from "../registry/model.ts";
import { isCheckpoint, type Checkpoint, type Phase, type Target } from "./events.ts";
import type { Engine } from "./request.ts";

export const PENDING_FILE = "pending-create.json";

export type PendingOutcome = "running" | "failed" | "cancelled" | "interrupted";

export type PendingCreate = Target & {
  readonly version: 1;
  readonly name: string;
  readonly phase: Phase;
  readonly outcome: PendingOutcome;
  /** The Dagu step that failed, when Dagu said so. */
  readonly failedStep: string | null;
  /** install.py's own error line, already in the person's language. */
  readonly message: string | null;
  /** The checks doctor failed, in its own words; absent when the install did not stop at doctor. */
  readonly checks?: readonly string[];
  readonly log: string;
  readonly startedAt: string;
  /** Where the environment comes from; absent in records written before F4 (local). */
  readonly origin?: Origin;
  /** The AI engine chosen in the form (D109: the one offered to fix a failure); absent before it. */
  readonly engine?: Engine;
  /** Present only when the backend has vouched for a resumable local workflow. */
  readonly checkpoint?: Checkpoint;
  readonly installerDigest?: string;
  readonly requiresPassword?: boolean;
};

/**
 * Local workflows require an explicit checkpoint until registration. Older installers
 * only support the post-registration restart and verification path.
 * A Fyso Business environment is resumable only when its extension step failed on its own, in
 * the base environment install.py left: with the extension installed (its commit is in the
 * project, `extensionInstalled`) its connection hooks are rerun; with its install incomplete
 * (an answers file alone is not an install) `ext.cjs apply add` runs again there, when the app
 * can run it (`extensionResumable`). Cancelled or interrupted steps are removed instead.
 */
export function canResume(pending: PendingCreate, folderExists: boolean, extensionInstalled = false, extensionResumable = false): boolean {
  if (!folderExists || pending.outcome === "running") return false;
  if (pending.origin?.kind === "biz") return pending.phase === "extension" && pending.outcome === "failed" && (extensionInstalled || extensionResumable);
  if (pending.phase === "workflow") {
    return isCheckpoint(pending.checkpoint) && typeof pending.installerDigest === "string" &&
      typeof pending.requiresPassword === "boolean" && !!pending.engine &&
      (pending.outcome === "failed" || pending.outcome === "interrupted" || pending.outcome === "cancelled");
  }
  return pending.phase === "registered" || pending.phase === "doctor";
}

/** At launch nothing of ours is running, so a record still marked running was cut off. */
export function atLaunch(pending: PendingCreate): PendingCreate {
  return pending.outcome === "running" ? { ...pending, outcome: "interrupted" } : pending;
}

function parse(raw: string): PendingCreate | null {
  try {
    const p = JSON.parse(raw) as Partial<PendingCreate>;
    const ok =
      p.version === 1 &&
      typeof p.name === "string" &&
      typeof p.folder === "string" &&
      typeof p.slug === "string" &&
      typeof p.port === "number" &&
      typeof p.url === "string" &&
      typeof p.log === "string";
    return ok ? (p as PendingCreate) : null;
  } catch {
    return null;
  }
}

export async function readPending(dir: string): Promise<PendingCreate | null> {
  try {
    return parse(await readFile(join(dir, PENDING_FILE), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function writePending(dir: string, pending: PendingCreate): Promise<void> {
  const temp = join(dir, `${PENDING_FILE}.${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(pending, null, 2) + "\n");
  } finally {
    await handle.close();
  }
  await rename(temp, join(dir, PENDING_FILE));
}

export async function clearPending(dir: string): Promise<void> {
  await rm(join(dir, PENDING_FILE), { force: true });
}
