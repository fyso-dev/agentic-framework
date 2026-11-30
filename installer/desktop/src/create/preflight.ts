// What this machine lacks before an install can work, checked before anything is created.
// A generated project runs OpenMausBot and Dagu confined (docs/confinement.md): on Linux that
// needs bubblewrap, socat (sandbox-runtime's own dependency check) and user namespaces, which
// stock Ubuntu 24.04 restricts. Without them the install fails late, at `up`, after creating
// the project; the confine check there does not notice the user-namespace restriction at all.
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { withoutAppImage } from "../environments/mise.ts";

export type Missing = "python3" | "git" | "bwrap" | "socat" | "userns";

export type HostFacts = {
  /** Which of the tools the install needs before its own checks run are on PATH. */
  readonly tools: ReadonlySet<string>;
  /** Whether bubblewrap can create a user namespace; null when bwrap is missing. */
  readonly userNamespaces: boolean | null;
};

export function missingPrerequisites(platform: NodeJS.Platform, facts: HostFacts): Missing[] {
  const missing: Missing[] = [];
  if (!facts.tools.has("python3")) missing.push("python3");
  // The install workflow commits the new project; Ubuntu's desktop image does not ship git.
  if (!facts.tools.has("git")) missing.push("git");
  if (platform !== "linux") return missing; // macOS confines with its built-in Seatbelt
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

/** The same operation that fails under the restriction: bwrap mapping the user into a namespace. */
function bwrapUserNamespace(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "true"], { timeout: 5000, env: { ...withoutAppImage(process.env), PATH: path } }, (error) =>
      resolve(error === null),
    );
  });
}

export async function hostFacts(path: string): Promise<HostFacts> {
  const names = ["python3", "git", "bwrap", "socat"];
  const found = await Promise.all(names.map((tool) => onPath(tool, path)));
  const tools = new Set(names.filter((_, i) => found[i]));
  return { tools, userNamespaces: tools.has("bwrap") ? await bwrapUserNamespace(path) : null };
}
