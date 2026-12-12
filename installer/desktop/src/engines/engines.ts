// Which AI engines this computer can give its environments (D100). Since D103 environments run
// unconfined by default (../create/confinement.ts) and reach the person's own login however it
// is kept. When confined, they see an
// engine's login only through its credential file, linked into their private home
// (template/framework/scripts/confine.cjs, ENGINES), so a file is what counts. Claude Code on
// macOS keeps its login in the Keychain instead: signed in here, unusable there, unless the
// environments hold the long-lived token "Conectar Claude" gets. Pi comes with each environment
// (the project's mise installs it); Claude Code and Codex are the person's own installs.
import { execFile } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { environmentsConfined } from "../create/confinement.ts";
import type { Engine } from "../create/request.ts";

export type EngineState =
  /** Its environments can use it. */
  | "ready"
  /** Not signed in. */
  | "signed-out"
  /** macOS: Claude Code is signed in with a Keychain login the environments cannot reach. */
  | "keychain"
  /** Its command is not installed. */
  | "missing";

export type EngineStates = Readonly<Record<Engine, EngineState>>;

export type HostEngineFacts = {
  readonly claude: { readonly installed: boolean; readonly credentialFile: boolean; readonly signedIn: boolean };
  readonly codex: { readonly installed: boolean; readonly credentialFile: boolean };
  readonly pi: { readonly credentialFile: boolean };
  /** An environment of this app holds the token, or one was just got: new ones get it too. */
  readonly sharedToken: boolean;
};

/**
 * The decision, from facts. Unconfined environments (the default, and always on native Windows)
 * reach the person's own Claude login however it is kept.
 */
export function engineStates(facts: HostEngineFacts, platform: NodeJS.Platform, confined: boolean = environmentsConfined(platform)): EngineStates {
  const c = facts.claude;
  const claude: EngineState = !c.installed
    ? "missing"
    : c.credentialFile || facts.sharedToken || (!confined && c.signedIn)
      ? "ready"
      : c.signedIn
        ? "keychain"
        : "signed-out";
  const codex: EngineState = !facts.codex.installed ? "missing" : facts.codex.credentialFile ? "ready" : "signed-out";
  return { claude, codex, pi: facts.pi.credentialFile ? "ready" : "signed-out" };
}

/** Whether "Conectar Claude" (a token for every environment) is what this computer needs. */
export function canConnectClaude(state: EngineState, platform: NodeJS.Platform, confined: boolean = environmentsConfined(platform)): boolean {
  return confined && (state === "keychain" || state === "signed-out");
}

/** Where each engine keeps its login file, as confine.cjs finds it. */
export function credentialFiles(env: NodeJS.ProcessEnv, home: string = homedir()): Readonly<Record<Engine, string>> {
  return {
    claude: join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), ".credentials.json"),
    codex: join(env.CODEX_HOME || join(home, ".codex"), "auth.json"),
    pi: join(env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent"), "auth.json"),
  };
}

const isFile = (path: string) => stat(path).then((s) => s.isFile(), () => false);

/** The first executable `name` on `path`, or null. */
export async function findOnPath(name: string, path: string, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const names = platform === "win32" ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of path.split(platform === "win32" ? ";" : delimiter).filter(Boolean)) {
    for (const file of names) {
      const full = join(dir, file);
      if (await access(full, constants.X_OK).then(() => isFile(full), () => false)) return full;
    }
  }
  return null;
}

/** `claude auth status` exits 0 when signed in, with the person's own login (no token of ours). */
function signedIn(claude: string, path: string): Promise<boolean> {
  const { CLAUDE_CODE_OAUTH_TOKEN: _ignored, ...env } = process.env;
  return new Promise((resolve) => execFile(claude, ["auth", "status"], { timeout: 20_000, env: { ...env, PATH: path }, windowsHide: true }, (error) => resolve(error === null)));
}

export async function hostEngineFacts(path: string, sharedToken: boolean, env: NodeJS.ProcessEnv = process.env): Promise<HostEngineFacts> {
  const files = credentialFiles(env);
  const [claude, codex, claudeFile, codexFile, piFile] = await Promise.all([
    findOnPath("claude", path),
    findOnPath("codex", path),
    isFile(files.claude),
    isFile(files.codex),
    isFile(files.pi),
  ]);
  return {
    claude: { installed: claude !== null, credentialFile: claudeFile, signedIn: claude !== null && (await signedIn(claude, path)) },
    codex: { installed: codex !== null, credentialFile: codexFile },
    pi: { credentialFile: piFile },
    sharedToken,
  };
}
