// Creating an environment on Windows without WSL (D99, ADR 0005): the framework owner's scripts
// in installer/windows, then the project's own tasks, one after the other, each in a hidden
// process. It speaks the same events as install.py (events.ts), so the creator, its pending
// record and the window treat both the same:
//
//   target ─▶ tool_bootstrap ─▶ generate ─▶ web_auth ─▶ registered ─▶ start ─▶ doctor
//   (chosen   Install-Fyso-     New-Fyso-    Install-Fyso-             mise run  mise run
//    here)    NativeTools       NativeProject NativeRuntime            up        doctor
//
// `registered` comes once the runtime is installed, so a failed start or check can be resumed
// (the creator's resume runs up and doctor). The panel password reaches the project only
// through FYSO_INITIAL_PASSWORD_FILE (setup-windows.cjs reads its first line), a file in the
// app's own data folder removed as soon as the runtime installer exits.
import { spawn as nodeSpawn } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { killTree, nativeEnv, nativeMiseArgs, nativeScript, parseToolPaths, powershellArgs, systemFirst, type NativeTools } from "../environments/windows-native.ts";
import type { InstallEvent, Target } from "./events.ts";
import type { InstallRun, Spawn } from "./installer.ts";
import type { CreateForm } from "./request.ts";

/** The published template as Git reads it; the native generator takes a URL or a local folder. */
export const PUBLISHED_TEMPLATE = "https://github.com/fyso-dev/agentic-framework.git";

/**
 * The template revision native Windows environments are generated from (D99, ADR 0005). The native
 * Windows files are not on main until PR #135 merges, and its scripts needed fixes found on x64,
 * Fyso Business ones included (PR #137), so this is the commit of #137 that carries them; once both are on main, set
 * `ref` to "main" and nothing else changes. A rebase of that branch drops the commit: then pin
 * its new one.
 */
export const NATIVE_TEMPLATE: TemplatePin = { source: PUBLISHED_TEMPLATE, ref: "f0ade27a73aefb4e83293a2cd0457a2e710028b3" };

/** The pin, or FYSO_SOURCE and FYSO_REF (the Qt wizard's development overrides) when set. */
export function nativeTemplate(env: NodeJS.ProcessEnv): TemplatePin & { readonly dev: boolean } {
  const source = env.FYSO_SOURCE?.trim();
  if (!source) return { ...NATIVE_TEMPLATE, dev: false };
  return { source: templateUrl(source), ref: env.FYSO_REF?.trim() || null, dev: true };
}

/** The guide to the native runtime at the pinned revision (what agents can reach there). */
export function nativeDocsUrl(pin: TemplatePin = NATIVE_TEMPLATE): string {
  return `https://github.com/fyso-dev/agentic-framework/blob/${pin.ref ?? "main"}/docs/windows-native.md`;
}

/** `gh:owner/repo` (install.py's spelling) as the Git URL the native generator needs. */
export function templateUrl(source: string): string {
  const gh = /^gh:([\w.-]+\/[\w.-]+)$/.exec(source);
  return gh ? `https://github.com/${gh[1]}.git` : source;
}

/** install.py's slug_for: ASCII, lower case, dashes, 2 to 31 characters, a letter first, unused. */
export function slugFor(name: string, taken: (slug: string) => boolean): string {
  const text = name.normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase();
  let base = text.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!base || !/^[a-z]/.test(base)) base = "fyso-" + base;
  base = base.slice(0, 31).replace(/-+$/, "");
  if (base.length < 2) base += "-project";
  let slug = base;
  for (let n = 2; taken(slug); n++) {
    const suffix = `-${n}`;
    slug = base.slice(0, 31 - suffix.length) + suffix;
  }
  return slug;
}

/** The core and extension blocks (D30): 20 ports from the base. */
const BLOCK = 20;

/** install.py's free_block, without the bind test: in range, apart from known projects and excluded ports. */
export function blockAllowed(port: number, knownBases: readonly number[], excluded: readonly number[]): boolean {
  if (port < 1030 || port > 65520 || port % 10 !== 0) return false;
  if (knownBases.some((b) => Math.abs(b - port) < BLOCK)) return false;
  return !excluded.some((n) => port <= n && n < port + BLOCK);
}

/** Whether every port of the block can be bound on loopback right now (released at once). */
export async function blockFree(port: number): Promise<boolean> {
  const servers: ReturnType<typeof createServer>[] = [];
  try {
    for (let p = port; p < port + BLOCK; p++) {
      const server = createServer();
      await new Promise<void>((resolve, reject) => server.once("error", reject).listen(p, "127.0.0.1", resolve));
      servers.push(server);
    }
    return true;
  } catch {
    return false;
  } finally {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  }
}

