// Creating an environment (plan steps F3 and F4), one at a time, as a small state machine:
//
//   form ──start──▶ running ──exit 0──▶ done ──reset──▶ form
//                      │
//                      └─cancel / failure─▶ partial (target known) ──resume──▶ done
//                                         └▶ form + error (nothing created)  └remove─▶ form
//
// install.py does the work; this file decides what is registered. A Fyso Business environment
// stays in `running` after install.py for one more step (`connecting`): the grant is handed to
// the project and fyso-ext-biz is installed bound to the chosen project. Only a finished install
// becomes an environment. A cancelled or failed one with a folder stays a pending record
// (pending.ts) whose services are stopped, offered to resume or remove. No Electron here:
// dialogs, trash and spawning come in as functions so the flow runs in tests too.
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { access, appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { arch, homedir, userInfo } from "node:os";
import { dirname, join, posix } from "node:path";
import { addEnvironment, findByFolder, parsePortBase, reservedPortBlocks, type BizOrigin, type CanonicalFolder, type Environment, type EnvironmentId, type Origin } from "../registry/model.ts";
import { answers, canonicalFolder } from "../registry/legacy.ts";
import { newEnvironmentId, readRegistry, updateRegistry } from "../registry/store.ts";
import { runMiseTask, withoutAppImage, type MiseTask } from "../environments/mise.ts";
import { probeAt } from "../environments/probe.ts";
import { localFolder, runWsl, wslArgs, WSL_DISTRIBUTION, type Place } from "../environments/wsl.ts";
import { socketPath } from "../environments/project.ts";
import type { CreateCommand, CreateError, CreateView, FixUnavailable, FixView, RuntimeProgress } from "../shared/api.ts";
import { findOnPath, type EngineState } from "../engines/engines.ts";
import { failureLine, isNoSpace, type CreateStep } from "./failure.ts";
import { CONTEXT_FILE, REPORT_FILE, engineCommand, fixContext, runFix, shortPrompt } from "./fix.ts";
import { ghStatus, newIssueUrl, publishIssue, redact, secretValues, splitReport, type Exec, type RedactFacts } from "./report.ts";
import type { Bring } from "../biz/flow.ts";
import { advance, doctorFailures, stageOfStep, stagesFor, type InstallEvent, type Phase, type Stage, type Target } from "./events.ts";
import { runInstall, type InstallRun, type Spawn } from "./installer.ts";
import { atLaunch, canResume, clearPending, readPending, writePending, type PendingCreate } from "./pending.ts";
import { missingPrerequisites, prerequisitesFix, type HostFacts, type Missing } from "./preflight.ts";
import { generatePanelPassword, parseForm, requestLine, validPanelPassword, type CreateForm, type Engine, type InstallChannel, type InstallSource } from "./request.ts";

const TAIL_LINES = 20;
/** The agent's lines kept for the window (D109). */
const FIX_LINES = 200;

export type CreatorDeps = {
  readonly dataDir: string;
  /** Folder with the staged install.py, its locales and the workflow (installer/qt/build.py). */
  readonly resources: string;
  readonly lang: "es" | "en";
  readonly source: InstallSource;
  /** Canary only (D114): its port range and install.py state folder. Absent for stable. */
  readonly installChannel?: InstallChannel | null;
  readonly platform: NodeJS.Platform;
  /** Create new environments through the packaged native Windows adapter. */
  readonly nativeWindows?: boolean;
  /** The PATH the install runs with (the person's login PATH). */
  readonly path: () => Promise<string>;
  /** Null skips the preflight (development only, see main.ts). */
  readonly hostFacts: ((path: string) => Promise<HostFacts>) | null;
  readonly chooseFolder: (current: string) => Promise<string | null>;
  readonly confirmRemove: (name: string, folder: string) => Promise<boolean>;
  readonly trash: (folder: string) => Promise<void>;
  readonly mise?: (place: Place, task: MiseTask, log: string) => Promise<number>;
  /**
   * D114: an app built for a channel makes each new environment follow its extension ref
   * (`mise run ext:follow <ref>`) before any extension is installed. Absent (stable): nothing runs.
   */
  readonly follow?: ((place: Place, log: string) => Promise<number>) | null;
  /** The panel password of a new environment; generatePanelPassword unless a test fixes it. */
  readonly password?: () => string;
  /**
   * macOS: open Apple's installer of the Command Line Tools (`xcode-select --install`). Absent
   * elsewhere; the preflight then only names what is missing.
   */
  readonly installCommandLineTools?: () => Promise<void>;
  /**
   * Windows: the WSL2 distribution new environments are created in (install.py runs there and
   * folders are its Linux paths). Null: this machine itself.
   */
  readonly distribution?: string | null;
  /** Windows: the ports Windows itself listens on, which a WSL port block must also avoid. */
  readonly hostListeners?: () => Promise<number[]>;
  /** Where the form starts; ~/Fyso on this machine (inside the distribution on Windows). */
  readonly defaultFolder?: string;
  readonly spawn?: Spawn;
  readonly frameworkDist?: "archive";
  readonly prepareRuntime?: (signal: AbortSignal, progress: (event: RuntimeProgress) => void) => Promise<string | null>;
  readonly onRegistered: (id: EnvironmentId) => Promise<void>;
  /** The Fyso Business environment the person chose, taken once the form is valid. */
  readonly takeBring?: () => Bring | null;
  /**
   * Whether a Biz partial install got its extension: its install is committed in the project
   * (ext.cjs's own criterion), not merely rendered (an answers file alone is an incomplete install).
   */
  readonly extensionInstalled?: (place: Place) => Promise<boolean>;
  /**
   * Run the Biz extension's install again in the base environment a failed extension step left
   * (`ext.cjs apply add` resumes an incomplete one); its exit code. Absent: such a step is not resumable.
   */
  readonly installExtension?: (place: Place, origin: BizOrigin, log: string) => Promise<number | null>;
  /** Revoke the grant a Biz partial install holds before its folder goes to the trash. */
  readonly forget?: (folder: string, origin: Origin) => Promise<void>;
  readonly onChange: (view: CreateView) => void;
  /**
   * D100: the Claude Code token every environment of this machine gets ("Conectar Claude"), or
   * null. The install's own doctor sees it in its environment; once the install finished, it is
   * written to the project's secrets and the services restart to read it.
   */
  readonly claudeToken?: () => Promise<string | null>;
  readonly writeClaudeToken?: (folder: string, token: string) => Promise<boolean>;
  /** The token the connect flow kept in memory is now in an environment. */
  readonly claudeShared?: () => void;
  /** D109: the app's version, for the agent's context and the report. */
  readonly appVersion?: string;
  /** D109: an engine's state on this computer (engines.ts), null when it cannot be told. */
  readonly engineState?: (engine: Engine) => Promise<EngineState | null>;
  /** D109: a tool the project's own mise provides (`mise which`), for Pi. Null when it does not. */
  readonly miseWhich?: (folder: string, tool: string) => Promise<string | null>;
  /** D109: runs gh; tests inject it. */
  readonly exec?: Exec;
  /** D109: "Copiar informe" and the browser, both owned by the main process. */
  readonly copyText?: (text: string) => void;
  readonly openUrl?: (url: string) => Promise<void>;
  /** D109: what the report loses before it is shown; the person's home and user by default. */
  readonly redactFacts?: Omit<RedactFacts, "secrets">;
};

/** The agent's run on one failure (D109); `key` identifies that specific failure. */
type Fix = {
  readonly key: object;
  readonly engine: Engine;
  readonly log: string | null;
  readonly failedStep: string | null;
  readonly message: string | null;
  readonly checks: readonly string[];
  /** The project folder as the person sees it; null when nothing was created. */
  readonly folder: string | null;
  unavailable: FixUnavailable | null;
  executable: string | null;
  run: FixView["run"];
  publish: FixView["publish"];
  copied: boolean;
  lines: string[];
  handle: InstallRun | null;
  finished: Promise<void>;
  /** The redacted report: its title, its body, and the body's file for `gh --body-file`. */
  report: { title: string; body: string; file: string } | null;
  secrets: string[];
  gh: string | null;
};

type Running = {
  readonly kind: "running";
  readonly name: string;
  readonly startedAt: number;
  readonly log: string;
  readonly bring: Bring | null;
  readonly installId: string | undefined;
  readonly installerDigest: string;
  readonly customPassword: boolean;
  readonly retry: boolean;
  verified: boolean;
  startedServices: boolean;
  readonly engine: Engine;
  stage: Stage;
  phase: Phase;
  /** The part of the run under way, named in the log when an error of the app ends it (#239). */
  step: CreateStep;
  cancelling: boolean;
  target: Target | null;
  pending: PendingCreate | null;
  failedStep: string | null;
  message: string | null;
  run: InstallRun | null;
  runtime?: RuntimeProgress;
};

type State =
  | { readonly kind: "form"; readonly error: CreateError | null; readonly prerequisiteEngine?: Engine }
  | Running
  | { readonly kind: "done"; readonly id: EnvironmentId; readonly name: string }
  | {
      readonly kind: "partial";
      readonly pending: PendingCreate;
      readonly folderExists: boolean;
      readonly extensionInstalled: boolean;
      readonly compatible: boolean;
      readonly missing?: readonly Missing[];
      readonly busy: "resuming" | "removing" | null;
    };

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export class Creator {
  readonly #deps: CreatorDeps;
  #state: State = { kind: "form", error: null };
  #folder: string;
  #tail: string[] = [];
  #saving: Promise<void> = Promise.resolve();
  #finished: Promise<void> = Promise.resolve();
  #emitTimer: NodeJS.Timeout | null = null;
  #fix: Fix | null = null;
  #changingInstall = false;
  /** What the form's failed error does not carry, kept from the install that failed. */
  #failure: { engine: Engine; failedStep: string | null } | null = null;

  constructor(deps: CreatorDeps) {
    this.#deps = deps;
    this.#folder = deps.defaultFolder ?? join(homedir(), "Fyso");
  }

  /** A folder of this flow (a Linux path inside the distribution on Windows) where it lives. */
  #place(folder: string): Place {
    const distribution = this.#deps.distribution ?? (this.#deps.nativeWindows && folder.startsWith("/") ? WSL_DISTRIBUTION : undefined);
    return { folder, distribution };
  }

  /** The folder as this app's own file operations reach it. */
  #local(folder: string): string {
    return localFolder(this.#place(folder));
  }

  /** One spelling per project: symlinks resolved here; inside WSL (no realpath from Windows), normalized. */
  async #canonical(folder: string): Promise<CanonicalFolder | null> {
    if (!this.#place(folder).distribution) return canonicalFolder(folder);
    return (await exists(this.#local(folder))) ? (posix.normalize(folder) as CanonicalFolder) : null;
  }

  /** Pick up an install a previous run of the app left unfinished. */
  async init(): Promise<void> {
    const found = await readPending(this.#deps.dataDir);
    if (!found) return;
    const pending = atLaunch(found);
    if (pending !== found) await writePending(this.#deps.dataDir, pending);
    this.#state = await this.#partial(pending);
    this.#syncFix();
  }

  /** The folder of the unfinished install, so the launch reconcile leaves it out. */
  static async unfinishedFolders(dataDir: string): Promise<string[]> {
    const pending = await readPending(dataDir);
    return pending ? [pending.folder] : [];
  }

  get busy(): boolean {
    return this.#state.kind === "running" || (this.#state.kind === "partial" && this.#state.busy !== null) || this.#fix?.run.kind === "running";
  }

  view(): CreateView {
    const s = this.#state;
    switch (s.kind) {
      case "form":
        return { kind: "form", folder: this.#folder, devSource: this.#deps.source.dev ? `${this.#deps.source.source} @ ${this.#deps.source.ref}` : null, error: s.error, ...this.#fixView() };
      case "running":
        return {
          kind: "running",
          name: s.name,
          folder: s.target?.folder ?? null,
          stage: s.stage,
          stages: stagesFor(s.bring !== null),
          startedAt: s.startedAt,
          cancelling: s.cancelling,
          ...(s.runtime ? { runtime: s.runtime } : {}),
          tail: this.#tail,
        };
      case "done":
        return { kind: "done", id: s.id, name: s.name };
      case "partial": {
        const p = s.pending;
        return {
          kind: "partial",
          name: p.name,
          folder: p.folder,
          reason: p.outcome === "running" ? "interrupted" : p.outcome,
          phase: p.phase,
          failedStep: p.failedStep,
          message: p.message,
          checks: p.checks ?? [],
          ...(s.missing ? { missing: s.missing } : {}),
          log: p.log,
          canResume: this.#canResume(s),
          ...(p.phase === "workflow" && p.requiresPassword && this.#canResume(s) ? { requiresPassword: true } : {}),
          bizIncomplete: p.origin?.kind === "biz" && p.phase === "extension" && s.folderExists && !s.extensionInstalled,
          busy: s.busy,
          tail: this.#tail,
          ...this.#fixView(),
        };
      }
    }
  }

  #fixView(): { fix?: FixView } {
    const f = this.#fix;
    if (!f) return {};
    const run: FixView["run"] = f.run.kind === "running" ? { ...f.run, lines: [...f.lines] } : f.run;
    return { fix: { engine: f.engine, unavailable: f.unavailable, run, publish: f.publish, copied: f.copied } };
  }

  #canResume(s: Extract<State, { kind: "partial" }>): boolean {
    return s.compatible && canResume(s.pending, s.folderExists, s.extensionInstalled, this.#deps.installExtension !== undefined);
  }

  #script(): string {
    return join(this.#deps.resources, this.#deps.nativeWindows ? "Install-FysoNativeDesktop.ps1" : "install.py");
  }

  async #installerDigest(): Promise<string> {
    // Never pass a retry to an older adapter that could treat it as a new install.
    return createHash("sha256").update(await readFile(this.#script()))
      .update(JSON.stringify([this.#deps.source, this.#deps.installChannel, this.#deps.distribution])).digest("hex");
  }

  async #compatible(p: PendingCreate): Promise<boolean> {
    if (!p.checkpoint || !canResume(p, true) || !parsePortBase(p.port) || !/^[a-z][a-z0-9-]*$/.test(p.slug)) return false;
    const paths = this.#deps.distribution ? posix : { dirname, join };
    if (paths.join(paths.dirname(p.folder), p.slug) !== p.folder || await this.#canonical(p.folder) !== p.folder) return false;
    if (p.installerDigest !== await this.#installerDigest()) return false;
    const project = answers(await readFile(join(this.#local(p.folder), ".copier-answers.yml"), "utf8"));
    return project.get("project_slug") === p.slug && project.get("port_base") === String(p.port) && project.get("engine") === p.engine;
  }

  async #partial(pending: PendingCreate, busy: "resuming" | "removing" | null = null, missing?: readonly Missing[]): Promise<State> {
    const folderExists = await exists(this.#local(pending.folder));
    const extensionInstalled = pending.origin?.kind === "biz" && folderExists && (await this.#deps.extensionInstalled?.(this.#place(pending.folder)).catch(() => false)) === true;
    const compatible = pending.phase !== "workflow" || await this.#compatible(pending).catch(() => false);
    return { kind: "partial", pending, folderExists, extensionInstalled, compatible, busy, ...(missing ? { missing } : {}) };
  }

  #set(state: State): void {
    this.#state = state;
    this.#syncFix();
    this.#emit();
  }

  /** The failure the current state shows, if the agent can be offered on it (D109). */
  #failureKey(): object | null {
    const s = this.#state;
    if (s.kind === "partial" && s.pending.outcome === "failed" && !s.busy) return s.pending;
    if (s.kind === "form" && s.error?.kind === "failed") return s.error;
    // Opening Apple's installer updates the form but keeps the same preflight findings.
    if (s.kind === "form" && s.error?.kind === "prerequisites" && s.prerequisiteEngine) return s.error.missing;
    return null;
  }

  /** Offer the agent on a new failure; drop (and stop) the one of a failure no longer shown. */
  #syncFix(): void {
    const key = this.#failureKey();
    if (this.#fix && this.#fix.key !== key) {
      this.#fix.handle?.cancel();
      this.#fix = null;
    }
    if (!key || this.#fix) return;
    const s = this.#state;
    const fromPartial = s.kind === "partial" ? s.pending : null;
    const error = formError(s);
    const prerequisites = error?.kind === "prerequisites" ? error : null;
    const failed = error?.kind === "failed" ? error : null;
    const fix: Fix = {
      key,
      engine: fromPartial?.engine ?? (s.kind === "form" ? s.prerequisiteEngine : undefined) ?? this.#failure?.engine ?? "claude",
      log: fromPartial?.log ?? failed?.log ?? null,
      failedStep: prerequisites ? "preflight" : fromPartial ? fromPartial.failedStep : (this.#failure?.failedStep ?? null),
      message: prerequisites ? `Missing host prerequisites: ${prerequisites.missing.join(", ")}.` : fromPartial ? fromPartial.message : (failed?.message ?? null),
      checks: fromPartial?.checks ?? [],
      folder: fromPartial && s.kind === "partial" && s.folderExists ? fromPartial.folder : null,
      unavailable: "checking",
      executable: null,
      run: { kind: "idle" },
      publish: { kind: "idle" },
      copied: false,
      lines: [],
      handle: null,
      finished: Promise.resolve(),
      report: null,
      secrets: [],
      gh: null,
    };
    this.#fix = fix;
    void this.#checkFix(fix).catch((error) => console.error("fix offer:", error));
  }

  /** Refresh availability without changing the failure or the result of an earlier repair. */
  async #checkFix(fix: Fix): Promise<void> {
    const alreadyChecking = fix.unavailable === "checking";
    fix.unavailable = "checking";
    fix.executable = null;
    if (!alreadyChecking) this.#emit();
    const { executable, unavailable } = await this.#fixAvailability(fix);
    if (this.#fix !== fix) return;
    fix.executable = executable;
    fix.unavailable = unavailable;
    this.#emit();
  }

  /** Offered when the engine is ready here and its command is found (Pi: also the project's mise). */
  async #fixAvailability(fix: Fix): Promise<{ executable: string | null; unavailable: FixUnavailable | null }> {
    try {
      if (fix.folder && this.#place(fix.folder).distribution) return { executable: null, unavailable: "wsl" };
      if (fix.log === null && !this.#deps.engineState) return { executable: null, unavailable: "signed-out" };
      const state = this.#deps.engineState ? await this.#deps.engineState(fix.engine) : "ready";
      if (state !== null && state !== "ready") return { executable: null, unavailable: state };
      const path = await this.#deps.path();
      let executable = await findOnPath(fix.engine, path, this.#deps.platform);
      if (!executable && fix.engine === "pi" && fix.folder) executable = await (this.#deps.miseWhich ?? miseWhich)(this.#local(fix.folder), "pi", path).catch(() => null);
      return { executable, unavailable: executable ? (state === null ? "signed-out" : null) : "not-found" };
    } catch (error) {
      console.error("fix check:", error);
      return { executable: null, unavailable: "not-found" };
    }
  }

  #emit(): void {
    if (this.#emitTimer) clearTimeout(this.#emitTimer);
    this.#emitTimer = null;
    this.#deps.onChange(this.view());
  }

  /** Coalesce bursts of output lines into one update every 200 ms. */
  #emitSoon(): void {
    this.#emitTimer ??= setTimeout(() => this.#emit(), 200);
  }

  async command(command: CreateCommand): Promise<void> {
    const s = this.#state;
    switch (command.kind) {
      case "choose-folder": {
        if (s.kind !== "form") return;
        const chosen = await this.#deps.chooseFolder(this.#folder);
        if (chosen) this.#folder = chosen;
        return this.#emit();
      }
      case "start":
      case "resume":
      case "remove": {
        // Include preflight and confirmation before these operations change the visible state.
        if (this.#changingInstall || this.busy) return;
        this.#changingInstall = true;
        try {
          if (command.kind === "start" && s.kind === "form") await this.#start(command.form, command.origin);
          if (command.kind === "resume" && s.kind === "partial" && this.#canResume(s)) {
            if (s.pending.phase === "workflow") await this.#retryWorkflow(s.pending, command.chosenPassword);
            else await this.#resume(s.pending, s.extensionInstalled);
          }
          if (command.kind === "remove" && s.kind === "partial") await this.#remove(s.pending);
        } finally {
          this.#changingInstall = false;
        }
        return;
      }
      case "cancel":
        if (s.kind === "running" && !s.cancelling) {
          s.cancelling = true;
          this.#emit();
          s.run?.cancel();
        }
        return;
      case "reset":
        if (!this.#changingInstall && !this.busy && (s.kind === "done" || s.kind === "form")) this.#set({ kind: "form", error: null });
        return;
      case "fix-recheck":
      case "fix-start": {
        const fix = this.#fix;
        if (!fix || this.#changingInstall || this.busy || fix.unavailable === "checking") return;
        if (command.kind === "fix-recheck") await this.#checkFix(fix);
        else await this.#startFix(fix);
        return;
      }
      case "fix-cancel": {
        const f = this.#fix;
        if (f?.run.kind === "running" && !f.run.cancelling) {
          f.run = { ...f.run, cancelling: true };
          this.#emit();
          f.handle?.cancel();
        }
        return;
      }
      case "report-publish":
        if (this.#fix) await this.#publish(this.#fix);
        return;
      case "report-open": {
        const f = this.#fix;
        if (!f?.report || !this.#deps.openUrl) return;
        const { url, truncated } = newIssueUrl(f.report.title, f.report.body);
        await this.#deps.openUrl(url);
        f.publish = { kind: "opened", truncated };
        return this.#emit();
      }
      case "report-copy": {
        const f = this.#fix;
        if (!f?.report || !this.#deps.copyText) return;
        this.#deps.copyText(`# ${f.report.title}\n\n${f.report.body}\n`);
        f.copied = true;
        return this.#emit();
      }
      case "report-view-issue": {
        const publish = this.#fix?.publish;
        if (publish?.kind === "published") await this.#deps.openUrl?.(publish.url);
        return;
      }
      case "install-clt": {
        if (s.kind !== "form" || s.error?.kind !== "prerequisites" || !s.error.missing.includes("clt") || !this.#deps.installCommandLineTools) return;
        // Apple's dialog does the install; "It finished" sends the form again, which checks again.
        this.#set({ ...s, error: { ...s.error, cltInstallStarted: true } });
        await this.#deps.installCommandLineTools().catch((e) => console.error("xcode-select --install:", e));
        return;
      }
    }
  }

  /** Cancel a running install and wait for its cleanup (the app is quitting). */
  async shutdown(): Promise<void> {
    if (this.#state.kind === "running") await this.command({ kind: "cancel" });
    const fix = this.#fix;
    if (fix?.run.kind === "running") await this.command({ kind: "fix-cancel" });
    await Promise.all([this.#finished, fix?.finished]);
  }

  #redactFacts(): RedactFacts {
    const own = this.#deps.redactFacts ?? { home: homedir(), user: safeUser() };
    return { ...own, secrets: this.#fix?.secrets ?? [] };
  }

  /** Run the engine on the failure (D109) and read its report. */
  async #startFix(fix: Fix): Promise<void> {
    await this.#checkFix(fix);
    if (this.#fix !== fix || this.#changingInstall || this.busy || fix.unavailable !== null || !fix.executable) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const runDir = join(this.#deps.dataDir, "fix", stamp);
    const report = join(runDir, REPORT_FILE);
    const context = join(runDir, CONTEXT_FILE);
    fix.lines = [];
    fix.report = null;
    fix.publish = { kind: "idle" };
    fix.copied = false;
    fix.run = { kind: "running", lines: [], cancelling: false };
    this.#emit();
    let done!: () => void;
    fix.finished = new Promise((resolve) => (done = resolve));
    try {
      await mkdir(runDir, { recursive: true, mode: 0o700 });
      const folder = fix.folder ? this.#local(fix.folder) : null;
      await writeFile(context, fixContext({
        log: fix.log ?? "(none: preflight stopped before starting the installer)",
        failedStep: fix.failedStep,
        ...(this.#state.kind === "partial" && this.#state.pending.phase === "workflow" && this.#canResume(this.#state)
          ? { resumeFrom: this.#state.pending.checkpoint!.next } : {}),
        message: fix.message,
        checks: fix.checks,
        os: `${this.#deps.platform} ${arch()}`,
        appVersion: this.#deps.appVersion ?? "unknown",
        source: fix.log === null ? "(unused at preflight)" : this.#deps.source.source,
        ref: fix.log === null ? "(unused at preflight)" : this.#deps.source.ref,
        engine: fix.engine,
        folder,
        runDir,
        report,
      }), { mode: 0o600 });
      const path = await this.#deps.path();
      const claudeToken = fix.engine === "claude" ? await this.#claudeToken() : null;
      const env: NodeJS.ProcessEnv = { ...withoutAppImage(process.env), PATH: path, ...(claudeToken ? { CLAUDE_CODE_OAUTH_TOKEN: claudeToken } : {}) };
      fix.secrets = secretValues(env);
      const command = engineCommand(fix.engine, fix.executable, folder ?? runDir, runDir, shortPrompt(context));
      fix.handle = await runFix({
        engine: fix.engine,
        command,
        env,
        log: join(runDir, "run.log"),
        platform: this.#deps.platform,
        onLine: (line) => {
          fix.lines = [...fix.lines, redact(line, this.#redactFacts())].slice(-FIX_LINES);
          this.#emitSoon();
        },
        ...(this.#deps.spawn ? { spawn: this.#deps.spawn } : {}),
      });
      if (fix.run.kind === "running" && fix.run.cancelling) fix.handle.cancel();
      await fix.handle.exited;
      const cancelled = fix.run.kind === "running" && fix.run.cancelling;
      const parts = splitReport(await readFile(report, "utf8").catch(() => ""));
      if (this.#fix !== fix) return;
      if (!parts) {
        fix.run = { kind: "failed", reason: cancelled ? "cancelled" : "no-report", lines: [...fix.lines] };
        return this.#emit();
      }
      const facts = this.#redactFacts();
      const title = redact(parts.title, facts);
      const body = redact(parts.body, facts);
      const file = join(runDir, "report.redacted.md");
      await writeFile(file, body + "\n", { mode: 0o600 });
      fix.report = { title, body, file };
      fix.gh = await findOnPath("gh", path, this.#deps.platform);
      const status = await ghStatus(this.#exec(path), fix.gh);
      fix.run = { kind: "done", title, report: body, publishable: status.publishable, reason: status.reason, lines: [...fix.lines] };
      this.#emit();
    } catch (error) {
      console.error("fix:", error);
      if (this.#fix === fix) {
        fix.run = { kind: "failed", reason: "spawn", lines: [...fix.lines] };
        this.#emit();
      }
    } finally {
      fix.handle = null;
      done();
    }
  }

  #exec(path: string): Exec {
    return this.#deps.exec ?? ((command, args) => new Promise((resolve) => {
      execFile(command, [...args], { env: { ...withoutAppImage(process.env), PATH: path }, timeout: 60_000, windowsHide: true }, (error, stdout, stderr) => {
        const code = error ? (typeof (error as NodeJS.ErrnoException).code === "number" ? Number((error as NodeJS.ErrnoException).code) : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    }));
  }

  /** "Publicar en GitHub": only gh, only on the person's click, only a redacted report. */
  async #publish(fix: Fix): Promise<void> {
    if (fix.run.kind !== "done" || !fix.run.publishable || !fix.report || !fix.gh) return;
    if (fix.publish.kind === "publishing" || fix.publish.kind === "published") return;
    fix.publish = { kind: "publishing" };
    this.#emit();
    const result = await publishIssue(this.#exec(await this.#deps.path()), fix.gh, fix.report.title, fix.report.file);
    fix.publish = result.kind === "published" ? result : { kind: "failed", message: redact(result.message, this.#redactFacts()) };
    this.#emit();
  }

  async #retryWorkflow(p: PendingCreate, password?: string): Promise<void> {
    if (!p.engine || !p.checkpoint || (p.requiresPassword && (!password || !validPanelPassword(password)))) return;
    if (!await this.#compatible(p).catch(() => false)) return this.#set(await this.#partial(p));
    await this.#start({
      name: p.name, engine: p.engine, port: String(p.port),
      ...(p.requiresPassword && password ? { chosenPassword: password } : {}),
    }, "local", p);
  }

  async #start(raw: CreateForm, origin: "local" | "biz", retry?: PendingCreate): Promise<void> {
    const folder = retry ? (this.#deps.distribution ? posix.dirname : dirname)(retry.folder) : this.#folder;
    const parsed = parseForm(raw, folder, origin);
    if (retry && !parsed.ok) return;
    if (!parsed.ok) return this.#set({ kind: "form", error: { kind: "invalid", fields: parsed.fields } });
    const path = await this.#deps.path();
    if (this.#deps.hostFacts) {
      const missing = missingPrerequisites(this.#deps.platform, await this.#deps.hostFacts(path));
      if (missing.length) {
        if (retry) return this.#set(await this.#partial(retry, null, missing));
        // Still missing after Apple's installer was opened: say so instead of offering it as new.
        const before = formError(this.#state);
        const cltInstallStarted = missing.includes("clt") && before?.kind === "prerequisites" && before.cltInstallStarted === true;
        const error: CreateError = { kind: "prerequisites", missing, fix: prerequisitesFix(this.#deps.platform), ...(cltInstallStarted ? { cltInstallStarted } : {}) };
        return this.#set({ kind: "form", error, prerequisiteEngine: parsed.form.engine });
      }
    }
    const script = this.#script();
    const installerDigest = await this.#installerDigest().catch(() => "");
    if (retry && retry.installerDigest !== installerDigest) return this.#set(await this.#partial(retry));
    if (!(await access(script).then(() => true, () => false))) return this.#set({ kind: "form", error: { kind: "resources" } });
    // Taken last: from here on the creator owns the Biz grant and must hand it over or revoke it.
    const bring = origin === "biz" ? (this.#deps.takeBring?.() ?? null) : null;
    if (origin === "biz" && !bring) return this.#set({ kind: "form", error: { kind: "biz-expired" } });
    const registry = await readRegistry(this.#deps.dataDir);
    const hostPorts = (await this.#deps.hostListeners?.().catch(() => [])) ?? [];
    const excludedPorts = [...reservedPortBlocks(registry).flatMap((b) => [b.first, b.last]), ...hostPorts];
    const command = await this.#installCommand(script);
    if (retry && !command) return this.#set(await this.#partial(retry));
    if (!command) return this.#set({ kind: "form", error: { kind: "resources" } });
    const claudeToken = await this.#claudeToken();
    const startedAt = Date.now();
    const log = retry?.log ?? join(this.#deps.dataDir, "logs", `create-${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.log`);
    const running: Running = {
      kind: "running",
      name: parsed.form.name,
      startedAt,
      log,
      bring,
      engine: parsed.form.engine,
      installId: origin === "local" ? retry?.checkpoint?.id ?? randomUUID() : undefined,
      installerDigest,
      customPassword: parsed.form.chosenPassword !== undefined,
      retry: !!retry,
      verified: false,
      startedServices: false,
      stage: retry?.checkpoint ? (retry.checkpoint.next === "workflow" ? "generating" : stageOfStep(retry.checkpoint.next)) : "preparing",
      phase: retry ? "workflow" : "prepare",
      step: "runtime",
      cancelling: false,
      target: retry ?? null,
      pending: retry ? { ...retry, outcome: "running", failedStep: null, message: null } : null,
      failedStep: null,
      message: null,
      run: null,
    };
    this.#tail = [];
    this.#set(running);
    let finish!: () => void;
    this.#finished = new Promise((resolve) => (finish = resolve));
    try {
      if (running.pending) await writePending(this.#deps.dataDir, running.pending);
      let bundle: string | null = null;
      if (this.#deps.prepareRuntime && !this.#deps.source.dev && !this.#deps.distribution) {
        const abort = new AbortController();
        running.run = { cancel: () => abort.abort(), exited: Promise.resolve(null) };
        bundle = await this.#deps.prepareRuntime(abort.signal, (runtime) => {
          running.runtime = runtime;
          this.#emitSoon();
        });
        if (running.cancelling) return await this.#finish(running, 130);
      }
      if (retry?.checkpoint && retry.checkpoint.mode !== (this.#deps.nativeWindows ? "windows" : bundle ? "bundle" : "dagu")) {
        return await this.#finish(running, 1);
      }
      running.step = "install";
      const frameworkDist = this.#deps.frameworkDist
        ?? (process.env.FYSO_FRAMEWORK_DIST === "archive" ? "archive" : "source");
      running.run = await runInstall({
        ...command,
        nativeWindows: this.#deps.nativeWindows === true,
        request: requestLine(parsed.form, {
          ...(running.installId ? { installId: running.installId } : {}),
          ...(retry?.checkpoint ? { resume: { ...retry.checkpoint, slug: retry.slug } } : {}),
          folder,
          password: parsed.form.chosenPassword ?? (this.#deps.password ?? generatePanelPassword)(),
          lang: this.#deps.lang,
          source: this.#deps.source,
          excludedPorts,
          wsl: Boolean(this.#deps.distribution),
          channel: this.#deps.installChannel ?? null,
        }),
        env: { ...withoutAppImage(process.env), PATH: path, ...(bundle ? { FYSO_RUNTIME_BUNDLE: bundle, FYSO_RUNTIME_HELPER: join(this.#deps.resources, "runtime.py"), FYSO_FRAMEWORK_DIST: frameworkDist } : {}), ...(claudeToken ? { CLAUDE_CODE_OAUTH_TOKEN: claudeToken } : {}) },
        log,
        onEvent: (event) => this.#onEvent(running, event),
        onLine: (line) => {
          this.#tail = [...this.#tail, line].slice(-TAIL_LINES);
          this.#emitSoon();
        },
        ...(this.#deps.spawn ? { spawn: this.#deps.spawn } : {}),
      });
      if (running.cancelling) running.run.cancel(); // cancelled while it was being spawned
      const exit = await running.run.exited;
      const code = retry && exit === 0 && !running.verified ? 1 : exit;
      running.step = "follow";
      if (code === 0 && running.target && !running.cancelling) await this.#follow(this.#place(running.target.folder), log);
      running.step = "connect";
      const connected = code === 0 && running.target && bring && !running.cancelling ? await this.#connect(running, running.target, bring) : code;
      running.step = "claude";
      if (connected === 0 && running.target && claudeToken && !running.cancelling) await this.#giveClaude(running.target.folder, log, claudeToken);
      running.step = "finish";
      await this.#finish(running, connected);
    } catch (error) {
      if (running.cancelling) await this.#finish(running, 130);
      else {
        const writing = this.#writing(running);
        const line = await failureLine(error, { step: running.step, stage: running.stage, phase: running.phase }, writing);
        await mkdir(dirname(log), { recursive: true, mode: 0o700 }).catch(() => {});
        await appendFile(log, `[${new Date().toISOString()}] ${line}\n`, { mode: 0o600 }).catch(() => {});
        await this.#fail(running, error, isNoSpace(error) ? writing.shown : null);
      }
    } finally {
      await bring?.release().catch(() => {}); // no-op once the grant was handed to the project
      finish();
    }
  }

  /**
   * install.py --watch-stdin with python3 here, or inside the distribution through wsl.exe (as
   * windows.ps1 runs it), reading the installed file through its /mnt path. Null when WSL cannot
   * name that path.
   */
  async #installCommand(script: string): Promise<{ command: string; args: string[] } | null> {
    const distribution = this.#deps.distribution;
    if (this.#deps.nativeWindows) {
      return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", script] };
    }
    if (!distribution) return { command: "python3", args: [script, "--watch-stdin"] };
    const converted = await runWsl(wslArgs(distribution, null, ["wslpath", "-u", script]), { timeoutMs: 30_000 });
    const linuxScript = converted.stdout.toString("utf8").trim();
    if (converted.code !== 0 || !linuxScript.startsWith("/")) return null;
    return { command: "wsl.exe", args: wslArgs(distribution, null, ["python3", linuxScript, "--watch-stdin"]) };
  }

  /** The token for a new environment, where environments run confined on this machine. */
  async #claudeToken(): Promise<string | null> {
    if (this.#deps.nativeWindows || this.#deps.distribution || !this.#deps.claudeToken) return null;
    return this.#deps.claudeToken().catch(() => null);
  }

  /**
   * Write the token into the new project and restart its services so they read it. A failure
   * leaves the environment as it is: its card then offers "Conectar Claude".
   */
  async #giveClaude(folder: string, log: string, token: string): Promise<void> {
    const note = (line: string) => appendFile(log, `[${new Date().toISOString()}] ${line}\n`).catch(() => {});
    if (!(await this.#deps.writeClaudeToken?.(this.#local(folder), token).catch(() => false))) return note("claude: the token could not be saved in secrets.enc.yaml");
    this.#deps.claudeShared?.();
    await note("claude: token saved in secrets.enc.yaml; restarting the services");
    const mise = this.#deps.mise ?? runMiseTask;
    const place = this.#place(folder);
    if ((await mise(place, "down", log).catch(() => -1)) === 0) await mise(place, "up", log).catch(() => -1);
  }

  /**
   * Make the environment follow the channel's extension ref (D114). Idempotent (no change, no
   * commit), so a resumed install runs it again. A failure is written to the log and the
   * environment goes on: its extensions then follow their releases, as in a stable app.
   */
  async #follow(place: Place, log: string): Promise<void> {
    if (!this.#deps.follow) return;
    const code = await this.#deps.follow(place, log).catch(() => -1);
    if (code !== 0) await appendFile(log, `[${new Date().toISOString()}] ext:follow failed (exit ${code}): this environment's extensions follow their releases\n`).catch(() => {});
  }

    /** The Biz step: hand the grant to the project and install fyso-ext-biz bound to it. */
  async #connect(s: Running, target: Target, bring: Bring): Promise<number | null> {
    s.phase = "extension";
    s.stage = "connecting";
    if (s.pending) {
      s.pending = { ...s.pending, phase: "extension" };
      this.#save(s.pending);
    }
    this.#emit();
    s.run = await bring.connect(target.folder, s.log);
    if (s.cancelling) s.run.cancel();
    const code = await s.run.exited;
    return s.cancelling && code !== 0 ? 130 : code;
  }

  /**
   * The folder the run was writing to at its current step, as the person sees it and as this
   * app reaches it: the runtime cache, the project folder's parent, or the app's data folder.
   */
  #writing(s: Running): { shown: string; local: string } {
    if (s.step === "runtime") {
      const runtimes = join(this.#deps.dataDir, "runtimes");
      return { shown: runtimes, local: runtimes };
    }
    if (s.step === "finish") return { shown: this.#deps.dataDir, local: this.#deps.dataDir };
    const parent = s.target ? (this.#place(s.target.folder).distribution ? posix.dirname(s.target.folder) : dirname(s.target.folder)) : this.#folder;
    return { shown: parent, local: this.#local(parent) };
  }

  /**
   * Something of ours broke (spawn, a file, the registry): never stay stuck in running.
   * `noSpace`: the folder whose disk was full, for the form's message.
   */
  async #fail(s: Running, error: unknown, noSpace: string | null = null): Promise<void> {
    console.error("create:", error);
    this.#failure = { engine: s.engine, failedStep: s.failedStep };
    s.run?.cancel();
    if (s.pending && (await exists(this.#local(s.pending.folder)))) {
      const pending: PendingCreate = { ...s.pending, phase: s.phase, outcome: "failed", failedStep: s.failedStep, message: s.message };
      await writePending(this.#deps.dataDir, pending).catch(() => {});
      return this.#set(await this.#partial(pending));
    }
    await clearPending(this.#deps.dataDir).catch(() => {});
    this.#set({ kind: "form", error: { kind: "failed", message: null, log: s.log, ...(noSpace ? { cause: { kind: "no-space", folder: noSpace } } : {}) } });
  }

  #save(pending: PendingCreate): void {
    this.#saving = this.#saving.then(() => writePending(this.#deps.dataDir, pending));
  }

  #onEvent(s: Running, event: InstallEvent): void {
    s.stage = advance(s.stage, event);
    if (s.stage !== "preparing") delete s.runtime;
    switch (event.kind) {
      case "checkpoint": {
        const c = event.checkpoint;
        if (s.pending && s.phase === "workflow" && c.id === s.installId && s.installerDigest) {
          const requiresPassword = s.customPassword && !event.accessReady && c.next !== "git" && c.next !== "start";
          this.#save((s.pending = { ...s.pending, checkpoint: c, requiresPassword, installerDigest: s.installerDigest }));
        }
        break;
      }
      case "target": {
        const { folder, slug, port, url } = event;
        if (s.retry) {
          if (folder !== s.target?.folder || slug !== s.target.slug || port !== s.target.port) {
            s.cancelling = true;
            s.run?.cancel();
          }
          break;
        }
        s.target = { folder, slug, port, url };
        s.pending = {
          version: 1,
          name: s.name,
          folder,
          slug,
          port,
          url,
          phase: s.phase,
          outcome: "running",
          failedStep: null,
          message: null,
          log: s.log,
          startedAt: new Date(s.startedAt).toISOString(),
          engine: s.engine,
          ...(s.bring ? { origin: s.bring.origin } : {}),
        };
        this.#save(s.pending);
        break;
      }
      case "phase":
        s.phase = event.phase;
        if (s.pending) this.#save((s.pending = { ...s.pending, phase: event.phase }));
        break;
      case "step-failed":
        s.failedStep ??= event.step;
        break;
      case "result":
        s.verified = event.outcome === "done" && event.phase === "doctor" && s.phase === "doctor";
        s.message = event.message;
        break;
      case "step":
        if (event.step === "start") s.startedServices = true;
        break;
    }
    this.#emitSoon();
  }

  async #finish(s: Running, code: number | null): Promise<void> {
    await this.#saving;
    this.#failure = { engine: s.engine, failedStep: s.failedStep };
    if (code === 0 && s.target && !s.cancelling) return this.#register(s.target, s.name, s.log, s.bring?.origin ?? { kind: "local" });
    if (!s.target || !s.pending || !(await exists(this.#local(s.target.folder)))) {
      // Nothing was created: refused, or stopped before the workflow generated the project.
      await clearPending(this.#deps.dataDir);
      return this.#set({ kind: "form", error: s.cancelling ? null : { kind: "failed", message: s.message, log: s.log } });
    }
    // A rejected retry may be pointing at a changed folder. Never execute project tasks there.
    if (!s.retry || s.startedServices || s.phase === "doctor" || s.phase === "registered") {
      await this.#stopServices(s.target, s.log);
    }
    const checks = s.phase === "doctor" && !s.cancelling ? await doctorChecks(s.log) : [];
    const next = s.phase === "workflow" ? s.pending.checkpoint?.next : null;
    const pending: PendingCreate = {
      ...s.pending,
      phase: s.phase,
      outcome: s.cancelling ? "cancelled" : "failed",
      failedStep: s.failedStep ?? (next === "workflow" ? null : next ?? null),
      message: s.message,
      ...(checks.length ? { checks } : {}),
    };
    await writePending(this.#deps.dataDir, pending);
    this.#set(await this.#partial(pending));
  }

  /**
   * The install's own `up` may already have started the stack (process-compose runs detached,
   * outside install.py's process group), so stop it. A cancel during `up` can leave
   * process-compose starting just after the first `down`, hence the second look at its socket.
   */
  async #stopServices(target: Target, log: string): Promise<void> {
    if (!(await exists(join(this.#local(target.folder), "mise.toml")))) return;
    const mise = this.#deps.mise ?? runMiseTask;
    const place = this.#place(target.folder);
    await mise(place, "down", log).catch(() => -1);
    await new Promise((r) => setTimeout(r, 1500));
    if ((await probeAt(place, socketPath(target.slug, target.port))).kind !== "absent") await mise(place, "down", log).catch(() => -1);
  }

  async #register(target: Target, name: string, log: string, origin: Origin): Promise<void> {
    const folder = await this.#canonical(target.folder);
    const port = parsePortBase(target.port);
    if (!folder || !port) {
      return this.#set({ kind: "form", error: { kind: "failed", message: null, log } });
    }
    let id: EnvironmentId | null = null;
    await updateRegistry(this.#deps.dataDir, (registry) => {
      const same = findByFolder(registry, folder);
      if (same) {
        id = same.id;
        return registry;
      }
      const { distribution } = this.#place(target.folder);
      const environment: Environment = { id: newEnvironmentId(), name, folder, ...(distribution ? { distribution } : {}), port, origin };
      id = environment.id;
      return addEnvironment(registry, environment);
    });
    await clearPending(this.#deps.dataDir);
    await this.#deps.onRegistered(id!);
    this.#set({ kind: "done", id: id!, name });
  }

  /**
   * The rest of an install whose workflow finished: start the stack, then doctor. A Biz one
   * reruns the extensions' connection hooks in between, after installing its extension again in
   * that same environment when its install is incomplete.
   */
  async #resume(pending: PendingCreate, extensionInstalled: boolean): Promise<void> {
    this.#tail = [];
    const origin: Origin = pending.origin ?? { kind: "local" };
    this.#set(await this.#partial(pending, "resuming"));
    const mise = this.#deps.mise ?? runMiseTask;
    const place = this.#place(pending.folder);
    // Before `up`, so the services start with it (an install stopped before its secrets existed: not written).
    const claudeToken = await this.#claudeToken();
    if (claudeToken && (await exists(join(this.#local(pending.folder), "secrets.enc.yaml")))) {
      if (await this.#deps.writeClaudeToken?.(this.#local(pending.folder), claudeToken).catch(() => false)) this.#deps.claudeShared?.();
    }
    await this.#follow(place, pending.log);
    const installed = origin.kind === "biz" && !extensionInstalled
      ? await this.#deps.installExtension?.(place, origin, pending.log).catch(() => -1) ?? -1
      : 0;
    const up = installed === 0 ? await mise(place, "up", pending.log).catch(() => -1) : -1;
    const connected = up === 0 && origin.kind === "biz" ? await mise(place, "connect", pending.log).catch(() => -1) : up;
    const doctor = connected === 0 ? await mise(place, "doctor", pending.log).catch(() => -1) : -1;
    if (doctor === 0) {
      try {
        return await this.#register(pending, pending.name, pending.log, origin);
      } catch (error) {
        console.error("create resume:", error);
      }
    }
    if (up === 0) await this.#stopServices(pending, pending.log);
    const phase = origin.kind === "biz" ? pending.phase : up === 0 ? "doctor" : pending.phase;
    const { checks: _earlier, ...rest } = pending;
    const checks = up === 0 && connected === 0 ? await doctorChecks(pending.log) : [];
    const failed: PendingCreate = { ...rest, outcome: "failed", phase, failedStep: null, message: null, ...(checks.length ? { checks } : {}) };
    await writePending(this.#deps.dataDir, failed);
    this.#set(await this.#partial(failed));
  }

  async #remove(pending: PendingCreate): Promise<void> {
    if (!(await this.#deps.confirmRemove(pending.name, pending.folder))) return;
    this.#set(await this.#partial(pending, "removing"));
    const folder = await this.#canonical(pending.folder);
    // Never move away a folder that is a registered environment, whatever the record says.
    const registered = folder !== null && findByFolder(await readRegistry(this.#deps.dataDir), folder) !== undefined;
    if (folder && !registered) {
      try {
        await this.#stopServices(pending, pending.log);
        if (pending.origin?.kind === "biz") await this.#deps.forget?.(this.#local(folder), pending.origin).catch(() => {});
        await this.#deps.trash(this.#local(folder));
      } catch (error) {
        // No trash on this desktop, or the move failed: keep the record and the choice.
        console.error("create remove:", error);
        return this.#set(await this.#partial(pending));
      }
    }
    await clearPending(this.#deps.dataDir);
    this.#tail = [];
    this.#set({ kind: "form", error: null });
  }
}

/** The error the form shows now, if any. */
function formError(state: State): CreateError | null {
  return state.kind === "form" ? state.error : null;
}

function safeUser(): string {
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

/** The project's own Pi (`mise which pi` in its folder), as its environments get it. */
function miseWhich(folder: string, tool: string, path?: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("mise", ["which", tool], { cwd: folder, env: { ...withoutAppImage(process.env), ...(path ? { PATH: path } : {}) }, timeout: 20_000, windowsHide: true }, (error, stdout) => {
      const found = String(stdout).trim();
      resolve(error || !found ? null : found);
    });
  });
}

/** Doctor's failed checks from the install's log; none when the log cannot be read. */
async function doctorChecks(log: string): Promise<string[]> {
  return doctorFailures(await readFile(log, "utf8").catch(() => ""));
}
