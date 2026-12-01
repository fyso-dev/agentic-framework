// Windows without WSL (docs/windows-native.md, D99, ADR 0005): an environment is a folder on this
// machine run by the project's own `mise run up|down|doctor` (`run_windows` tasks). This file is
// the one place that knows how:
// - tools: portable MinGit and mise from installer/windows/Install-FysoNativeTools.ps1, which
//   the app ships as a resource and asks once per run (it reuses verified installs and prints
//   the two executables), so no version is pinned twice;
// - environment: the variables the native guide sets before `mise run` (pinned SOPS, the age key);
// - state: process-compose listens on project loopback with a token, both written to
//   .data/windows-supervisor/{port,token} by pc-windows.ps1; GET /processes with the token
//   answers like the Unix socket does elsewhere;
// - processes: every child hidden (no console window), stopped with its whole tree.
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import type { Asked } from "./probe.ts";
import type { Place } from "./wsl.ts";

/** Where Install-FysoNativeTools.ps1 and its siblings are (set once by main.ts). */
let scriptsDir: string | null = null;
export function useNativeScripts(dir: string): void {
  scriptsDir = dir;
}
export function nativeScript(name: string): string {
  if (!scriptsDir) throw new Error("the native Windows scripts were not located");
  return join(scriptsDir, name);
}

/** An environment that runs on Windows itself: on Windows, and not inside a WSL distribution. */
export function isNativeWindows(place: Place, platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32" && !place.distribution;
}

/** powershell.exe's arguments to run one script file, never reading a profile or asking anything. */
export function powershellArgs(script: string, args: readonly string[] = []): string[] {
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args];
}

export type NativeTools = { readonly git: string; readonly mise: string };

/**
 * `mise run` with the task connected straight to mise's own output (`--raw`). By default mise
 * reads a task's output through a pipe until it closes, and on Windows the supervisor `up`
 * starts inherits that pipe (Node passes every inheritable handle, even with `stdio: 'ignore'`):
 * `up` finished, the stack ran, and `mise run up` never returned (measured on the x64 runner).
 */
export function nativeMiseArgs(args: readonly string[]): string[] {
  return args[0] === "run" && !args.includes("--raw") ? ["run", "--raw", ...args.slice(1)] : [...args];
}

/** The two executables Install-FysoNativeTools.ps1 prints, one per line; null when they are not both there. */
export function parseToolPaths(stdout: string): NativeTools | null {
  const exes = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => /\.exe$/i.test(l));
  const git = exes.find((p) => /[\\/]git\.exe$/i.test(p));
  const mise = exes.find((p) => /[\\/]mise\.exe$/i.test(p));
  return git && mise ? { git, mise } : null;
}

let tools: Promise<NativeTools> | null = null;

/** Run the tools bootstrap once per app run (downloads only the first time on a computer). */
export function nativeTools(): Promise<NativeTools> {
  tools ??= new Promise<NativeTools>((resolve, reject) => {
    execFile("powershell.exe", powershellArgs(nativeScript("Install-FysoNativeTools.ps1")), { env: systemFirst(process.env), windowsHide: true, timeout: 20 * 60_000, maxBuffer: 4 << 20 }, (error, stdout, stderr) => {
      const found = error ? null : parseToolPaths(String(stdout));
      if (found) resolve(found);
      else reject(new Error(`Install-FysoNativeTools.ps1: ${error?.message ?? "no tool paths"} ${String(stderr).trim()}`));
    });
  }).catch((error: unknown) => {
    tools = null; // a later call tries again (the network may be back)
    throw error;
  });
  return tools;
}

/** The age key the runtime installer uses (Install-FysoNativeRuntime.ps1): its override, or mise's default path. */
export function ageKeyFile(env: NodeJS.ProcessEnv, home = homedir()): string {
  return env.MISE_SOPS_AGE_KEY_FILE || env.SOPS_AGE_KEY_FILE || win32.join(home, ".config", "mise", "age.txt");
}

/**
 * The environment with Windows' own tools first on one `Path`, then `first`. The scripts call
 * `tar.exe` by name: GNU tar from Git's Unix tools, when on PATH before it, reads `C:\…` as a
 * remote host and fails (measured on the x64 runner). mise's shims folder is left out: with it on
 * PATH, pc-windows.ps1 finds process-compose.exe twice and passes the second path as the
 * supervisor's working folder, which fails to start (ENOENT, measured on the x64 runner).
 */