/** Slugs and port bases of the projects already in `parent` (install.py's inventory). */
async function inventory(parent: string): Promise<{ names: Set<string>; slugs: Set<string>; bases: number[] }> {
  const names = new Set<string>();
  const slugs = new Set<string>();
  const bases: number[] = [];
  for (const entry of await readdir(parent).catch(() => [] as string[])) {
    names.add(entry.toLowerCase());
    const text = await readFile(join(parent, entry, ".copier-answers.yml"), "utf8").catch(() => "");
    const slug = /^project_slug:\s*['"]?([a-z0-9-]+)/m.exec(text)?.[1];
    const base = /^port_base:\s*['"]?(\d+)/m.exec(text)?.[1];
    if (slug) slugs.add(slug);
    if (base) bases.push(Number(base));
  }
  return { names, slugs, bases };
}

/**
 * The folder, slug and port block for a new environment in `parent`, or null when the asked
 * block (or, asked for none, every block from 8400 to 9900) is taken.
 */
export async function chooseTarget(
  form: Pick<CreateForm, "name" | "port">,
  parent: string,
  excluded: readonly number[],
  free: (port: number) => Promise<boolean> = blockFree,
): Promise<Target | null> {
  const known = await inventory(parent);
  const candidates = form.port ? [Number(form.port)] : Array.from({ length: (9900 - 8400) / BLOCK }, (_, i) => 8400 + i * BLOCK);
  let port = 0;
  for (const candidate of candidates) {
    if (blockAllowed(candidate, known.bases, excluded) && (await free(candidate))) {
      port = candidate;
      break;
    }
  }
  if (!port) return null;
  const slug = slugFor(form.name, (s) => known.slugs.has(s) || known.names.has(s));
  const folder = join(parent, slug);
  return { folder, slug, port, url: `http://panel.${slug}-${port}.localhost:${port}` };
}

export type TemplatePin = { readonly source: string; readonly ref: string | null };

/** One hidden process of the install: a script of installer/windows, or a mise task of the project. */
export type NativeStep = {
  readonly step: "tool_bootstrap" | "generate" | "web_auth" | "start" | "doctor";
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  /** Variables added to the step's environment. */
  readonly env?: Readonly<Record<string, string>>;
  /** Stopped (its whole tree) and failed after this long; none for the downloads and builds. */
  readonly timeoutMs?: number;
};

/** `up` waits at most about two minutes for its own readiness checks; doctor is quicker. */
export const START_TIMEOUT_MS = 15 * 60_000;
export const DOCTOR_TIMEOUT_MS = 5 * 60_000;

/** The scripts before the project exists (their order is the install's). */
export function scriptSteps(form: CreateForm, target: Target, template: TemplatePin, passwordFile: string, script: (name: string) => string = nativeScript): NativeStep[] {
  const ps = (step: NativeStep["step"], name: string, args: string[], env?: Record<string, string>): NativeStep => ({
    step,
    command: "powershell.exe",
    args: powershellArgs(script(name), args),
    ...(env ? { env } : {}),
  });
  return [
    ps("tool_bootstrap", "Install-FysoNativeTools.ps1", []),
    ps("generate", "New-FysoNativeProject.ps1", [
      "-ProjectSlug", target.slug,
      "-Destination", target.folder,
      "-PortBase", String(target.port),
      "-Engine", form.engine,
      "-ProjectName", form.name,
      "-AdminUser", form.admin,
      "-TemplateSource", template.source,
      ...(template.ref ? ["-TemplateRef", template.ref] : []),
    ]),
    ps("web_auth", "Install-FysoNativeRuntime.ps1", ["-ProjectDirectory", target.folder], { FYSO_INITIAL_PASSWORD_FILE: passwordFile }),
  ];
}

/** The project's own tasks once its runtime is installed. */
export function taskSteps(target: Target, tools: NativeTools): NativeStep[] {
  return [
    { step: "start", command: tools.mise, args: nativeMiseArgs(["run", "up"]), cwd: target.folder, timeoutMs: START_TIMEOUT_MS },
    { step: "doctor", command: tools.mise, args: nativeMiseArgs(["run", "doctor"]), cwd: target.folder, timeoutMs: DOCTOR_TIMEOUT_MS },
  ];
}

/**
 * The project's commits (Bot Architect's, the snapshots) need a Git identity. As install.py does
 * on Linux and macOS: the person's own when Git has one, else their account name, set in the
 * project only.
 */
export async function ensureGitIdentity(folder: string, env: NodeJS.ProcessEnv, run: (args: string[]) => Promise<{ code: number; out: string }>): Promise<void> {
  const account = (() => {
    try {
      return userInfo().username || "fyso";
    } catch {
      return env.USERNAME || "fyso";
    }
  })();
  for (const [key, fallback] of [["user.name", account], ["user.email", `${account}@localhost.local`]] as const) {
    if ((await run(["-C", folder, "config", key])).code === 0) continue;
    await run(["-C", folder, "config", key, fallback]);
  }
}

export type NativeInstallOptions = {
  readonly form: CreateForm;
  readonly target: Target;
  readonly template: TemplatePin;
  /** The app's data folder: the password file lives in a private folder there for one step. */
  readonly dataDir: string;
  readonly log: string;
  readonly onEvent: (event: InstallEvent) => void;
  readonly onLine?: (line: string) => void;
  readonly spawn?: Spawn;
  readonly env?: NodeJS.ProcessEnv;
  readonly script?: (name: string) => string;
  /** Tests: the project's tasks (shorter time limits). */
  readonly steps?: typeof taskSteps;
};

/** Run the steps in order; cancel stops the current one with its whole process tree (exit 130). */
export async function runNativeInstall(o: NativeInstallOptions): Promise<InstallRun> {
  await mkdir(dirname(o.log), { recursive: true, mode: 0o700 });
  const log = await open(o.log, "a", 0o600);
  const spawn = o.spawn ?? nodeSpawn;
  const base = o.env ?? process.env;
  let written: Promise<unknown> = Promise.resolve();
  const write = (text: string) => (written = written.then(() => log.write(text + "\n")));
  let current: { pid?: number | undefined } | null = null;
  let cancelled = false;

  /** One step; its output lines go to the log and the window's details. Resolves to its exit code and output. */
  const run = (s: NativeStep, env: NodeJS.ProcessEnv): Promise<{ code: number; out: string }> =>
    new Promise((resolve) => {
      write(`[${s.step}] $ ${s.command} ${s.args.join(" ")}`);
      const child = spawn(s.command, [...s.args], { cwd: s.cwd, env: { ...env, ...s.env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      current = child;
      let out = "";
      for (const stream of [child.stdout, child.stderr]) {
        let buffer = "";
        stream?.setEncoding("utf8");
        stream?.on("data", (chunk: string) => {
          if (stream === child.stdout) out += chunk;
          buffer += chunk;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const l of lines) if (l.trim()) (write(l), o.onLine?.(l));
        });
      }
      const timer = s.timeoutMs
        ? setTimeout(() => {
            write(`[${s.step}] no answer after ${Math.round(s.timeoutMs! / 60_000)} minutes: stopped`);
            if (child.pid) void killTree(child.pid);
            resolve({ code: 124, out });
          }, s.timeoutMs)
        : null;
      child.on(s.command === "powershell.exe" ? "close" : "exit", () => timer && clearTimeout(timer));
      child.on("error", (error) => resolve({ code: (write(error.message), 127), out }));
      // A script's output is read to its end (the tools bootstrap prints its paths last); a
      // project task ends at `exit`, so a stack started by `up` never keeps the step open.
      child.on(s.command === "powershell.exe" ? "close" : "exit", (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), out }));
    });

  const exited = (async (): Promise<number> => {
    let phase: "workflow" | "registered" | "doctor" = "workflow";
    const fail = (step: string, code: number): number => {
      if (cancelled) return 130;
      o.onEvent({ kind: "step-failed", step });
      o.onEvent({ kind: "result", outcome: "failed", phase, message: null });
      write(`[${step}] exit ${code}`);
      return code || 1;
    };
    o.onEvent({ kind: "target", ...o.target });
    o.onEvent({ kind: "phase", phase });
    await mkdir(o.dataDir, { recursive: true, mode: 0o700 });
    const secrets = await mkdtemp(join(o.dataDir, "password-"));
    const passwordFile = join(secrets, "initial-password");
    let tools: NativeTools | null = null;
    try {
      await writeFile(passwordFile, o.form.password + "\n", { mode: 0o600, flag: "wx" });
      for (const s of scriptSteps(o.form, o.target, o.template, passwordFile, o.script)) {
        if (cancelled) return 130;
        o.onEvent({ kind: "step", step: s.step });
        const { code, out } = await run(s, systemFirst(base));
        if (code !== 0) return fail(s.step, code);
        if (s.step === "tool_bootstrap") tools = parseToolPaths(out);
        if (s.step === "tool_bootstrap" && !tools) return fail(s.step, 1);
      }
    } finally {
      await rm(secrets, { recursive: true, force: true });
    }
    phase = "registered";
    o.onEvent({ kind: "phase", phase });
    const env = nativeEnv(base, tools!);
    await ensureGitIdentity(o.target.folder, env, (args) => run({ step: "web_auth", command: tools!.git, args }, env));
    for (const s of (o.steps ?? taskSteps)(o.target, tools!)) {
      if (cancelled) return 130;
      if (s.step === "doctor") {
        phase = "doctor";
        o.onEvent({ kind: "phase", phase });
        write("[doctor] $ mise run doctor"); // where doctorFailures starts reading
      } else o.onEvent({ kind: "step", step: s.step });
      const { code } = await run(s, env);
      if (code !== 0) return fail(s.step, code);
    }
    o.onEvent({ kind: "result", outcome: "done", phase, message: null });
    return 0;
  })()
    .catch((error: Error) => (write(`error: ${error.message}`), cancelled ? 130 : 1))
    .then(async (code) => {
      await written;
      await log.close();
      return code;
    });

  return {
    cancel: () => {
      cancelled = true;
      if (current?.pid) void killTree(current.pid);
    },
    exited,
  };
}
