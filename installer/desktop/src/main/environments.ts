// The main process's view of the environments: read the registry and each stack, keep the
// app's own start and stop in flight, and tell the window and the tray when anything changed.
import { stat } from "node:fs/promises";
import { findById, removeEnvironment, type Environment, type EnvironmentId } from "../registry/model.ts";
import { readRegistry, updateRegistry } from "../registry/store.ts";
import { bizSocket, checkAccess, type Access } from "../environments/access.ts";
import { runMiseTask } from "../environments/mise.ts";
import { probeAt, toProbe } from "../environments/probe.ts";
import { projectInfo, readProjectInfo, type ProjectInfo, type SignIn } from "../environments/project.ts";
import { buildSnapshot, type Observed } from "../environments/snapshot.ts";
import { askSocketsInWsl, localFolder, runningDistributions } from "../environments/wsl.ts";
import type { Activity } from "../environments/state.ts";
import type { NoticePlace } from "../notices/poller.ts";
import type { ActionKind, Snapshot } from "../shared/api.ts";

const POLL_MS = 2000;
/** How old a running Biz environment's access answer may get before it is asked again. */
export const ACCESS_TTL_MS = 60_000;

export type Shell = {
  /** Open the environment's panel in the app, signed in (panel-windows.ts). */
  /** `latest`: false once a later switch started (panel-toolbar.ts); then the panel does not open. */
  /** `hash`: the panel's own address to show once it is open (a clicked notification). */
  readonly panel: (environment: Environment, name: string, panelUrl: string, signIn: SignIn, latest?: () => boolean, hash?: string) => Promise<void>;
  readonly folder: (folder: string) => Promise<void>;
  /** Ask the person before taking an environment off the list; true to go ahead. */
  readonly confirmRemove: (name: string, folder: string) => Promise<boolean>;
};

const exists = (path: string) => stat(path).then(() => true, () => false);

export type Observers = {
  /** The WSL distributions running now (lower case); only asked when an environment lives in one. */
  readonly running: () => Promise<ReadonlySet<string>>;
  /** GET /processes on each socket inside a distribution, in one call. */
  readonly askInWsl: (distribution: string, sockets: readonly string[]) => Promise<Parameters<typeof toProbe>[0][]>;
  /** The project's own files, and whether its folder is there. */
  readonly look: (environment: Environment) => Promise<{ info: ProjectInfo; folderExists: boolean }>;
};

const OBSERVERS: Observers = {
  running: runningDistributions,
  askInWsl: (distribution, sockets) => askSocketsInWsl(distribution, sockets, "/processes", 2000),
  look: async (environment) => {
    const [info, folderExists] = await Promise.all([readProjectInfo(environment), exists(localFolder(environment))]);
    return { info, folderExists };
  },
};

/**
 * Each environment with what its files and its stack say. One in a WSL distribution that is not
 * running is stopped, read from the registry alone: nothing here starts WSL (Windows).
 */
export async function observe(environments: readonly Environment[], observers: Observers = OBSERVERS): Promise<Observed[]> {
  const running = environments.some((e) => e.distribution) ? await observers.running() : new Set<string>();
  const observed = await Promise.all(
    environments.map(async (environment) => {
      if (environment.distribution && !running.has(environment.distribution.toLowerCase())) {
        const info = projectInfo(environment, { answers: null, panelProject: null });
        return { environment, info, folderExists: true, probe: { kind: "absent" as const } };
      }
      const { info, folderExists } = await observers.look(environment);
      return { environment, info, folderExists, probe: environment.distribution ? null : await probeAt(environment, info.socket) };
    }),
  );
  // A distribution's stacks are asked together.
  for (const distribution of new Set(observed.filter((o) => o.probe === null).map((o) => o.environment.distribution!))) {
    const mine = observed.filter((o) => o.probe === null && o.environment.distribution === distribution);
    const answers = await observers.askInWsl(distribution, mine.map((o) => o.info.socket));
    mine.forEach((o, i) => (o.probe = toProbe(answers[i] ?? { kind: "absent" })));
  }
  return observed as Observed[];
}