export function systemFirst(base: NodeJS.ProcessEnv, first: readonly string[] = []): NodeJS.ProcessEnv {
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === "PATH") ?? "Path";
  const env: NodeJS.ProcessEnv = { ...base };
  delete env[pathKey];
  const root = base.SystemRoot ?? base.SYSTEMROOT ?? "C:\\Windows";
  const system = [win32.join(root, "System32"), win32.join(root, "System32", "WindowsPowerShell", "v1.0")];
  const rest = (base[pathKey] ?? "").split(";").filter((dir) => dir && !/[\\/]mise[\\/]shims[\\/]?$/i.test(dir));
  return { ...env, Path: [...first, ...system, ...rest].join(";") };
}

/** The environment `mise run` gets on Windows: both tools and Windows' own first on PATH, the pinned SOPS executable. */
export function nativeEnv(base: NodeJS.ProcessEnv, t: NativeTools, home = homedir()): NodeJS.ProcessEnv {
  return {
    ...systemFirst(base, [win32.dirname(t.git), win32.dirname(t.mise)]),
    MISE_SOPS_ROPS: "false",
    MISE_YES: "1",
    SOPS_AGE_KEY_FILE: ageKeyFile(base, home),
  };
}

const SUPERVISOR = join(".data", "windows-supervisor");
/** What pc-windows.ps1 writes while a stack runs, and removes on `down`. */
export const SUPERVISOR_FILES = ["port", "token", "stack.yaml", "endpoints.json"] as const;

/** GET `path` on the project's supervisor with its token. Absent: no port file (never started or stopped). */
export async function askSupervisor(folder: string, path: string, timeoutMs = 2000): Promise<Asked> {
  const dir = join(folder, SUPERVISOR);
  let port: number;
  let token: string;
  try {
    port = Number((await readFile(join(dir, "port"), "utf8")).trim());
    token = (await readFile(join(dir, "token"), "utf8")).trim();
  } catch {
    return { kind: "absent" };
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { kind: "no-answer" };
  return getJson(port, path, { "X-PC-Token-Key": token }, timeoutMs);
}

/** GET `path` on 127.0.0.1:`port` with `headers`; JSON on 200, else what went wrong. */
function getJson(port: number, path: string, headers: Record<string, string>, timeoutMs: number): Promise<Asked> {
  return new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path, timeout: timeoutMs, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => {
        try {
          resolve(res.statusCode === 200 ? { kind: "json", body: JSON.parse(body) } : { kind: "no-answer" });
        } catch {
          resolve({ kind: "no-answer" });
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ECONNREFUSED" ? { kind: "refused" } : { kind: "no-answer" }));
    req.end();
  });
}

/**
 * GET `path` on an extension's private API, which native Windows serves on authenticated loopback
 * instead of a Unix socket (framework/caddy/ext-tcp.caddy): its port and token are in the running
 * supervisor's endpoints.json (windows-stack.cjs), gone after `down`. Absent: not running.
 */
export async function askExtension(folder: string, id: string, path: string, timeoutMs = 2000): Promise<Asked> {
  let api: unknown;
  try {
    api = (JSON.parse(await readFile(join(folder, SUPERVISOR, "endpoints.json"), "utf8")) as { extensions?: Record<string, unknown> }).extensions?.[id];
  } catch {
    return { kind: "absent" };
  }
  const { port, token } = (api ?? {}) as { port?: unknown; token?: unknown };
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535 || typeof token !== "string" || !token) return { kind: "absent" };
  return getJson(port as number, path, { "X-Fyso-Ext-Token": token }, timeoutMs);
}

/**
 * A supervisor that is gone (crash, reboot, killed) leaves its port file, and then the project's
 * own `up` only asks it for its status and fails, and `down` fails before removing it: the
 * environment could never start again. When nobody listens on the recorded port, remove what
 * pc-windows.ps1 would have removed on `down`. True when no supervisor is left: cleared, or there
 * was none (then `down` would only fail, and install the project's tools first).
 */
export async function clearStaleSupervisor(folder: string): Promise<boolean> {
  const asked = (await askSupervisor(folder, "/processes")).kind;
  if (asked === "absent") return true; // nothing to clear, and nothing for `down` to stop
  if (asked !== "refused") return false;
  await Promise.all(SUPERVISOR_FILES.map((f) => rm(join(folder, SUPERVISOR, f), { force: true })));
  return true;
}

/** Stop a process and everything it started (taskkill /T), hidden. Elsewhere (tests) the process alone. */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== "win32") {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
    return Promise.resolve();
  }
  return new Promise((resolve) => execFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve()));
}

/** The person's Windows folder for new environments: %USERPROFILE%\Fyso. */
export function defaultNativeFolder(home = homedir()): string {
  return join(home, "Fyso");
}
