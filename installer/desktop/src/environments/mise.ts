// Start and stop stay the project's own `mise run up|down` (ADR 0005). Output goes to the
// project's .data/logs/desktop.log, never to the app.
import { execFile, spawn } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, win32 } from "node:path";
import { promisify } from "node:util";
import { miseArgv, wslArgs, WSL_EXE, type Place } from "./wsl.ts";

const run = promisify(execFile);

let loginPath: Promise<string> | null = null;
let nativeMise: string | undefined;

export function configureNativeMise(script: string): void {
  nativeMise = script;
}

/** How `mise <args>` starts on this machine: through the native Windows wrapper when one is configured. */
export function miseCommand(args: readonly string[]): { command: string; args: string[] } {
  return nativeMise
    ? { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", nativeMise, ...args] }
    : { command: "mise", args: [...args] };
}

/**
 * The environment without what the AppImage launcher adds: its mount on PATH and
 * LD_LIBRARY_PATH (and two desktop variables) plus its own markers. Everything the app starts,
 * including stacks that outlive it, must not load libraries from a mount that goes away on quit.
 */
export function withoutAppImage(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const mount = env.APPDIR;
  if (!env.APPIMAGE || !mount) return env;
  const out = { ...env };
  for (const key of ["APPDIR", "APPIMAGE", "ARGV0", "OWD"]) delete out[key];
  for (const key of ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "GSETTINGS_SCHEMA_DIR"]) {
    const kept = (out[key] ?? "").split(delimiter).filter((dir) => dir && dir !== mount && !dir.startsWith(`${mount}/`));
    if (kept.length) out[key] = kept.join(delimiter);
    else delete out[key];
  }
  return out;
}

// Explorer can launch Desktop before the user installs a CLI. Read the current
// Windows settings on each check without running the user's shell profile.
async function persistedWindowsPath(env: NodeJS.ProcessEnv): Promise<string> {
  const system = env.SystemRoot || env.SYSTEMROOT;
  if (!system) return "";
  const powershell = win32.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$dirs = foreach ($scope in 'Machine','User') { [Environment]::GetEnvironmentVariable('Path', $scope) }",
    "[Console]::Write([Environment]::ExpandEnvironmentVariables(($dirs -join ';')))",
  ].join("; ");
  return (await run(powershell, ["-NoProfile", "-NonInteractive", "-Command", script],
    { env, timeout: 5000, windowsHide: true })).stdout;
}

async function windowsPath(env: NodeJS.ProcessEnv, read: typeof persistedWindowsPath): Promise<string> {
  const home = env.USERPROFILE || homedir();
  const roaming = env.APPDATA || win32.join(home, "AppData", "Roaming");
  const local = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
  const dirs = [
    env.PATH || env.Path || "", await read(env).catch(() => ""),
    win32.join(home, ".local", "bin"), win32.join(home, ".claude", "local"),
    win32.join(home, ".codex", "bin"), win32.join(roaming, "npm"),
    win32.join(local, "Microsoft", "WinGet", "Links"), win32.join(local, "Microsoft", "WindowsApps"),
  ];
  const unique = new Map<string, string>();
  for (const entry of dirs.join(";").split(";")) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!win32.isAbsolute(dir)) continue;
    const key = win32.normalize(dir).toLowerCase();
    if (!unique.has(key)) unique.set(key, dir);
  }
  return [...unique.values()].join(";");
}

/**
 * The person's login-shell PATH. An app started from a desktop launcher gets a minimal PATH
 * that lacks mise (the Swift app does the same). ~/.local/bin is where mise installs itself.
 */
