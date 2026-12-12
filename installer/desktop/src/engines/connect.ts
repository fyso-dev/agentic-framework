// The engine step's state and "Conectar Claude" (D100), as a small state machine:
//
//   idle ──connect──▶ signing-in ──token printed / pasted──▶ saving ──▶ saved
//     ▲                   │ exit, timeout, cancel                         │
//     └──── dismiss ◀── failed ◀──────────────────────────────────────────┘ (dismiss)
//
// The token lives in memory only while it is written to every environment's encrypted secrets;
// with no environment yet it stays in memory until the next create takes it. Afterwards new
// environments get it decrypted from one that holds it. It is never logged and never sent to the
// window. No Electron here: the browser, the registry and the processes come in as functions.
import { environmentsConfined } from "../create/confinement.ts";
import type { ClaudeConnectView, EnginesCommand, EnginesView } from "../shared/api.ts";
import { canConnectClaude, engineStates, type EngineStates, type HostEngineFacts } from "./engines.ts";
import { readOutput, setupTokenCommand, spawnSetupToken, validToken, type SetupTokenRun, type SetupTokenSpawn } from "./setup-token.ts";

/** A registered environment the token can be written to (this machine's, not WSL). */
export type ConnectTarget = { readonly id: string; readonly name: string; readonly folder: string; readonly running: boolean };

export type ConnectDeps = {
  readonly platform: NodeJS.Platform;
  /** Whether environments run confined; confinement.ts's default when absent. */
  readonly confined?: boolean;
  readonly path: () => Promise<string>;
  readonly findClaude: (path: string) => Promise<string | null>;
  readonly hostFacts: (path: string, sharedToken: boolean) => Promise<HostEngineFacts>;
  readonly targets: () => Promise<ConnectTarget[]>;
  readonly hasToken: (target: ConnectTarget) => Promise<boolean>;
  readonly passes: (target: ConnectTarget) => Promise<boolean>;
  readonly readToken: (target: ConnectTarget) => Promise<string | null>;
  readonly writeToken: (target: ConnectTarget, token: string) => Promise<boolean>;
  /** Stop and start a running environment so its services read the token. */
  readonly restart: (target: ConnectTarget) => Promise<void>;
  readonly openUrl: (url: string) => Promise<void>;
  readonly onChange: (view: EnginesView) => void;
  readonly spawn?: SetupTokenSpawn;
  readonly timeoutMs?: number;
};

/** Ten minutes for the browser sign-in, as the Fyso Business one gives five. */
const TIMEOUT_MS = 10 * 60_000;
/** Enough for every screen setup-token draws; more is not kept. */
const OUTPUT_LIMIT = 256 * 1024;

export class ClaudeConnect {
  readonly #deps: ConnectDeps;
  #states: EngineStates | null = null;
  #probe: Promise<void> | null = null;
  #claude: ClaudeConnectView = { kind: "idle" };
  #from: "engines" | "card" = "engines";
  #run: SetupTokenRun | null = null;
  #output = "";
  #timer: NodeJS.Timeout | null = null;
  /** A token got while no environment existed, for the next one created. */
  #pending: string | null = null;

  constructor(deps: ConnectDeps) {
    this.#deps = deps;
  }

  get #confined(): boolean {
    return environmentsConfined(this.#deps.platform, this.#deps.confined);
  }

  view(): EnginesView {
    const canConnect = this.#states !== null && canConnectClaude(this.#states.claude, this.#deps.platform, this.#confined);
    return { states: this.#states, checking: this.#probe !== null, canConnectClaude: canConnect, claude: this.#claude, from: this.#from };
  }

  #emit(): void {
    this.#deps.onChange(this.view());
  }

