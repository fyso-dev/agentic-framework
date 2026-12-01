// `claude setup-token` driven from the app (D100). It prints a long-lived (one year) OAuth token
// after the person approves access in the browser, and saves it nowhere. It needs a terminal:
// with a pipe for stdin it cannot take a pasted code, so it runs under script(1), which gives it
// a pseudo-terminal on macOS and Linux without a native module. The terminal is made wide so Ink
// never wraps the token. Its output stays in memory and is never logged.
import { spawn as nodeSpawn } from "node:child_process";

export type SetupTokenRun = {
  /** Text for the program's input (a code the browser showed), as if typed. */
  readonly write: (text: string) => void;
  readonly kill: () => void;
  readonly exited: Promise<number | null>;
};

export type SetupTokenSpawn = (
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; onOutput: (chunk: string) => void },
) => SetupTokenRun;

/** macOS: script(1) fed through a plain pipe; its exit status is the pipeline's. */
export const DARWIN_PIPE = 'cat | { /usr/bin/script -q /dev/null /bin/sh -c "$1"; s=$?; pkill -P $$ -x cat; exit $s; }';

/** Wide enough for the token on one line (about 110 characters). */
const COLUMNS = 400;

/**
 * script(1) with the claude CLI inside: util-linux takes one shell line (`-c`), BSD script the
 * command and its arguments. The CLI's path travels in FYSO_CLAUDE, never inside the line.
 */
export function setupTokenCommand(platform: NodeJS.Platform, claude: string, env: NodeJS.ProcessEnv): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  const line = `stty cols ${COLUMNS} rows 40 2>/dev/null; exec "$FYSO_CLAUDE" setup-token`;
  // The person's own token must not answer for them; SHELL is what util-linux script runs `-c` with.
  const { CLAUDE_CODE_OAUTH_TOKEN: _ignored, ...rest } = env;
  const childEnv = { ...rest, FYSO_CLAUDE: claude, SHELL: "/bin/sh", TERM: "xterm-256color", COLUMNS: String(COLUMNS) };
  // macOS's script stops when its input is a socket (Node's pipes are socket pairs: "tcgetattr/ioctl:
  // Operation not supported on socket"); a plain pipe it accepts, so cat hands the input over. When
  // script ends, cat would keep waiting for input and hold the pipeline open: it is stopped then.
  if (platform === "darwin") return { command: "/bin/sh", args: ["-c", DARWIN_PIPE, "sh", line], env: childEnv };
  return { command: "script", args: ["-q", "-e", "-c", line, "/dev/null"], env: childEnv };
}

/** Terminal control out: colours, cursor moves, OSC links (their visible text stays). */
export function stripTerminal(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "")
    .replace(/\r/g, "\n");
}

const TOKEN = /sk-ant-oat\d+-[A-Za-z0-9_-]{20,}/;
/** The sign-in page it opens; shown again when the browser did not open. */
const URL = /https:\/\/[a-z0-9.-]+\/oauth\/authorize\?[^\s\x07\x1b"'<>]+/;

export type SetupTokenOutput = { readonly url: string | null; readonly token: string | null; readonly asksCode: boolean };

/** What the output so far says: the sign-in URL, the token once printed, a prompt for a code. */
export function readOutput(raw: string): SetupTokenOutput {
  const url = URL.exec(raw)?.[0] ?? null;
  const text = stripTerminal(raw);
  return { url, token: TOKEN.exec(text)?.[0] ?? null, asksCode: /paste code/i.test(text) };
}

/** What a token pasted by hand must look like (any `sk-ant-…` OAuth token, one line). */
export function validToken(token: string): boolean {
  return /^sk-ant-[a-z]+\d*-[A-Za-z0-9_-]{20,}$/.test(token);
}

export const spawnSetupToken: SetupTokenSpawn = (command, args, { env, onOutput }) => {
  const child = nodeSpawn(command, [...args], { env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  child.stdout.setEncoding("utf8").on("data", onOutput);
  child.stderr.setEncoding("utf8").on("data", onOutput);
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null));
    child.on("exit", (code) => resolve(code));
  });
  return {
    write: (text) => void child.stdin.write(text),
    kill: () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {
        // already gone
      }
    },
    exited,
  };
};
