// Windows: every environment lives inside a WSL2 distribution, as with the Qt wizard
// (installer/qt/runtime/windows.ps1). The registry keeps its Linux folder plus the distribution
// (src/registry/model.ts); this file is the one place that crosses the boundary:
// - files: Windows reaches the distribution's files at \\wsl.localhost\<distribution>\...
// - commands: `wsl.exe --distribution <d> [--cd <folder>] --exec <argv>`, no shell between, and
//   secrets only on stdin (the install request), never in argv;
// - sockets: process-compose's Unix socket is inside the Linux VM, where Windows cannot connect,
//   so they are asked from inside with curl, all of a distribution's sockets in one call;
// - liveness: `wsl.exe --list --running` answers without starting anything, so a stopped WSL
//   (or one restarted since) reads as every environment stopped, and polling never boots it.
import { execFile, spawn } from "node:child_process";
import { posix } from "node:path";
import type { Asked } from "./probe.ts";

/** How wsl.exe is started; tests pass a stand-in (node and a script). */
export type WslExe = readonly [string, ...string[]];
export const WSL_EXE: WslExe = ["wsl.exe"];

/** Where an environment lives: its folder on its host, and the WSL distribution when there is one. */
export type Place = { readonly folder: string; readonly distribution?: string | undefined };

const DISTRIBUTION = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The path Windows programs (fs, Explorer) use for a Linux path of the distribution. */
export function wslWindowsPath(distribution: string, linuxPath: string): string {
  if (!DISTRIBUTION.test(distribution)) throw new Error(`not a WSL distribution name: ${distribution}`);
  return `\\\\wsl.localhost\\${distribution}${posix.normalize(linuxPath).replace(/\/+$/, "").replaceAll("/", "\\")}`;
}

/** The Linux path of a \\wsl.localhost\<d>\... or \\wsl$\<d>\... path of `distribution`, or null. */
export function linuxPathOf(distribution: string, windowsPath: string): string | null {
  const m = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)((?:[\\/].*)?)$/i.exec(windowsPath);
  if (!m || m[1]!.toLowerCase() !== distribution.toLowerCase()) return null;
  return posix.normalize("/" + m[2]!.replaceAll("\\", "/").replace(/^\/+/, ""));
}

/** The folder as this app's own file operations reach it. */
export function localFolder(place: Place): string {
  return place.distribution ? wslWindowsPath(place.distribution, place.folder) : place.folder;
}

/** wsl.exe's arguments to run `argv` in the distribution, in `cwd` when given. */
export function wslArgs(distribution: string, cwd: string | null, argv: readonly string[]): string[] {
  if (!DISTRIBUTION.test(distribution)) throw new Error(`not a WSL distribution name: ${distribution}`);
  return ["--distribution", distribution, ...(cwd ? ["--cd", cwd] : []), "--exec", ...argv];
}

/** `mise <args>` with the person's login PATH inside the distribution, where install.py puts mise. */
export function miseArgv(args: readonly string[]): string[] {
  return ["bash", "-lc", 'PATH="$HOME/.local/bin:$PATH" exec mise "$@"', "mise", ...args];
}

/** wsl.exe writes its own messages in UTF-16LE unless WSL_UTF8=1; read either. */
export function decodeWslOutput(out: Buffer): string {
  const utf16 = out.length >= 2 && out.length % 2 === 0 && (out[1] === 0 || (out[0] === 0xff && out[1] === 0xfe));
  return (utf16 ? out.toString("utf16le") : out.toString("utf8")).replace(/^\uFEFF/, "");
}

/** The names `wsl.exe --list --quiet` printed. */
export function parseDistributionList(out: Buffer): string[] {
  return decodeWslOutput(out)
    .split(/\r?\n/)
    .map((line) => line.replace(/\0/g, "").trim())
    .filter((line) => DISTRIBUTION.test(line));
}

