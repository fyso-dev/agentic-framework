// Run installer/qt/runtime/install.py the way the Windows adapter does: `--watch-stdin`, one
// JSON request line, stdin kept open (through wsl.exe on Windows, like windows.ps1). Closing stdin cancels: install.py stops its own work.
// Every output line goes to the create log; the lines that mean something become events.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import { parseLine, type InstallEvent } from "./events.ts";

export type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export type InstallRun = {
  /** Close install.py's stdin; it stops its work and exits 130. */
  readonly cancel: () => void;
  /** The exit code (null when killed by a signal; -1 when it never started). */
  readonly exited: Promise<number | null>;
};

export type InstallOptions = {
  /** python3 and [install.py, --watch-stdin], or wsl.exe and the same inside a distribution. */
  readonly command: string;
  readonly args: readonly string[];
  /** From requestLine(): the only place the password goes. */
  readonly request: string;
  readonly env: NodeJS.ProcessEnv;
  readonly log: string;
  readonly onEvent: (event: InstallEvent) => void;
  /** Every line meant for people (not JSON), for the window's details. */
  readonly onLine?: (line: string) => void;
  readonly spawn?: Spawn;
};

export async function runInstall(options: InstallOptions): Promise<InstallRun> {
  await mkdir(dirname(options.log), { recursive: true, mode: 0o700 });
  const log = await open(options.log, "a", 0o600);
  const spawn = options.spawn ?? nodeSpawn;
  const child = spawn(options.command, [...options.args], { env: options.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let written: Promise<unknown> = Promise.resolve();
  const line = (text: string) => {
    written = written.then(() => log.write(text + "\n"));
    const event = parseLine(text);
    if (event) options.onEvent(event);
    if (!text.startsWith("{")) options.onLine?.(text); // JSON is events or Dagu's machine log
  };
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = "";
    stream?.setEncoding("utf8");
    stream?.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const l of lines) if (l.trim()) line(l);
    });
    stream?.on("end", () => {
      if (buffer.trim()) line(buffer);
      buffer = "";
    });
  }
  // EPIPE when install.py has already exited: nothing left to cancel.
  child.stdin?.on("error", () => {});
  child.stdin?.write(options.request);
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", (code) => resolve(code));
  }).then(async (code) => {
    await written;
    await log.close();
    return code;
  });
  return { cancel: () => child.stdin?.end(), exited };
}
