// What this machine lacks before an install can work, checked before anything is created.
// A generated project runs OpenMausBot and Dagu confined (docs/confinement.md):
// - Linux: bubblewrap, socat (sandbox-runtime's own dependency check) and user namespaces,
//   which stock Ubuntu 24.04 restricts. Without them the install fails late, at `up`, after
//   creating the project; the confine check there does not notice the user-namespace restriction.
// - macOS: Seatbelt is built in. Apple's Command Line Tools bring git and the python3 install.py
//   runs on; without them /usr/bin/git and /usr/bin/python3 are stubs that only offer to install
//   them, so being on PATH proves nothing (the macOS installer checks `xcode-select -p` too).
// - Windows (native, the default for a local environment, docs/windows-native.md): Windows 11,
//   room on the disk, the internet (the first install downloads its tools and builds the web
//   login) and a free port block. Nothing to install by hand; agents run without an OS sandbox.
// - Windows with WSL2 (environments created before native; no longer for new ones): installer/qt/runtime/windows.ps1 -Mode Check is the Qt
//   wizard's check: the distribution exists, runs WSL2, has a non-root user and python3. Then
//   the Linux checks above run inside the distribution, where the environment is confined.
import { execFile } from "node:child_process";
import { access, constants, statfs } from "node:fs/promises";
import { get } from "node:https";
import { release } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { withoutAppImage } from "../environments/mise.ts";
import { runWsl, wslArgs, WSL_EXE, type WslExe } from "../environments/wsl.ts";

export type Missing = "python3" | "git" | "bwrap" | "socat" | "userns" | "clt" | "wsl" | "windows11" | "disk" | "internet" | "ports";

/** Which system's instructions the window shows next to what is missing; `windows`: native Windows. */
export type PrerequisitesFix = "linux" | "darwin" | "win32" | "windows";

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

export function missingPrerequisites(platform: NodeJS.Platform, facts: HostFacts): Missing[] {
  if (platform === "win32" && facts.wsl !== true) return ["wsl"];
  const missing: Missing[] = [];
  if (platform === "darwin" && facts.commandLineTools !== true) missing.push("clt");
  if (!facts.tools.has("python3")) missing.push("python3");
  // The install workflow commits the new project; Ubuntu's desktop image does not ship git.
  if (!facts.tools.has("git")) missing.push("git");
  if (platform === "darwin") return missing;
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

/** This system's check; `resources` is the staged installer folder (windows.ps1 lives there). */
export function hostFactsFor(platform: NodeJS.Platform, options: { resources: string; distribution: string; lang: "es" | "en" }): (path: string) => Promise<HostFacts> {
  if (platform === "darwin") return macHostFacts;
  if (platform === "win32") return windowsHostFacts(join(options.resources, "windows.ps1"), options.distribution, options.lang);
  return hostFacts;
}

/** What native Windows needs before an install starts. */
export type NativeFacts = {
  /** The Windows build number (Windows 11 is 22000 and later; the owner's scripts check the same). */
  readonly build: number;
  /** The least free space among the drives the install writes to, in bytes; null when unknown. */
  readonly freeBytes: number | null;
  readonly internet: boolean;
};

/**
 * Tools, project dependencies and the web login's build, with room to spare: the x64 runner used
 * about 1.8 GB (portable tools 334 MB, mise's installs 1.4 GB, the project 44 MB) plus build caches.
 */
export const NATIVE_MIN_FREE_BYTES = 10 * 1024 ** 3;

export function missingNative(facts: NativeFacts): Missing[] {
  const missing: Missing[] = [];
  if (facts.build < 22000) missing.push("windows11");
  if (facts.freeBytes !== null && facts.freeBytes < NATIVE_MIN_FREE_BYTES) missing.push("disk");
  if (!facts.internet) missing.push("internet");
  return missing;
}

/** The build of `os.release()` ("10.0.22631" is build 22631). */
export function windowsBuild(osRelease: string): number {
  return Number(osRelease.split(".")[2]) || 0;
}

/** Whether GitHub answers over HTTPS (any status), where the tools come from. */
export function reachesInternet(url = "https://github.com", timeoutMs = 10_000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => resolve(false));
  });
}

/** Free bytes where `path` (or its nearest existing parent) lives; null when it cannot be read. */
async function freeAt(path: string): Promise<number | null> {
  for (let p = path; ; p = dirname(p)) {
    try {
      const s = await statfs(p);
      return s.bavail * s.bsize;
    } catch {
      if (dirname(p) === p) return null;
    }
  }
}

/** Native Windows: the build, the free space where the project and the tools go, the internet. */
export async function nativeHostFacts(folder: string, env: NodeJS.ProcessEnv = process.env): Promise<NativeFacts> {
  const places = [folder, env.LOCALAPPDATA ?? folder];
  const [free, internet] = await Promise.all([Promise.all(places.map(freeAt)), reachesInternet()]);
  const known = free.filter((f): f is number => f !== null);
  return { build: windowsBuild(release()), freeBytes: known.length ? Math.min(...known) : null, internet };
}
