// "Prepare this computer": what the window shows before the first environment, and the one
// action that gets the computer ready. On Windows that is WSL and the Fyso distribution
// (src/setup/windows.ts); elsewhere there is nothing to prepare here yet.
import { appendFile, mkdir, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { decodeWslOutput, parseDistributionList, run, runWsl, WSL_EXE, type Ran, type WslExe } from "../environments/wsl.ts";
import { download, DownloadError, type Fetch } from "./download.ts";
import { clearResume, readResume, runOnceArgs, writeResume } from "./resume.ts";
import {
  DISK_NEEDED_BYTES,
  elevatedInstallArgs,
  FYSO_DISTRIBUTION,
  parseVirtualization,
  problemOf,
  PROVISION,
  UAC_DECLINED,
  UBUNTU_WSL,
  VIRTUALIZATION_PROBE,
  windowsNeed,
  wslErrorCode,
  type SetupProblem,
  type WindowsFacts,
} from "./windows.ts";

export type SetupStep = "permission" | "download" | "import" | "configure" | "check";

export type SetupView =
  | { readonly kind: "checking" }
  | { readonly kind: "ready" }
  | {
      readonly kind: "needed";
      /** What preparing involves: installing WSL (permission and a restart) and/or the distribution. */
      readonly from: "wsl" | "distribution" | "provision";
      readonly downloadBytes: number;
      readonly diskNeededBytes: number;
      readonly freeBytes: number | null;
      /** The Ubuntu release the distribution comes from. */
      readonly version: string;
    }
  | { readonly kind: "working"; readonly step: SetupStep; readonly steps: readonly SetupStep[]; readonly done: number | null; readonly total: number | null; readonly startedAt: number }
  | { readonly kind: "restart"; readonly busy: boolean }
  | { readonly kind: "failed"; readonly problem: SetupProblem; readonly code: string | null; readonly log: string | null };

export type SetupCommand = { readonly kind: "prepare" } | { readonly kind: "restart-now" } | { readonly kind: "check" } | { readonly kind: "help" };
export const SETUP_COMMANDS: readonly SetupCommand["kind"][] = ["prepare", "restart-now", "check", "help"];

/** Microsoft's page on turning virtualization on, opened by "help" after a virtualization problem. */
export const VIRTUALIZATION_HELP = "https://support.microsoft.com/windows/enable-virtualization-on-windows-c5578302-6e43-4b4b-a449-8ced115f58e1";

type Runner = (command: string, args: readonly string[], options: { timeoutMs: number; input?: string }) => Promise<Ran>;

export type WindowsSetupDeps = {
  /** The app's data folder: setup.json and the log. */
  readonly dataDir: string;
  /** Where the distribution's disk and the download live: outside the app's install folder, so uninstalling the app keeps them. */
  readonly localDir: string;
  readonly fetch: Fetch;
  /** Whether the preflight inside Fyso finds nothing missing (src/create/preflight.ts). */
  readonly ready: () => Promise<boolean>;
  readonly bootTime: () => number;
  /** This app's executable, for the one-time start at the next sign-in; null never writes it (tests, FYSO_HOME runs). */
  readonly selfExe: string | null;
  readonly openUrl: (url: string) => Promise<void>;
  readonly exe?: WslExe;
  readonly run?: Runner;
  readonly freeBytes?: (dir: string) => Promise<number | null>;
  readonly now?: () => number;
};

async function free(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
}

class Stop extends Error {
  readonly problem: SetupProblem;
  readonly code: string | null;
  constructor(problem: SetupProblem, code: string | null = null) {
    super(problem);
    this.problem = problem;
    this.code = code;
  }
}

/** The text of a run, both streams, as wsl.exe and Windows tools write them. */
function textOf(ran: Ran): string {
  return `${decodeWslOutput(ran.stdout)}\n${decodeWslOutput(ran.stderr)}`.trim();
}

export class WindowsSetup {
  #view: SetupView = { kind: "checking" };
  #busy = false;
  #log: string | null = null;
  readonly #deps: WindowsSetupDeps;
  readonly #run: Runner;
  readonly #onChange: (view: SetupView) => void;

  constructor(deps: WindowsSetupDeps, onChange: (view: SetupView) => void = () => {}) {
    this.#deps = deps;
    this.#run = deps.run ?? ((command, args, options) => run(command, args, options));
    this.#onChange = onChange;
  }

  view(): SetupView {
    return this.#view;
  }

  #set(view: SetupView): void {
    this.#view = view;
    this.#onChange(view);
  }

  get #exe(): WslExe {
    return this.#deps.exe ?? WSL_EXE;
  }

  #wsl(args: readonly string[], timeoutMs: number): Promise<Ran> {
    return runWsl(args, { timeoutMs, exe: this.#exe });
  }

  async #note(title: string, ran?: Ran): Promise<void> {
    if (!this.#log) {
      await mkdir(join(this.#deps.dataDir, "logs"), { recursive: true });
      this.#log = join(this.#deps.dataDir, "logs", `setup-${new Date(this.#now()).toISOString().replace(/[:.]/g, "-")}.log`);
    }
    const body = ran ? `exit ${String(ran.code)}\n${textOf(ran)}\n` : "";
    await appendFile(this.#log, `[${new Date(this.#now()).toISOString()}] ${title}\n${body}`).catch(() => {});
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  /** What the computer has now; changes nothing. */
  async facts(): Promise<WindowsFacts> {
    const [policy, version, list] = await Promise.all([
      this.#run("reg.exe", ["query", "HKLM\\Software\\Policies\\WSL", "/v", "AllowWSL"], { timeoutMs: 15_000 }),
      this.#wsl(["--version"], 30_000),
      this.#wsl(["--list", "--quiet"], 30_000),
    ]);
    const policyBlocked = policy.code === 0 && /\bAllowWSL\s+REG_DWORD\s+0x0+\b/i.test(decodeWslOutput(policy.stdout));
    const distributions = list.code === 0 ? parseDistributionList(list.stdout) : [];
    const registered = distributions.some((d) => d.toLowerCase() === FYSO_DISTRIBUTION.toLowerCase());
    return { policyBlocked, wslInstalled: version.code === 0, distributions, distributionReady: registered ? await this.#deps.ready() : null };
  }

  /** Look at the computer and show what is needed; continues by itself after the restart it asked for. */
  async check(): Promise<SetupView> {
    if (this.#busy) return this.#view;
    this.#set({ kind: "checking" });
    const resume = await readResume(this.#deps.dataDir);
    const need = windowsNeed(await this.facts(), resume, this.#deps.bootTime());
    switch (need.kind) {
      case "ready":
        await this.#finished();
        this.#set({ kind: "ready" });
        break;
      case "blocked":
        this.#set({ kind: "failed", problem: need.problem, code: null, log: null });
        break;
      case "restart":
        this.#set({ kind: "restart", busy: false });
        break;
      case "prepare":
        if (need.afterRestart && need.from === "wsl") {
          // Installed and restarted, and WSL still does not answer: say so instead of asking again silently.
          await clearResume(this.#deps.dataDir);
          this.#set({ kind: "failed", problem: "update", code: null, log: null });
        } else if (need.afterRestart) {
          // The person already agreed before the restart: carry on.
          void this.prepare();
        } else {
          this.#set({
            kind: "needed",
            from: need.from,
            downloadBytes: UBUNTU_WSL.bytes,
            diskNeededBytes: DISK_NEEDED_BYTES,
            freeBytes: await this.#free(),
            version: UBUNTU_WSL.version,
          });
        }
        break;
    }
    return this.#view;
  }

  async #free(): Promise<number | null> {
    await mkdir(this.#deps.localDir, { recursive: true }).catch(() => {});
    return (this.#deps.freeBytes ?? free)(this.#deps.localDir);
  }

  async command(command: SetupCommand): Promise<void> {
    switch (command.kind) {
      case "prepare":
        return this.prepare();
      case "check":
        await this.check();
        return;
      case "restart-now":
        return this.#restart();
      case "help":
        return this.#deps.openUrl(VIRTUALIZATION_HELP);
    }
  }

  async #restart(): Promise<void> {
    if (this.#view.kind !== "restart") return;
    this.#set({ kind: "restart", busy: true });
    const ran = await this.#run("shutdown.exe", ["/r", "/t", "5"], { timeoutMs: 30_000 });
    if (ran.code !== 0) this.#set({ kind: "restart", busy: false });
  }

  /** Do what is needed, from where the computer is now. Safe to run again after any failure. */
  async prepare(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    this.#log = null;
    const startedAt = this.#now();
    try {
      const resume = await readResume(this.#deps.dataDir);
      const need = windowsNeed(await this.facts(), resume, this.#deps.bootTime());
      if (need.kind === "ready") {
        await this.#finished();
        this.#set({ kind: "ready" });
        return;
      }
      if (need.kind === "blocked") throw new Stop(need.problem);
      if (need.kind === "restart") {
        this.#set({ kind: "restart", busy: false });
        return;
      }
      const steps: SetupStep[] =
        need.from === "wsl" ? ["permission"] : need.from === "distribution" ? ["download", "import", "configure", "check"] : ["configure", "check"];
      const step = (s: SetupStep, done: number | null = null, total: number | null = null) => this.#set({ kind: "working", step: s, steps, done, total, startedAt });
      if (need.from === "wsl") {
        step("permission");
        await this.#installWsl();
        return;
      }
      if (need.from === "distribution") {
        const freeBytes = await this.#free();
        if (freeBytes !== null && freeBytes < DISK_NEEDED_BYTES) throw new Stop("disk");
        step("download", 0, UBUNTU_WSL.bytes);
        const image = join(this.#deps.localDir, "downloads", `ubuntu-${UBUNTU_WSL.version}-wsl-amd64.wsl`);
        let shown = 0;
        try {
          await download(UBUNTU_WSL, image, this.#deps.fetch, (done, total) => {
            // At most a few hundred updates for the whole file.
            if (done - shown >= 1024 * 1024 || done === total) {
              shown = done;
              step("download", done, total);
            }
          });
        } catch (error) {
          await this.#note(`download: ${String(error)}`);
          throw new Stop(error instanceof DownloadError ? error.reason : "network");
        }
        await this.#note(`downloaded and verified ${image}`);
        step("import");
        await this.#import(image);
        await rm(image, { force: true });
      }
      step("configure");
      await this.#provision();
      step("check");
      await this.#wsl(["--terminate", FYSO_DISTRIBUTION], 60_000);
      if (!(await this.#deps.ready())) throw new Stop("failed");
      await this.#note(`ready after ${Math.round((this.#now() - startedAt) / 1000)} s`);
      await this.#finished();
      this.#set({ kind: "ready" });
    } catch (error) {
      const stop = error instanceof Stop ? error : new Stop("failed");
      if (!(error instanceof Stop)) await this.#note(`unexpected: ${String(error)}`);
      this.#set({ kind: "failed", problem: stop.problem, code: stop.code, log: this.#log });
    } finally {
      this.#busy = false;
    }
  }

  /** Clean up what only the preparation needed. */
  async #finished(): Promise<void> {
    if (!(await readResume(this.#deps.dataDir))) return;
    await clearResume(this.#deps.dataDir);
    if (this.#deps.selfExe) await this.#run("reg.exe", runOnceArgs(null), { timeoutMs: 15_000 });
  }

  async #installWsl(): Promise<void> {
    const probe = await this.#run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", VIRTUALIZATION_PROBE], { timeoutMs: 60_000 });
    await this.#note("virtualization", probe);
    if (parseVirtualization(decodeWslOutput(probe.stdout)) === false) throw new Stop("virtualization");
    const ran = await this.#run("powershell.exe", elevatedInstallArgs(), { timeoutMs: 60 * 60_000 });
    await this.#note("install WSL (elevated)", ran);
    if (ran.code === UAC_DECLINED) throw new Stop("declined");
    if (ran.code !== 0 && ran.code !== 3010) throw new Stop("failed", ran.code === null ? null : String(ran.code));
    await writeResume(this.#deps.dataDir, { version: 1, wslInstalledAt: this.#now(), bootTime: this.#deps.bootTime() });
    if (this.#deps.selfExe) await this.#run("reg.exe", runOnceArgs(this.#deps.selfExe), { timeoutMs: 15_000 });
    this.#set({ kind: "restart", busy: false });
  }

  async #import(image: string): Promise<void> {
    const target = join(this.#deps.localDir, "distributions", FYSO_DISTRIBUTION);
    // A folder left by an import that failed (the distribution is not registered): ours to clear.
    if (await stat(target).then(() => true, () => false)) await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    const ran = await this.#wsl(["--import", FYSO_DISTRIBUTION, target, image, "--version", "2"], 30 * 60_000);
    await this.#note("import", ran);
    if (ran.code !== 0) {
      const code = wslErrorCode(textOf(ran));
      throw new Stop(problemOf(code), code);
    }
  }

  async #provision(): Promise<void> {
    const ran = await this.#wsl(["--distribution", FYSO_DISTRIBUTION, "--user", "root", "--exec", "/bin/sh", "-c", PROVISION], 30 * 60_000);
    await this.#note("configure", ran);
    if (ran.code === 0) return;
    const code = wslErrorCode(textOf(ran));
    // Inside Linux the usual reason is apt not reaching the archive.
    throw new Stop(code ? problemOf(code) : "network", code);
  }
}