export type Ran = { readonly code: number | null; readonly stdout: Buffer; readonly stderr: Buffer };

/** Run wsl.exe with `args`, `input` on stdin; never throws (code null: it did not start or timed out). */
export function runWsl(args: readonly string[], options: { input?: string; timeoutMs: number; exe?: WslExe }): Promise<Ran> {
  const [command, ...prefix] = options.exe ?? WSL_EXE;
  return run(command, [...prefix, ...args], { ...options, env: { ...process.env, WSL_UTF8: "1" } });
}

/** Run a program with `input` on stdin and collect both outputs; never throws (code null: it did not start or timed out). */
export function run(command: string, args: readonly string[], options: { input?: string; timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: options.env ?? process.env });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill(), options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
    const done = (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err) });
    };
    child.on("error", () => done(null));
    child.on("close", (code, signal) => done(signal ? null : code));
  });
}

/** The distributions running now. Empty when WSL is stopped, missing, or does not answer in time. */
export async function runningDistributions(exe: WslExe = WSL_EXE): Promise<Set<string>> {
  const ran = await runWsl(["--list", "--running", "--quiet"], { timeoutMs: 10_000, exe });
  return new Set(ran.code === 0 ? parseDistributionList(ran.stdout).map((d) => d.toLowerCase()) : []);
}

/**
 * Asks each socket for `path` with curl and prints one line per socket: absent, refused,
 * no-answer, or `json <base64 of the body>`. Bash, curl and base64 are what install.py needs.
 */
export const ASK_SOCKETS = `p=$1; t=$2; shift 2
for s in "$@"; do
  if [ ! -S "$s" ]; then echo absent; continue; fi
  body=$(set -o pipefail; curl -sf --max-time "$t" --unix-socket "$s" "http://localhost$p" | base64 -w0); c=$?
  case $c in 0) echo "json $body" ;; 7) echo refused ;; *) echo no-answer ;; esac
done`;

/** One answer per socket from ASK_SOCKETS's output; anything unreadable is no answer. */
export function parseSocketAnswers(stdout: string, count: number): Asked[] {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  return Array.from({ length: count }, (_, i): Asked => {
    const line = lines[i] ?? "no-answer";
    if (line === "absent" || line === "refused") return { kind: line };
    if (!line.startsWith("json ")) return { kind: "no-answer" };
    try {
      return { kind: "json", body: JSON.parse(Buffer.from(line.slice(5), "base64").toString("utf8")) };
    } catch {
      return { kind: "no-answer" };
    }
  });
}

/**
 * GET `path` on each socket inside the distribution, with one wsl.exe call. If the call fails
 * (WSL stopped meanwhile), nothing there runs: every socket is absent.
 */
export async function askSocketsInWsl(distribution: string, sockets: readonly string[], path: string, timeoutMs: number, exe: WslExe = WSL_EXE): Promise<Asked[]> {
  if (sockets.length === 0) return [];
  const seconds = String(Math.max(1, Math.ceil(timeoutMs / 1000)));
  const argv = ["bash", "-c", ASK_SOCKETS, "ask-sockets", path, seconds, ...sockets];
  const ran = await runWsl(wslArgs(distribution, null, argv), { timeoutMs: timeoutMs * sockets.length + 10_000, exe });
  if (ran.code !== 0) return sockets.map((): Asked => ({ kind: "absent" }));
  return parseSocketAnswers(ran.stdout.toString("utf8"), sockets.length);
}

/** The TCP ports Windows listens on (as windows.ps1 passes them to install.py); empty when unknown. */
export async function windowsListeningPorts(): Promise<number[]> {
  const script = "[System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | ForEach-Object { $_.Port }";
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000, windowsHide: true }, (error, stdout) => {
      resolve(error ? [] : [...new Set(String(stdout).split(/\s+/).map(Number).filter((p) => Number.isInteger(p) && p > 0 && p < 65536))]);
    });
  });
}
