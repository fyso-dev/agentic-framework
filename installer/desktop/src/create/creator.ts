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
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import { addEnvironment, findByFolder, parsePortBase, reservedPortBlocks, type CanonicalFolder, type Environment, type EnvironmentId, type Origin } from "../registry/model.ts";
import { canonicalFolder } from "../registry/legacy.ts";
import { newEnvironmentId, readRegistry, updateRegistry } from "../registry/store.ts";
import { runMiseTask, withoutAppImage, type MiseTask } from "../environments/mise.ts";
import { probeAt } from "../environments/probe.ts";
import { localFolder, runWsl, WSL_DISTRIBUTION, wslArgs, type Place } from "../environments/wsl.ts";
import { socketPath } from "../environments/project.ts";
import type { CreateCommand, CreateError, CreateView } from "../shared/api.ts";
import type { Bring } from "../biz/flow.ts";
import { advance, doctorFailures, stagesFor, type InstallEvent, type Phase, type Stage, type Target } from "./events.ts";
import { runInstall, type InstallRun, type Spawn } from "./installer.ts";
import { atLaunch, canResume, clearPending, readPending, writePending, type PendingCreate } from "./pending.ts";
import { chooseTarget, runNativeInstall, type NativeInstallOptions, type TemplatePin } from "./native-install.ts";
import { missingNative, missingPrerequisites, prerequisitesFix, type HostFacts, type NativeFacts } from "./preflight.ts";
import { parseForm, requestLine, type CreateForm, type InstallSource } from "./request.ts";

const TAIL_LINES = 20;

/**
 * Windows without WSL (D99, ADR 0005): the framework owner's scripts create the environment on
 * this machine instead of install.py. A Fyso Business environment then gets its connection step
 * as on Linux and macOS (the extension runs natively there too).
 */
export type NativeCreate = {
  readonly template: TemplatePin & { readonly dev?: boolean };
  /** The folder with Install-FysoNativeTools.ps1 and its siblings. */
  readonly scripts: string;
  /** Null skips the preflight (development only, see main.ts). */
  readonly facts: ((folder: string) => Promise<NativeFacts>) | null;
  readonly openDocs: () => Promise<void>;
  /** Tests: the port block check and the install itself. */
  readonly blockFree?: (port: number) => Promise<boolean>;
  readonly run?: (options: NativeInstallOptions) => Promise<InstallRun>;
};

export type CreatorDeps = {
  readonly dataDir: string;
  /** Folder with the staged install.py, its locales and the workflow (installer/qt/build.py). */
  readonly resources: string;
  readonly lang: "es" | "en";
  readonly source: InstallSource;
  readonly platform: NodeJS.Platform;
  /** The PATH the install runs with (the person's login PATH). */
  readonly path: () => Promise<string>;
  /** Null skips the preflight (development only, see main.ts). */
  readonly hostFacts: ((path: string) => Promise<HostFacts>) | null;
  readonly chooseFolder: (current: string) => Promise<string | null>;
  readonly confirmRemove: (name: string, folder: string) => Promise<boolean>;
  readonly trash: (folder: string) => Promise<void>;
  readonly mise?: (place: Place, task: MiseTask, log: string) => Promise<number>;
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
  readonly onRegistered: (id: EnvironmentId) => Promise<void>;
  /** The Fyso Business environment the person chose, taken once the form is valid. */
  readonly takeBring?: () => Bring | null;
  /** Whether a Biz partial install got its extension (then it can resume). */
  readonly extensionInstalled?: (folder: string) => Promise<boolean>;
  /** Revoke the grant a Biz partial install holds before its folder goes to the trash. */
  readonly forget?: (folder: string, origin: Origin) => Promise<void>;
  readonly onChange: (view: CreateView) => void;
  /** Windows without WSL; then `distribution` is null and `resources` is not used. */
  readonly native?: NativeCreate | null;
};

type Running = {
  readonly kind: "running";
  readonly name: string;
  readonly startedAt: number;
  readonly log: string;
  readonly bring: Bring | null;
  readonly native: boolean;
  stage: Stage;
  phase: Phase;
  cancelling: boolean;
  target: Target | null;
  pending: PendingCreate | null;
  failedStep: string | null;
  message: string | null;
  run: InstallRun | null;
};

