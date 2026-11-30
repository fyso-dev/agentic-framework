// The one thing the Windows preparation remembers between launches (setup.json in the app's
// data folder): that it installed WSL, and in which boot. Everything else is asked of the
// computer again on every launch.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import type { Resume } from "./windows.ts";

const FILE = "setup.json";

/** When this boot started, in epoch milliseconds. */
export function bootTime(now = Date.now(), up = uptime()): number {
  return now - Math.round(up * 1000);
}

export async function readResume(dataDir: string): Promise<Resume | null> {
  try {
    const value = JSON.parse(await readFile(join(dataDir, FILE), "utf8")) as Partial<Resume>;
    return value.version === 1 && typeof value.wslInstalledAt === "number" && typeof value.bootTime === "number"
      ? { version: 1, wslInstalledAt: value.wslInstalledAt, bootTime: value.bootTime }
      : null;
  } catch {
    return null;
  }
}

export async function writeResume(dataDir: string, resume: Resume): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, FILE), JSON.stringify(resume) + "\n");
}

export async function clearResume(dataDir: string): Promise<void> {
  await rm(join(dataDir, FILE), { force: true });
}

/** HKCU's RunOnce value that opens the app once at the next sign-in; Windows deletes it when it runs it. */
export const RUN_ONCE_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce";
export const RUN_ONCE_VALUE = "FysoSetup";

/** reg.exe's arguments to set or delete it; `exe` is this app's own executable. */
export function runOnceArgs(exe: string | null): string[] {
  return exe === null
    ? ["delete", RUN_ONCE_KEY, "/v", RUN_ONCE_VALUE, "/f"]
    : ["add", RUN_ONCE_KEY, "/v", RUN_ONCE_VALUE, "/t", "REG_SZ", "/d", `"${exe}"`, "/f"];
}
