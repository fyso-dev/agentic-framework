// Send one JSON request line to the installer. The Unix installer watches stdin for cancellation.
// PowerShell closes stdin before starting native tools and checks a file between stages.
// Every output line goes to the create log; the lines that mean something become events.
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { parseLine, type InstallEvent } from "./events.ts";

export type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export type InstallRun = {
  /** Request that the installer stop. */
  readonly cancel: () => void;
  /** The exit code (null when killed by a signal; -1 when it never started). */
  readonly exited: Promise<number | null>;
};

export type InstallOptions = {
  /** The installer entry point and arguments. */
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
  readonly nativeWindows?: boolean;
};

/** Call `line` with every non-blank line of `stream` (LF or CRLF), the last one at its end too. */
export function readLines(stream: NodeJS.ReadableStream | null | undefined, line: (text: string) => void): void {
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

export async function runInstall(options: InstallOptions): Promise<InstallRun> {
  await mkdir(dirname(options.log), { recursive: true, mode: 0o700 });
  const log = await open(options.log, "a", 0o600);
  const spawn = options.spawn ?? nodeSpawn;
  const flag = options.nativeWindows ? `${options.log}.cancel` : null;
  const args = flag ? [...options.args, "-CancelFile", flag] : [...options.args];
  let child: ChildProcess;
  try {
    child = spawn(options.command, args, { env: options.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  } catch (error) {
    await log.close();
    throw error;
  }
  let written: Promise<unknown> = Promise.resolve();
  let nativeResult = false;
  let checkNativeExit = () => {};
  const line = (text: string) => {
    written = written.then(() => log.write(text + "\n"));
    const event = parseLine(text);
    if (event) options.onEvent(event);
    if (!text.startsWith("{")) options.onLine?.(text); // JSON is events or Dagu's machine log
    if (flag && event?.kind === "result") {
      nativeResult = true;
      checkNativeExit();
    }
  };
  for (const stream of [child.stdout, child.stderr]) readLines(stream, line);
  // EPIPE when install.py has already exited: nothing left to cancel.
  child.stdin?.on("error", () => {});
  if (flag) child.stdin?.end(options.request);
  else child.stdin?.write(options.request);
  let finished = false;
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", (code) => resolve(code));
    if (flag) {
      let exitCode: number | null | undefined;
      // A detached Windows supervisor can inherit the pipes. The installer
      // has finished once it reports its final result and the parent exits.
      checkNativeExit = () => {
        if (!nativeResult || exitCode === undefined) return;
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve(exitCode);
      };
      child.on("exit", (code) => {
        exitCode = code;
        checkNativeExit();
      });
    }
  }).then(async (code) => {
    finished = true;
    await written;
    await log.close();
    if (flag) await rm(flag, { force: true }).catch(() => {});
    return code;
  });
  return {
    cancel: () => {
      if (finished) return;
      if (flag) {
        try {
          writeFileSync(flag, "", { mode: 0o600 });
        } catch (error) {
          console.error("create cancellation:", error);
        }
      } else child.stdin?.end();
    },
    exited,
  };
}