  #set(claude: ClaudeConnectView): void {
    this.#claude = claude;
    this.#emit();
  }

  async command(command: EnginesCommand): Promise<void> {
    switch (command.kind) {
      case "check":
        return this.check();
      case "connect":
        return this.#connect(command.from);
      case "code":
        // One line, as typed: setup-token reads it at its "Paste code here" prompt.
        if (this.#run && /^[\x21-\x7e]{1,512}$/.test(command.code.trim())) this.#run.write(`${command.code.trim()}\r`);
        return;
      case "token":
        if (!validToken(command.token.trim())) return this.#set({ kind: "failed", reason: "invalid" });
        this.#stopRun();
        return this.#save(command.token.trim(), false);
      case "reopen":
        if (this.#claude.kind === "signing-in" && this.#claude.url) await this.#deps.openUrl(this.#claude.url);
        return;
      case "cancel":
        if (this.#claude.kind !== "signing-in") return;
        this.#stopRun();
        return this.#set({ kind: "idle" });
      case "dismiss":
        if (this.#claude.kind === "saved" || this.#claude.kind === "failed") this.#set({ kind: "idle" });
        return;
    }
  }

  /** Look again at what this computer and the environments have. */
  check(): Promise<void> {
    // A repair and the wizard can probe together. Neither may use the previous result.
    if (this.#probe) return this.#probe;
    this.#probe = this.#detect().finally(() => {
      this.#probe = null;
      this.#emit();
    });
    this.#emit();
    return this.#probe;
  }

  async #detect(): Promise<void> {
    try {
      const path = await this.#deps.path();
      const shared = this.#pending !== null || (await this.#holder()) !== null;
      this.#states = engineStates(await this.#deps.hostFacts(path, shared), this.#deps.platform, this.#confined);
    } catch (error) {
      this.#states = null; // A failed probe must not keep a previously ready CLI.
      console.error("engines check:", (error as Error).message);
    }
  }

  /** The first environment that holds the token. */
  async #holder(): Promise<ConnectTarget | null> {
    for (const target of await this.#deps.targets()) if (await this.#deps.hasToken(target)) return target;
    return null;
  }

  /** The token a new environment gets: the one in memory, else one an environment holds. */
  async tokenForNew(): Promise<string | null> {
    if (this.#pending) return this.#pending;
    const holder = await this.#holder();
    return holder ? this.#deps.readToken(holder) : null;
  }

  /** A new environment now holds the token kept in memory. */
  forgetPending(): void {
    this.#pending = null;
  }

  async #connect(from: "engines" | "card"): Promise<void> {
    if (this.#claude.kind === "signing-in" || this.#claude.kind === "saving") return;
    this.#from = from;
    // Another environment already holds one (a card of an environment that lacks it): share it.
    const existing = await this.tokenForNew();
    if (existing) return this.#save(existing, true);
    const path = await this.#deps.path();
    const claude = await this.#deps.findClaude(path);
    if (!claude) return this.#set({ kind: "failed", reason: "missing" });
    const { command, args, env } = setupTokenCommand(this.#deps.platform, claude, { ...process.env, PATH: path });
    this.#output = "";
    this.#set({ kind: "signing-in", url: null, asksCode: false });
    const run = (this.#deps.spawn ?? spawnSetupToken)(command, args, { env, onOutput: (chunk) => this.#onOutput(run, chunk) });
    this.#run = run;
    this.#timer = setTimeout(() => {
      if (this.#run !== run) return;
      this.#stopRun();
      this.#set({ kind: "failed", reason: "timeout" });
    }, this.#deps.timeoutMs ?? TIMEOUT_MS);
    this.#timer.unref();
    void run.exited.then(() => {
      if (this.#run !== run) return; // finished, cancelled or replaced
      this.#stopRun();
      this.#set({ kind: "failed", reason: "exited" });
    });
  }

  #onOutput(run: SetupTokenRun, chunk: string): void {
    if (this.#run !== run) return;
    this.#output = (this.#output + chunk).slice(-OUTPUT_LIMIT);
    const read = readOutput(this.#output);
    if (read.token) {
      this.#stopRun();
      void this.#save(read.token, false);
      return;
    }
    const was = this.#claude;
    if (was.kind === "signing-in" && (was.url !== read.url || was.asksCode !== read.asksCode)) this.#set({ kind: "signing-in", url: read.url, asksCode: read.asksCode });
  }

  #stopRun(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const run = this.#run;
    this.#run = null;
    this.#output = "";
    run?.kill();
  }

  /**
   * Write the token to every environment of this machine (`onlyMissing`: those without one), then
   * restart the running ones whose framework hands it over. With none, keep it for the next create.
   */
  async #save(token: string, onlyMissing: boolean): Promise<void> {
    this.#set({ kind: "saving" });
    const targets = await this.#deps.targets();
    const failed: string[] = [];
    const needsUpdate: string[] = [];
    const restart: ConnectTarget[] = [];
    let holding = 0;
    for (const target of targets) {
      if (onlyMissing && (await this.#deps.hasToken(target))) {
        holding++;
        continue;
      }
      if (!(await this.#deps.writeToken(target, token))) {
        failed.push(target.name);
        continue;
      }
      holding++;
      if (!(await this.#deps.passes(target))) needsUpdate.push(target.name);
      else if (target.running) restart.push(target);
    }
    this.#pending = holding > 0 ? null : token;
    for (const target of restart) void this.#deps.restart(target).catch((error) => console.error(`restart ${target.id}:`, (error as Error).message));
    // The engines first, so the window never shows "saved" next to Claude still unconnected.
    await this.check();
    this.#set(failed.length && holding === 0 && targets.length > 0 ? { kind: "failed", reason: "write" } : { kind: "saved", environments: holding, needsUpdate, failed });
  }

  /** The app is quitting: no sign-in outlives it. */
  stop(): void {
    this.#stopRun();
  }
}