type State =
  | { readonly kind: "form"; readonly error: CreateError | null }
  | Running
  | { readonly kind: "done"; readonly id: EnvironmentId; readonly name: string }
  | {
      readonly kind: "partial";
      readonly pending: PendingCreate;
      readonly folderExists: boolean;
      readonly extensionInstalled: boolean;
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

  constructor(deps: CreatorDeps) {
    this.#deps = deps;
    this.#folder = deps.defaultFolder ?? join(homedir(), "Fyso");
  }

  /**
   * A folder of this flow (a Linux path inside the distribution on Windows) where it lives. With
   * native Windows, an unfinished install an earlier app left in WSL keeps its Linux path there.
   */
  #place(folder: string): Place {
    const fromWsl = this.#deps.native && process.platform === "win32" && folder.startsWith("/");
    const distribution = this.#deps.distribution ?? (fromWsl ? WSL_DISTRIBUTION : undefined);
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
  }

  /** The folder of the unfinished install, so the launch reconcile leaves it out. */
  static async unfinishedFolders(dataDir: string): Promise<string[]> {
    const pending = await readPending(dataDir);
    return pending ? [pending.folder] : [];
  }

  get busy(): boolean {
    return this.#state.kind === "running" || (this.#state.kind === "partial" && this.#state.busy !== null);
  }

  view(): CreateView {
    const s = this.#state;
    switch (s.kind) {
      case "form":
        return { kind: "form", folder: this.#folder, devSource: this.#devSource(), windowsNative: Boolean(this.#deps.native), error: s.error };
      case "running":
        return {
          kind: "running",
          name: s.name,
          folder: s.target?.folder ?? null,
          stage: s.stage,
          stages: stagesFor(s.bring !== null),
          startedAt: s.startedAt,
          cancelling: s.cancelling,
          windowsNative: s.native,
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
          log: p.log,
          canResume: canResume(p, s.folderExists, s.extensionInstalled),
          busy: s.busy,
          tail: this.#tail,
        };
      }
    }
  }

  #devSource(): string | null {
    const native = this.#deps.native?.template;
    if (native) return native.dev ? `${native.source} @ ${native.ref ?? "main"}` : null;
    return this.#deps.source.dev ? `${this.#deps.source.source} @ ${this.#deps.source.ref}` : null;
  }

  async #partial(pending: PendingCreate, busy: "resuming" | "removing" | null = null): Promise<State> {
    const folderExists = await exists(this.#local(pending.folder));
    const extensionInstalled = pending.origin?.kind === "biz" && folderExists && (await this.#deps.extensionInstalled?.(this.#local(pending.folder))) === true;
    return { kind: "partial", pending, folderExists, extensionInstalled, busy };
  }

  #set(state: State): void {
    this.#state = state;
    this.#emit();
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
        if (s.kind === "form") await this.#start(command.form, command.origin);
        return;
      case "cancel":
        if (s.kind === "running" && !s.cancelling) {
          s.cancelling = true;
          this.#emit();
          s.run?.cancel();
        }
        return;
      case "resume":
        if (s.kind === "partial" && !s.busy && canResume(s.pending, s.folderExists, s.extensionInstalled)) await this.#resume(s.pending);
        return;
      case "remove":
        if (s.kind === "partial" && !s.busy) await this.#remove(s.pending);
        return;
      case "reset":
        if (s.kind === "done" || s.kind === "form") this.#set({ kind: "form", error: null });
        return;
      case "open-docs":
        await this.#deps.native?.openDocs();
        return;
    }
  }

  /** Cancel a running install and wait for its cleanup (the app is quitting). */
  async shutdown(): Promise<void> {
    if (this.#state.kind === "running") await this.command({ kind: "cancel" });
    await this.#finished;
  }

  async #start(raw: CreateForm, origin: "local" | "biz"): Promise<void> {
    const parsed = parseForm(raw, this.#folder);
    if (!parsed.ok) return this.#set({ kind: "form", error: { kind: "invalid", fields: parsed.fields } });
    if (this.#deps.native) return this.#startNative(parsed.form, this.#deps.native, origin);
    const path = await this.#deps.path();
    if (this.#deps.hostFacts) {
      const missing = missingPrerequisites(this.#deps.platform, await this.#deps.hostFacts(path));
      if (missing.length) return this.#set({ kind: "form", error: { kind: "prerequisites", missing, fix: prerequisitesFix(this.#deps.platform) } });
    }
    const script = join(this.#deps.resources, "install.py");
    if (!(await access(script).then(() => true, () => false))) return this.#set({ kind: "form", error: { kind: "resources" } });
    // Taken last: from here on the creator owns the Biz grant and must hand it over or revoke it.
    const bring = origin === "biz" ? (this.#deps.takeBring?.() ?? null) : null;
    if (origin === "biz" && !bring) return this.#set({ kind: "form", error: { kind: "biz-expired" } });
    const registry = await readRegistry(this.#deps.dataDir);
    const hostPorts = (await this.#deps.hostListeners?.().catch(() => [])) ?? [];
    const excludedPorts = [...reservedPortBlocks(registry).flatMap((b) => [b.first, b.last]), ...hostPorts];
    const command = await this.#installCommand(script);
    if (!command) return this.#set({ kind: "form", error: { kind: "resources" } });
    const startedAt = Date.now();
    const log = join(this.#deps.dataDir, "logs", `create-${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.log`);
    const running: Running = {
      kind: "running",
      name: parsed.form.name,
      startedAt,
      log,
      bring,
      native: false,
      stage: "preparing",
      phase: "prepare",
      cancelling: false,
      target: null,
      pending: null,
      failedStep: null,
      message: null,
      run: null,
    };
    this.#tail = [];
    this.#set(running);
    let finish!: () => void;
    this.#finished = new Promise((resolve) => (finish = resolve));
    try {
      running.run = await runInstall({
        ...command,
        request: requestLine(parsed.form, { folder: this.#folder, lang: this.#deps.lang, source: this.#deps.source, excludedPorts, wsl: Boolean(this.#deps.distribution) }),
        env: { ...withoutAppImage(process.env), PATH: path },
        log,
        onEvent: (event) => this.#onEvent(running, event),
        onLine: (line) => {
          this.#tail = [...this.#tail, line].slice(-TAIL_LINES);
          this.#emitSoon();
        },
        ...(this.#deps.spawn ? { spawn: this.#deps.spawn } : {}),
      });
      if (running.cancelling) running.run.cancel(); // cancelled while it was being spawned
      const code = await running.run.exited;
      await this.#finish(running, code === 0 && running.target && bring && !running.cancelling ? await this.#connect(running, running.target, bring) : code);
    } catch (error) {
      await this.#fail(running, error);
    } finally {
      await bring?.release().catch(() => {}); // no-op once the grant was handed to the project
      finish();
    }
  }

  /**
   * Windows without WSL: the preflight, a folder and port block chosen here (install.py chooses
   * its own), then the owner's scripts and the project's tasks (native-install.ts). The same
   * running, partial and done states follow as with install.py.
   */
  async #startNative(form: CreateForm, native: NativeCreate, origin: "local" | "biz"): Promise<void> {
    const parent = this.#folder;
    if (native.facts) {
      const missing = missingNative(await native.facts(parent));
      if (missing.length) return this.#set({ kind: "form", error: { kind: "prerequisites", missing, fix: "windows" } });
    }
    if (!(await exists(join(native.scripts, "Install-FysoNativeTools.ps1")))) return this.#set({ kind: "form", error: { kind: "resources" } });
    const registry = await readRegistry(this.#deps.dataDir);
    const excludedPorts = reservedPortBlocks(registry).flatMap((b) => [b.first, b.last]);
    const target = await chooseTarget(form, parent, excludedPorts, native.blockFree);
    if (!target) return this.#set({ kind: "form", error: { kind: "prerequisites", missing: ["ports"], fix: "windows" } });
    // Taken last, as on the install.py path: from here on the creator owns the Biz grant.
    const bring = origin === "biz" ? (this.#deps.takeBring?.() ?? null) : null;
    if (origin === "biz" && !bring) return this.#set({ kind: "form", error: { kind: "biz-expired" } });
    const startedAt = Date.now();
    const log = join(this.#deps.dataDir, "logs", `create-${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.log`);
    const running: Running = {
      kind: "running",
      name: form.name,
      startedAt,
      log,
      bring,
      native: true,
      stage: "preparing",
      phase: "prepare",
      cancelling: false,
      target: null,
      pending: null,
      failedStep: null,
      message: null,
      run: null,
    };
    this.#tail = [];
    this.#set(running);
    let finish!: () => void;
    this.#finished = new Promise((resolve) => (finish = resolve));
    try {
      running.run = await (native.run ?? runNativeInstall)({
        form,
        target,
        template: native.template,
        dataDir: this.#deps.dataDir,
        log,
        onEvent: (event) => this.#onEvent(running, event),
        onLine: (line) => {
          this.#tail = [...this.#tail, line].slice(-TAIL_LINES);
          this.#emitSoon();
        },
        ...(this.#deps.spawn ? { spawn: this.#deps.spawn } : {}),
        script: (name) => join(native.scripts, name),
      });
      if (running.cancelling) running.run.cancel();
      const code = await running.run.exited;
      await this.#finish(running, code === 0 && bring && !running.cancelling ? await this.#connect(running, running.target ?? target, bring) : code);
    } catch (error) {
      await this.#fail(running, error);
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
    if (!distribution) return { command: "python3", args: [script, "--watch-stdin"] };
    const converted = await runWsl(wslArgs(distribution, null, ["wslpath", "-u", script]), { timeoutMs: 30_000 });
    const linuxScript = converted.stdout.toString("utf8").trim();
    if (converted.code !== 0 || !linuxScript.startsWith("/")) return null;
    return { command: "wsl.exe", args: wslArgs(distribution, null, ["python3", linuxScript, "--watch-stdin"]) };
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

  /** Something of ours broke (spawn, a file, the registry): never stay stuck in running. */
  async #fail(s: Running, error: unknown): Promise<void> {
    console.error("create:", error);
    s.run?.cancel();
    if (s.pending && (await exists(this.#local(s.pending.folder)))) {
      const pending: PendingCreate = { ...s.pending, phase: s.phase, outcome: "failed", failedStep: s.failedStep, message: s.message };
      await writePending(this.#deps.dataDir, pending).catch(() => {});
      return this.#set(await this.#partial(pending));
    }
    await clearPending(this.#deps.dataDir).catch(() => {});
    this.#set({ kind: "form", error: { kind: "failed", message: null, log: s.log } });
  }

  #save(pending: PendingCreate): void {
    this.#saving = this.#saving.then(() => writePending(this.#deps.dataDir, pending));
  }

  #onEvent(s: Running, event: InstallEvent): void {
    s.stage = advance(s.stage, event);
    switch (event.kind) {
      case "target": {
        const { folder, slug, port, url } = event;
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
        s.message = event.message;
        break;
      case "step":
        break;
    }
    this.#emitSoon();
  }

  async #finish(s: Running, code: number | null): Promise<void> {
    await this.#saving;
    if (code === 0 && s.target) return this.#register(s.target, s.name, s.log, s.bring?.origin ?? { kind: "local" });
    if (!s.target || !s.pending || !(await exists(this.#local(s.target.folder)))) {
      // Nothing was created: refused, or stopped before the workflow generated the project.
      await clearPending(this.#deps.dataDir);
      return this.#set({ kind: "form", error: s.cancelling ? null : { kind: "failed", message: s.message, log: s.log } });
    }
    await this.#stopServices(s.target, s.log);
    const checks = s.phase === "doctor" && !s.cancelling ? await doctorChecks(s.log) : [];
    const pending: PendingCreate = {
      ...s.pending,
      phase: s.phase,
      outcome: s.cancelling ? "cancelled" : "failed",
      failedStep: s.failedStep,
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
      const distribution = this.#place(folder).distribution;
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
   * whose extension is installed reruns the extensions' connection hooks in between.
   */
  async #resume(pending: PendingCreate): Promise<void> {
    this.#tail = [];
    const origin: Origin = pending.origin ?? { kind: "local" };
    this.#set(await this.#partial(pending, "resuming"));
    const mise = this.#deps.mise ?? runMiseTask;
    const place = this.#place(pending.folder);
    const up = await mise(place, "up", pending.log).catch(() => -1);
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

/** Doctor's failed checks from the install's log; none when the log cannot be read. */
async function doctorChecks(log: string): Promise<string[]> {
  return doctorFailures(await readFile(log, "utf8").catch(() => ""));
}