export function personPath(appEnv: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform,
  read = persistedWindowsPath): Promise<string> {
  if (platform === "win32") return windowsPath(appEnv, read);
  const env = withoutAppImage(appEnv);
  loginPath ??= (async () => {
    const fallback = env.PATH ?? "/usr/bin:/bin";
    let shellPath = "";
    try {
      // macOS's own default shell, as the macOS installer assumes.
      const shell = env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
      shellPath = (await run(shell, ["-lc", 'printf %s "$PATH"'], { timeout: 10_000, env })).stdout.trim();
    } catch {
      // keep the app's own PATH
    }
    return [join(homedir(), ".local", "bin"), shellPath || fallback, fallback].join(delimiter);
  })();
  return loginPath;
}

export type MiseTask = "up" | "down" | "doctor" | "connect";

/** What each task runs. `connect` reruns the extensions' connection hooks (idempotent). */
const TASKS: Record<MiseTask, readonly string[]> = {
  up: ["run", "up"],
  down: ["run", "down"],
  doctor: ["run", "doctor"],
  connect: ["exec", "--", "framework/scripts/connect-extensions.sh"],
};

export type MiseRun = {
  /** Stop it and everything it started (its own process group). */
  readonly cancel: () => void;
  /** The exit code; 127 when mise is missing. */
  readonly exited: Promise<number>;
};

/**
 * Run `mise <args>` in the project folder with its output appended to `log` (a path this app
 * writes). In a WSL distribution it runs there through wsl.exe; closing wsl.exe ends it.
 */
export async function spawnMise(place: Place, args: readonly string[], log: string): Promise<MiseRun> {
  await mkdir(dirname(log), { recursive: true, mode: 0o700 });
  const handle = await open(log, "a", 0o600);
  await handle.write(`\n[${new Date().toISOString()}] $ mise ${args.join(" ")}\n`);
  const stdio = ["ignore", handle.fd, handle.fd] as const;
  const [wsl, ...prefix] = WSL_EXE;
  const local = miseCommand(args);
  // Natively on Windows the output comes through pipes, not the log file's handle: libuv gives a
  // child a console without a window (CREATE_NO_WINDOW) only when no handle of ours is inherited,
  // and this app has no console, so the task would get a console of its own, which Windows shows.
  const piped = nativeMise !== undefined && !place.distribution;
  const child = place.distribution
    ? spawn(wsl, [...prefix, ...wslArgs(place.distribution, place.folder, miseArgv(args))], { stdio: [...stdio], windowsHide: true })
    : spawn(local.command, local.args, {
        cwd: place.folder,
        env: { ...withoutAppImage(process.env), PATH: await personPath() },
        stdio: piped ? ["ignore", "pipe", "pipe"] : [...stdio],
        detached: !nativeMise,
        windowsHide: true,
      });
  let written: Promise<unknown> = Promise.resolve();
  for (const out of [child.stdout, child.stderr]) out?.on("data", (chunk: Buffer) => (written = written.then(() => handle.write(chunk)).catch(() => {})));
  const exited = new Promise<number>((resolve) => {
    child.on("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ENOENT" ? 127 : 1));
    child.on("exit", (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  }).then(async (code) => {
    // The stack `up` started may hold the pipes' other ends for as long as it runs.
    child.stdout?.destroy();
    child.stderr?.destroy();
    await written;
    await handle.write(`[${new Date().toISOString()}] mise ${args[0] ?? ""}: exit ${code}\n`);
    await handle.close();
    return code;
  });
  const cancel = () => {
    try {
      if (place.distribution || nativeMise) child.kill();
      else if (child.pid) process.kill(-child.pid, "SIGTERM");
    } catch {
      // already gone
    }
  };
  return { cancel, exited };
}

/** Run a project task in the folder; resolves to its exit code (127: mise missing). */
export async function runMiseTask(place: Place, task: MiseTask, log: string): Promise<number> {
  // Native Windows has no Bash: the hooks' Node runner (connect-extensions.sh's own body).
  const args = task === "connect" && nativeMise && !place.distribution ? ["exec", "--", "node", "framework/scripts/connect-extensions.cjs"] : TASKS[task];
  return (await spawnMise(place, args, log)).exited;
}