export class Environments {
  #snapshot: Snapshot;
  #serialized = "";
  readonly #activities = new Map<string, Activity>();
  /** Each running Biz environment's last access answer, and when it was asked. */
  readonly #access = new Map<string, { access: Access; at: number }>();
  readonly #asking = new Set<string>();
  #timer: NodeJS.Timeout | null = null;
  readonly dir: string;
  readonly traySupported: boolean;
  readonly shell: Shell;
  readonly onChange: (snapshot: Snapshot) => void;
  readonly check: (socket: string, distribution?: string, folder?: string) => Promise<Access>;
  readonly observers: Observers;
  /** D100: whether this computer's Claude login is a file confined environments reach. */
  readonly claudeLogin: () => Promise<boolean>;
  readonly claudeApplies: boolean;
  /** The WSL distribution of each environment that has one, from the last refresh. */
  #distributions = new Map<string, string>();
  /** Each environment's folder, from the last refresh (native Windows reads the extension's address there). */
  #folders = new Map<string, string>();
  readonly now: () => number;

  constructor(
    dir: string,
    traySupported: boolean,
    shell: Shell,
    onChange: (snapshot: Snapshot) => void,
    {
      check = checkAccess,
      now = Date.now,
      observers = OBSERVERS,
      claudeLogin = async () => true,
      claudeApplies = false,
    }: {
      check?: (socket: string, distribution?: string, folder?: string) => Promise<Access>;
      now?: () => number;
      observers?: Observers;
      claudeLogin?: () => Promise<boolean>;
      claudeApplies?: boolean;
    } = {},
  ) {
    this.dir = dir;
    this.traySupported = traySupported;
    this.shell = shell;
    this.onChange = onChange;
    this.check = check;
    this.now = now;
    this.observers = observers;
    this.claudeLogin = claudeLogin;
    this.claudeApplies = claudeApplies;
    this.#snapshot = { environments: [], traySupported, error: null };
  }

  get snapshot(): Snapshot {
    return this.#snapshot;
  }

