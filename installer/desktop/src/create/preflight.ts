// What this machine lacks before an install can work, checked before anything is created.
// Every system needs python3 and git (macOS: through Apple's Command Line Tools). When
// environments run OpenMausBot and Dagu confined (docs/confinement.md; off since D101, see
// confinement.ts), the sandbox's prerequisites too:
// - Linux: bubblewrap, socat (sandbox-runtime's own dependency check) and user namespaces,
//   which stock Ubuntu 24.04 restricts. Without them the install fails late, at `up`, after
//   creating the project; the confine check there does not notice the user-namespace restriction.
// - macOS: Seatbelt is built in. Apple's Command Line Tools bring git and the python3 install.py
//   runs on; without them /usr/bin/git and /usr/bin/python3 are stubs that only offer to install
//   them, so being on PATH proves nothing (the macOS installer checks `xcode-select -p` too).
// - Windows: everything runs in WSL2. installer/qt/runtime/windows.ps1 -Mode Check is the Qt
//   wizard's check: the distribution exists, runs WSL2, has a non-root user and python3. Then
//   the Linux checks above run inside the distribution, where the environment is confined.
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { withoutAppImage } from "../environments/mise.ts";
import { runWsl, wslArgs, WSL_EXE, type WslExe } from "../environments/wsl.ts";
import { environmentsConfined } from "./confinement.ts";

export type Missing = "python3" | "git" | "bwrap" | "socat" | "userns" | "clt" | "wsl";

/** Which system's instructions the window shows next to what is missing. */
export type PrerequisitesFix = "linux" | "darwin" | "win32";

export type HostFacts = {
  /** Which of the tools the install needs before its own checks run are on PATH. */
  readonly tools: ReadonlySet<string>;
  /** Whether bubblewrap can create a user namespace; null when bwrap is missing or not Linux. */
  readonly userNamespaces: boolean | null;
  /** macOS: whether Apple's Command Line Tools are installed; null elsewhere. */
  readonly commandLineTools?: boolean | null;
  /** Windows: whether the WSL2 distribution is ready for an install; null elsewhere. */
  readonly wsl?: boolean | null;
};

export function prerequisitesFix(platform: NodeJS.Platform): PrerequisitesFix {
  return platform === "darwin" || platform === "win32" ? platform : "linux";
}

/** `confined`: whether new environments run sandboxed, so the sandbox's prerequisites count. */
export function missingPrerequisites(platform: NodeJS.Platform, facts: HostFacts, confined: boolean = environmentsConfined(platform)): Missing[] {
  if (platform === "win32" && facts.wsl !== true) return ["wsl"];
  const missing: Missing[] = [];
  if (platform === "darwin" && facts.commandLineTools !== true) missing.push("clt");
  if (!facts.tools.has("python3")) missing.push("python3");
  // The install workflow commits the new project; Ubuntu's desktop image does not ship git.
  if (!facts.tools.has("git")) missing.push("git");
  if (platform === "darwin" || !confined) return missing;
  if (!facts.tools.has("bwrap")) missing.push("bwrap");
  if (!facts.tools.has("socat")) missing.push("socat");
  if (facts.userNamespaces === false) missing.push("userns");
  return missing;
}

async function onPath(tool: string, path: string): Promise<boolean> {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    try {
      await access(join(dir, tool), constants.X_OK);
      return true;
    } catch {
      // next
    }
  }
  return false;
}

/** Whether `command` exits 0 (within 30 s: WSL may have to start the distribution). */
function succeeds(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(command, [...args], { timeout: 30_000, env, windowsHide: true }, (error) => resolve(error === null));
  });
}

async function tools(path: string, names: readonly string[]): Promise<Set<string>> {
  const found = await Promise.all(names.map((tool) => onPath(tool, path)));
  return new Set(names.filter((_, i) => found[i]));
}

/** Linux: the tools on PATH, and bwrap mapping the user into a namespace (what fails under the restriction). */
export async function hostFacts(path: string): Promise<HostFacts> {
  const found = await tools(path, ["python3", "git", "bwrap", "socat"]);
  const env = { ...withoutAppImage(process.env), PATH: path };
  return { tools: found, userNamespaces: found.has("bwrap") ? await succeeds("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "true"], env) : null };
}

/** macOS: the tools on PATH, and whether `xcode-select -p` names an installed developer folder. */
export async function macHostFacts(path: string): Promise<HostFacts> {
  const env = { ...process.env, PATH: path };
  const [found, commandLineTools] = await Promise.all([tools(path, ["python3", "git"]), succeeds("/usr/bin/xcode-select", ["-p"], env)]);
  return { tools: found, userNamespaces: null, commandLineTools };
}

/**
 * macOS: Apple's own installer of the Command Line Tools. It opens Apple's dialog and returns at
 * once (non-zero when the tools are there or an install is already under way): the dialog does
 * the work, and the preflight checks again afterwards.
 */
export const CLT_INSTALL = { command: "/usr/bin/xcode-select", args: ["--install"] } as const;

export type Run = (command: string, args: readonly string[]) => Promise<unknown>;

const runQuietly: Run = (command, args) =>
  new Promise((resolve) => execFile(command, [...args], { timeout: 30_000 }, (error) => resolve(error)));

export async function openCommandLineToolsInstaller(run: Run = runQuietly): Promise<void> {
  await run(CLT_INSTALL.command, CLT_INSTALL.args);
}

/** What INSIDE_WSL prints: one line per tool found, then `userns` when bwrap could create a user namespace. */
export const INSIDE_WSL = `for t in python3 git bwrap socat; do command -v "$t" >/dev/null && echo "$t"; done
command -v bwrap >/dev/null && bwrap --unshare-user --ro-bind / / true 2>/dev/null && echo userns`;

export function parseInsideWsl(stdout: string): Pick<HostFacts, "tools" | "userNamespaces"> {
  const lines = new Set(stdout.split(/\r?\n/).map((l) => l.trim()));
  const tools = new Set(["python3", "git", "bwrap", "socat"].filter((t) => lines.has(t)));
  return { tools, userNamespaces: tools.has("bwrap") ? lines.has("userns") : null };
}

/**
 * Windows: windows.ps1 -Mode Check for the distribution (it never changes anything), then the
 * Linux checks inside it, in the distribution's own login shell.
 */
export function windowsHostFacts(script: string, distribution: string, lang: "es" | "en", exe: WslExe = WSL_EXE): () => Promise<HostFacts> {
  return async () => {
    const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Mode", "Check", "-Distribution", distribution, "-Language", lang];
    if (!(await succeeds("powershell.exe", args, process.env))) return { tools: new Set(), userNamespaces: null, wsl: false };
    const inside = await runWsl(wslArgs(distribution, null, ["bash", "-lc", INSIDE_WSL]), { timeoutMs: 60_000, exe });
    return { ...parseInsideWsl(inside.stdout.toString("utf8")), wsl: true };
  };
}

/** Native Windows prerequisites are checked by the PowerShell installer. */
export function hostFactsFor(platform: NodeJS.Platform): ((path: string) => Promise<HostFacts>) | null {
  if (platform === "win32") return null;
  return platform === "darwin" ? macHostFacts : hostFacts;
}
