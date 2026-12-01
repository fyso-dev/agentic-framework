// Claude Code's long-lived token in an environment (D100): CLAUDE_CODE_OAUTH_TOKEN in the
// project's secrets.enc.yaml, set and read with the project's own sops and age key, the way the
// framework sets one secret (agent-remote.sh). The token goes in on stdin and comes out on stdout,
// never in argv; nothing here writes a log. The framework's run-omb.sh and run-dagu.sh hand it to
// the confined services at their next start.
import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { miseCommand, personPath, withoutAppImage } from "../environments/mise.ts";

export const TOKEN_KEY = "CLAUDE_CODE_OAUTH_TOKEN";

/** The project's admin key, as its own tasks name it (mise.toml's `secrets` task). */
const WITH_KEY = 'SOPS_AGE_KEY_FILE="${SOPS_AGE_KEY_FILE:-${MISE_SOPS_AGE_KEY_FILE:-$HOME/.config/mise/age.txt}}"';
const PATH_ARG = `'["${TOKEN_KEY}"]'`;
export const WRITE_TASK: readonly string[] = ["exec", "--", "sh", "-c", `${WITH_KEY} exec sops set --value-stdin secrets.enc.yaml ${PATH_ARG}`];
export const READ_TASK: readonly string[] = ["exec", "--", "sh", "-c", `${WITH_KEY} exec sops decrypt --extract ${PATH_ARG} secrets.enc.yaml`];

const TIMEOUT_MS = 60_000;

/** sops keeps key names in clear text: a top-level `CLAUDE_CODE_OAUTH_TOKEN:` line. */
export function holdsToken(secrets: string): boolean {
  return new RegExp(`^${TOKEN_KEY}:`, "m").test(secrets);
}

/** Whether the project's framework hands the token to its services (D100's run-omb.sh). */
export function passesToken(runOmb: string): boolean {
  return runOmb.includes("claude_token_env");
}

export type ClaudeFiles = {
  /** The project's bots use Claude: its engine answer, or a bot in team.yaml. */
  readonly uses: boolean;
  readonly token: boolean;
  readonly passes: boolean;
  /** Someone ran `claude /login` inside it: its private home holds a login of its own. */
  readonly ownLogin: boolean;
};

const text = (path: string) => readFile(path, "utf8").catch(() => "");

export async function readClaudeFiles(folder: string, engine: string | undefined): Promise<ClaudeFiles> {
  const [team, secrets, runOmb, own] = await Promise.all([
    text(join(folder, "project", "bots", "team.yaml")),
    text(join(folder, "secrets.enc.yaml")),
    text(join(folder, "framework", "scripts", "run-omb.sh")),
    lstat(join(folder, ".data", "confine", "home", ".claude", ".credentials.json")).then((s) => s.isFile(), () => false),
  ]);
  return { uses: engine === "claude" || /\bclaude\b/.test(team), token: holdsToken(secrets), passes: passesToken(runOmb), ownLogin: own };
}

/**
 * What an environment's card says about Claude. Null: nothing to say (it does not use Claude, it
 * has its own login or the token, or it runs where the person's login reaches it as it is).
 * `hostLogin`: this computer's Claude login is a file the sandbox links in. A token that is there
 * but wrong or expired is not detected here: `claude auth status` accepts any token offline.
 */
export function claudeNotice(files: ClaudeFiles, hostLogin: boolean): "not-connected" | "needs-update" | null {
  if (!files.uses) return null;
  if (files.token) return files.passes ? null : "needs-update";
  return hostLogin || files.ownLogin ? null : "not-connected";
}

type Ran = { code: number | null; stdout: string };

async function runMise(folder: string, args: readonly string[], input: string | null): Promise<Ran> {
  // The project's own token (mise reads secrets.enc.yaml), never one the app was started with.
  const { [TOKEN_KEY]: _ignored, ...base } = withoutAppImage(process.env);
  const env = { ...base, PATH: await personPath() };
  const { command, args: argv } = miseCommand(args);
  return new Promise((resolve) => {
    const child = execFile(command, argv, { cwd: folder, env, timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      resolve({ code: error ? (typeof error.code === "number" ? error.code : null) : 0, stdout: String(stdout) });
    });
    child.stdin?.end(input ?? "");
  });
}

export type SecretRunner = (folder: string, args: readonly string[], input: string | null) => Promise<Ran>;
export type GitRunner = (folder: string, args: readonly string[]) => Promise<number | null>;

const git: GitRunner = (folder, args) =>
  new Promise((resolve) => execFile("git", ["-C", folder, ...args], { timeout: TIMEOUT_MS, windowsHide: true }, (error) => resolve(error ? 1 : 0)));

/**
 * Set the token in the project's secrets and commit that one file (configuration lives in git;
 * the project may have no git identity, and then it stays uncommitted). True when it was set.
 */
export async function writeToken(folder: string, token: string, run: SecretRunner = runMise, commit: GitRunner = git): Promise<boolean> {
  const ran = await run(folder, WRITE_TASK, JSON.stringify(token));
  if (ran.code !== 0) return false;
  await commit(folder, ["commit", "-q", "-m", "secrets: Claude Code token for the agents (Fyso desktop app)", "--", "secrets.enc.yaml"]);
  return true;
}

/** The token the project holds, or null. */
export async function readToken(folder: string, run: SecretRunner = runMise): Promise<string | null> {
  const ran = await run(folder, READ_TASK, null);
  const token = ran.stdout.trim();
  return ran.code === 0 && token ? token : null;
}