  async refresh(): Promise<Snapshot> {
    let next: Snapshot;
    try {
      const registry = await readRegistry(this.dir);
      const observed = await observe(registry.environments, this.observers);
      this.#distributions = new Map(registry.environments.flatMap((e) => (e.distribution ? [[e.id, e.distribution] as const] : [])));
      this.#folders = new Map(registry.environments.map((e) => [e.id, e.folder] as const));
      const answers = new Map([...this.#access].map(([id, a]) => [id, a.access]));
      const claudeHost = { applies: this.claudeApplies, login: this.claudeApplies ? await this.claudeLogin() : true };
      next = buildSnapshot(observed, this.#activities, this.traySupported, answers, claudeHost);
    } catch (error) {
      next = { environments: [], traySupported: this.traySupported, error: (error as Error).message };
    }
    const serialized = JSON.stringify(next);
    if (serialized !== this.#serialized) {
      this.#serialized = serialized;
      this.#snapshot = next;
      this.onChange(next);
    }
    this.#askAccess();
    return this.#snapshot;
  }

  /**
   * Ask the extension of every running Biz environment whose answer is missing or old, in the
   * background: the list never waits for Biz. A stopped one forgets its answer (unknown again).
   */
  #askAccess(): void {
    const running = new Set(this.#snapshot.environments.filter((e) => e.access !== null).map((e) => e.id));
    for (const id of this.#access.keys()) if (!running.has(id)) this.#access.delete(id);
    for (const e of this.#snapshot.environments) {
      if (!running.has(e.id) || this.#asking.has(e.id)) continue;
      const last = this.#access.get(e.id);
      if (last && this.now() - last.at < ACCESS_TTL_MS) continue;
      this.#asking.add(e.id);
      const distribution = this.#distributions.get(e.id);
      const folder = this.#folders.get(e.id);
      void (distribution
        ? this.check(bizSocket(e.port), distribution)
        : process.platform === "win32" && folder
          ? this.check(bizSocket(e.port), undefined, folder)
          : this.check(bizSocket(e.port))
      )
        .catch((): Access => "unknown")
        .then(async (access) => {
          this.#asking.delete(e.id);
          this.#access.set(e.id, { access, at: this.now() });
          await this.refresh();
        });
    }
  }

  /**
   * The Fyso Business environments with something running, and where each one's extension answers.
   * One that is coming up or partly down counts: its extension may well answer, and a stack that
   * misses one check must not lose what it said.
   */
  bizPlaces(): NoticePlace[] {
    return this.#snapshot.environments
      .filter((e) => e.origin === "biz" && (e.state === "running" || e.state === "starting" || e.state === "failed"))
      .map((e) => ({ id: e.id, socket: bizSocket(e.port), distribution: this.#distributions.get(e.id), folder: e.folder }));
  }

  /** Poll the stacks until stop(); each round starts after the previous one ends. */
  start(): void {
    const tick = async () => {
      await this.refresh();
      this.#timer = setTimeout(tick, POLL_MS);
    };
    this.#timer = setTimeout(tick, POLL_MS);
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
  }

  async #project(id: string): Promise<{ environment: Environment; folder: string; name: string; info: ProjectInfo } | null> {
    const environment = findById(await readRegistry(this.dir), id);
    return environment ? { environment, folder: environment.folder, name: environment.name, info: await readProjectInfo(environment) } : null;
  }

  /** An environment's panel address, or null when it is not in the registry. */
  async panelUrl(id: string): Promise<string | null> {
    return (await this.#project(id))?.info.panelUrl ?? null;
  }

  /**
   * "Copy password" is the main process's own (main.ts): it touches the clipboard. `latest`
   * reaches the panel opening of a switch (panel-toolbar.ts), and so does `hash`.
   */
  async act(kind: Exclude<ActionKind, "copy-password">, id: string, latest?: () => boolean, hash?: string): Promise<void> {
    const project = await this.#project(id);
    if (!project) return;
    if (kind === "open-panel") return this.shell.panel(project.environment, project.name, project.info.panelUrl, project.info.signIn, latest, hash);
    if (kind === "open-folder") return this.shell.folder(localFolder(project.environment));
    if (kind === "remove") return this.#remove(id, project);
    const activity = this.#activities.get(id);
    if (activity?.kind === "starting" || activity?.kind === "stopping") return;
    const task = kind === "start" ? "up" : "down";
    this.#activities.set(id, { kind: kind === "start" ? "starting" : "stopping" });
    await this.refresh();
    const code = await runMiseTask(project.environment, task, project.info.log).catch(() => -1);
    if (code === 0) this.#activities.delete(id);
    else this.#activities.set(id, { kind: "failed", task, code });
    await this.refresh();
  }

  /**
   * Stop and start a running environment, so its services read secrets changed since they
   * started (process-compose keeps the environment of its first start). Shown on its card.
   */
  async restart(id: string): Promise<void> {
    const project = await this.#project(id);
    const activity = this.#activities.get(id);
    if (!project || activity?.kind === "starting" || activity?.kind === "stopping") return;
    this.#activities.set(id, { kind: "stopping" });
    await this.refresh();
    const down = await runMiseTask(project.environment, "down", project.info.log).catch(() => -1);
    this.#activities.set(id, { kind: "starting" });
    await this.refresh();
    const code = down === 0 ? await runMiseTask(project.environment, "up", project.info.log).catch(() => -1) : down;
    if (code === 0) this.#activities.delete(id);
    else this.#activities.set(id, { kind: "failed", task: down === 0 ? "up" : "down", code });
    await this.refresh();
  }

  /** Off the list only: the folder stays, and nothing running is left behind. */
  async #remove(id: string, project: { folder: string; name: string }): Promise<void> {
    const removable = async () => (await this.refresh()).environments.find((e) => e.id === id)?.can.remove === true;
    if (!(await removable())) return;
    // Asked again after the dialog: the person may have started it from the tray meanwhile.
    if (!(await this.shell.confirmRemove(project.name, project.folder)) || !(await removable())) return;
    await updateRegistry(this.dir, (r) => (findById(r, id) ? removeEnvironment(r, id as EnvironmentId) : r));
    this.#activities.delete(id);
    await this.refresh();
  }
}
