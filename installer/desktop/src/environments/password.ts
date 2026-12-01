// An environment's panel password, read back for "Copy password" through the project's own
// `mise run web-auth:password` (D64), which decrypts it from secrets.enc.yaml. Its output stays
// in memory: unlike start and stop (mise.ts), nothing here writes a log.
import { execFile } from "node:child_process";
import { miseCommand, personPath, withoutAppImage } from "./mise.ts";
import { miseArgv, runWsl, wslArgs, WSL_EXE, type Place, type WslExe } from "./wsl.ts";

export const PASSWORD_TASK: readonly string[] = ["run", "web-auth:password"];

const TIMEOUT_MS = 60_000;

export type PasswordRead =
  | { readonly kind: "read"; readonly password: string }
  /** Set before projects kept their passwords: web-auth-users.cjs says it is "not stored". */
  | { readonly kind: "not-stored" }
  /** The project uses a shared login service, which owns its users. */
  | { readonly kind: "shared" }
  | { readonly kind: "failed" };

/** What the task's exit code and output mean. The password is its last line on stdout. */
export function passwordFrom(code: number | null, stdout: string, stderr: string): PasswordRead {
  if (code !== 0) {
    if (stderr.includes("is not stored")) return { kind: "not-stored" };
    if (/shared (web )?login/.test(stderr)) return { kind: "shared" };
    return { kind: "failed" };
  }
  const password = stdout.split(/\r?\n/).filter((line) => line !== "").at(-1) ?? "";
  const bytes = Buffer.byteLength(password);
  return bytes > 0 && bytes <= 72 ? { kind: "read", password } : { kind: "failed" };
}

function runLocal(folder: string, path: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const env = { ...withoutAppImage(process.env), PATH: path };
    const { command, args } = miseCommand(PASSWORD_TASK);
    execFile(command, args, { cwd: folder, env, timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** Read the administrator's panel password of the project at `place` (inside WSL when it lives there, through the native mise wrapper on Windows). */
export async function readPanelPassword(place: Place, exe: WslExe = WSL_EXE): Promise<PasswordRead> {
  if (place.distribution) {
    const ran = await runWsl(wslArgs(place.distribution, place.folder, miseArgv(PASSWORD_TASK)), { timeoutMs: TIMEOUT_MS, exe });
    return passwordFrom(ran.code, ran.stdout.toString("utf8"), ran.stderr.toString("utf8"));
  }
  const ran = await runLocal(place.folder, await personPath());
  return passwordFrom(ran.code, ran.stdout, ran.stderr);
}
