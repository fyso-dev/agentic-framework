// Where the registry lives, and the one way to change it: under a lock, read fresh, apply a
// pure function, write a private temp file and rename it over the old one.
import { randomUUID } from "node:crypto";
import { open, mkdir, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { EMPTY_REGISTRY, RegistryError, parseRegistry, serializeRegistry, type EnvironmentId, type Registry } from "./model.ts";

export const REGISTRY_FILE = "environments.json";

/**
 * The app's data folder. FYSO_HOME overrides it (tests, live checks). Otherwise it is the
 * folder Electron names userData for the app: "Fyso" for stable, "Fyso Canary" for canary
 * (`folder`, the channel's dataFolder, src/shared/channel.ts). On macOS stable's is also the
 * Swift app's folder, which holds the legacy projects.tsv and current files; canary's never does.
 */
export function appDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir(), folder = "Fyso"): string {
  if (env.FYSO_HOME) return env.FYSO_HOME;
  if (platform === "darwin") return join(home, "Library", "Application Support", folder);
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), folder);
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), folder);
}

export function newEnvironmentId(): EnvironmentId {
  return randomUUID() as EnvironmentId;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * Windows answers EPERM (or EBUSY) while another process still holds or is deleting the same
 * file: the lock being released, the registry being read. It means "busy, try again".
 */
function isBusy(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return process.platform === "win32" && (code === "EPERM" || code === "EBUSY");
}

/** Read the registry. A missing file is an empty registry; anything unreadable throws. */
export async function readRegistry(dir: string): Promise<Registry> {
  const path = join(dir, REGISTRY_FILE);
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return EMPTY_REGISTRY;
    throw error;
  }
  return parseRegistry(raw, path);
}

const LOCK_WAIT_MS = 10_000;
/** A writer holds the lock for milliseconds; a pid-less lock older than this was left by a crash. */
const LOCK_STALE_MS = 30_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * True when the lock's owner died. A live owner is never evicted (it may be suspended, and
 * would then overwrite a later write); age decides only for a lock with no readable pid.
 */
async function stale(lock: string): Promise<boolean> {
  try {
    const [owner, info] = await Promise.all([readFile(lock, "utf8"), stat(lock)]);
    const pid = Number.parseInt(owner, 10);
    if (Number.isInteger(pid) && pid > 0) return !alive(pid);
    return Date.now() - info.mtimeMs > LOCK_STALE_MS;
  } catch (error) {
    if (isMissing(error) || isBusy(error)) return false; // released meanwhile: just retry
    throw error;
  }
}

async function withLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const lock = join(dir, `${REGISTRY_FILE}.lock`);
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const handle = await open(lock, "wx", 0o600);
      await handle.writeFile(`${process.pid}\n`);
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" && !isBusy(error)) throw error;
    }
    // Known narrow race: two processes that both find a crashed owner's lock may both remove it.
    if (await stale(lock)) {
      await rm(lock, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      throw new RegistryError("lock-timeout", `${lock} is held by another process; try again, or delete it if no Fyso app is running`);
    }
    await sleep(10 + Math.random() * 20);
  }
  try {
    return await work();
  } finally {
    await rm(lock, { force: true });
  }
}

async function writeAtomically(dir: string, registry: Registry): Promise<void> {
  const path = join(dir, REGISTRY_FILE);
  const temp = join(dir, `${REGISTRY_FILE}.${process.pid}.${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(serializeRegistry(registry));
    await handle.sync();
  } finally {
    await handle.close();
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temp, path);
      break;
    } catch (error) {
      if (isBusy(error) && attempt < 50) {
        await sleep(20);
        continue;
      }
      await unlink(temp).catch(() => {});
      throw error;
    }
  }
  // Make the rename itself durable where directories can be opened (not on Windows).
  const folder = await open(dir, "r").catch(() => null);
  await folder?.sync().catch(() => {});
  await folder?.close();
}

/**
 * The only way to change the registry. `change` gets the registry as it is on disk now and
 * returns the new one; returning the same object writes nothing. A corrupt or newer file
 * makes the read throw before anything is written, so it is never overwritten.
 */
export async function updateRegistry(dir: string, change: (registry: Registry) => Registry): Promise<Registry> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return withLock(dir, async () => {
    const before = await readRegistry(dir);
    const after = change(before);
    if (after === before) return after;
    // Never write a file the next read would refuse.
    parseRegistry(serializeRegistry(after), "registry about to be written");
    await writeAtomically(dir, after);
    return after;
  });
}
