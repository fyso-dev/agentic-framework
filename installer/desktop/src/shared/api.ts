// What the main process shows the window and the tray. The renderer (plain JS, checked by
// tsc through JSDoc) imports these types only. It may show a folder, but sends back only
// environment ids and create commands, never a folder or a URL.
import type { Resource } from "i18next";
import type { Phase, Stage } from "../create/events.ts";
import type { Missing, PrerequisitesFix } from "../create/preflight.ts";
import type { CreateForm, Engine, FormField } from "../create/request.ts";
import type { Access } from "../environments/access.ts";
import type { SignIn } from "../environments/project.ts";
import type { RunState } from "../environments/state.ts";
import type { BizCommand, BizFailureReason, BizView } from "../biz/flow.ts";
import type { BizDepartment, BizProject } from "../biz/reading.ts";
import type { EngineState, EngineStates } from "../engines/engines.ts";

export type { SignIn };
export type { Access, BizCommand, BizDepartment, BizFailureReason, BizProject, BizView, CreateForm, Engine, EngineState, EngineStates, FormField, Missing, Phase, RunState, Stage };

export type ActionKind = "start" | "stop" | "open-panel" | "open-folder" | "copy-password" | "remove";
export const ACTION_KINDS: readonly ActionKind[] = ["start", "stop", "open-panel", "open-folder", "copy-password", "remove"];

/**
 * What "Copy password" did. The password itself never reaches the window: the main process
 * writes it to the clipboard. `user` is the panel user to sign in with.
 */
export type PasswordCopy =
  /** `clearSeconds`: the clipboard drops it after that long, unless something else was copied. */
  | { readonly id: string; readonly kind: "copied"; readonly user: string; readonly clearSeconds: number }
  /** Created before projects kept their passwords (D64). */
  | { readonly id: string; readonly kind: "not-stored"; readonly user: string }
  /** The project signs in through a login service shared with other projects. */
  | { readonly id: string; readonly kind: "shared" }
  | { readonly id: string; readonly kind: "failed" };

export type EnvironmentView = {
  readonly id: string;
  readonly name: string;
  readonly port: number;
  readonly origin: "local" | "biz";
  /** A Fyso Business environment's organization (its display name when known). Null when local. */
  readonly organization: { readonly slug: string; readonly name: string | null } | null;
  readonly state: RunState;
  /** Shown, never sent back (for a folder that went missing). */
  readonly folder: string;
  /**
   * A running Fyso Business environment's access, as its extension last reported it
   * (`checking` until the first answer). Null for a local or stopped one: unknown, not guessed.
   */
  readonly access: Access | "checking" | null;
  /**
   * `biz`: the panel signs in with Fyso Business, so "Copy password" is not offered (D99).
   * `password` also when unknown (a WSL environment read while its distribution is stopped).
   */
  readonly signIn: SignIn;
  /** The log the start and stop commands write, shown when one fails. */
  readonly log: string;
  /** The last start or stop failed because mise is not installed. */
  readonly miseMissing: boolean;
  /**
   * Its bots use Claude and it has no login they can reach (`not-connected`), or it holds the
   * token but its framework is too old to hand it over (`needs-update`). Null: nothing to say.
   */
  readonly claude: "not-connected" | "needs-update" | null;
  readonly can: { readonly start: boolean; readonly stop: boolean; readonly openPanel: boolean; readonly remove: boolean };
};

export type Snapshot = {
  readonly environments: readonly EnvironmentView[];
  /** False where the desktop has no tray area: the window is then the whole app. */
  readonly traySupported: boolean;
  /** Set when the registry cannot be read; the list is then empty on purpose. */
  readonly error: string | null;
};

/** The window's texts; `defaults` holds the values every text may use, such as {{app}} (i18n.ts). */
export type Texts = { readonly lng: string; readonly resources: Resource; readonly defaults: { readonly app: string } };

export type View = "list" | "new";

/** Why the create form could not start, or why an install that created nothing failed. */
export type CreateError =
  | { readonly kind: "invalid"; readonly fields: readonly FormField[] }
  | {
      readonly kind: "prerequisites";
      readonly missing: readonly Missing[];
      readonly fix: PrerequisitesFix;
      /** macOS: Apple's installer of the Command Line Tools was opened from the app. */
      readonly cltInstallStarted?: boolean;
    }
  | { readonly kind: "resources" }
  /** The Fyso Business sign-in or choice was no longer there when the form was sent. */
  | { readonly kind: "biz-expired" }
  | { readonly kind: "failed"; readonly message: string | null; readonly log: string; readonly cause?: FailureCause };

/** Why a failed create failed, when the app can tell: the disk of `folder` was full (ENOSPC). */
export type FailureCause = { readonly kind: "no-space"; readonly folder: string };

/**
 * Why "Que lo arregle <engine>" (D109) is not offered: still looking, the engine's own state
 * (EngineState other than ready), its command not found, or a project inside a WSL distribution.
 */
export type FixUnavailable = "checking" | "missing" | "signed-out" | "keychain" | "not-found" | "wsl";

/** The agent's run on a failed create. Its report is already redacted by the app. */
export type FixRunView =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly lines: readonly string[]; readonly cancelling: boolean }
  | {
      readonly kind: "done";
      readonly title: string;
      readonly report: string;
      /** gh is found and signed in: "Publicar en GitHub" creates the issue itself. */
      readonly publishable: boolean;
      /** Why not: then "Abrir en GitHub" opens GitHub's new-issue page instead. */
      readonly reason: "no-gh" | "unauthenticated" | null;
      readonly lines: readonly string[];
    }
  | { readonly kind: "failed"; readonly reason: "no-report" | "spawn" | "cancelled"; readonly lines: readonly string[] };

export type PublishView =
  | { readonly kind: "idle" }
  | { readonly kind: "publishing" }
  | { readonly kind: "published"; readonly url: string }
  /** gh refused; `message` is its own (redacted) words. */
  | { readonly kind: "failed"; readonly message: string }
  /** GitHub's new-issue page was opened; `truncated`: the body did not fit the URL whole. */
  | { readonly kind: "opened"; readonly truncated: boolean };

export type FixView = {
  /** The engine the person chose for this environment. */
  readonly engine: Engine;
  /** Null: offered. */
  readonly unavailable: FixUnavailable | null;
  readonly run: FixRunView;
  readonly publish: PublishView;
  /** "Copiar informe" put the report in the clipboard. */
  readonly copied: boolean;
};

export type RuntimeProgress =
  | { readonly kind: "checking" | "cached" | "verifying" | "extracting" }
  | { readonly kind: "downloading"; readonly received: number; readonly total: number | null };

/**
 * Creating a local environment (plan step F3). Folders are shown, never sent back: the main
 * process owns the folder (native dialog) and the partial install it may remove.
 */
export type CreateView =
  | {
      readonly kind: "form";
      readonly folder: string;
      readonly devSource: string | null;
      readonly error: CreateError | null;
      /** With a `failed` error: the agent that can look at it (D109). */
      readonly fix?: FixView;
    }
  | {
      readonly kind: "running";
      readonly name: string;
      readonly folder: string | null;
      readonly stage: Stage;
      /** The stages this install goes through (a Biz environment adds `connecting`). */
      readonly stages: readonly Stage[];
      /** Epoch milliseconds, for the elapsed time. */
      readonly startedAt: number;
      readonly cancelling: boolean;
      readonly runtime?: RuntimeProgress;
      readonly tail: readonly string[];
    }
  | { readonly kind: "done"; readonly id: string; readonly name: string }
  | {
      readonly kind: "partial";
      readonly name: string;
      readonly folder: string;
      readonly reason: "failed" | "cancelled" | "interrupted";
      readonly phase: Phase;
      readonly failedStep: string | null;
      readonly message: string | null;
      /** The checks doctor failed (its own English lines), when the install stopped at doctor. */
      readonly checks: readonly string[];
      readonly log: string;
      readonly canResume: boolean;
      readonly busy: "resuming" | "removing" | null;
      readonly tail: readonly string[];
      /** With reason `failed`: the agent that can look at it (D109). */
      readonly fix?: FixView;
    };

export type CreateCommand =
  | { readonly kind: "choose-folder" }
  | { readonly kind: "start"; readonly form: CreateForm; readonly origin: "local" | "biz" }
  | { readonly kind: "cancel" }
  | { readonly kind: "resume" }
  | { readonly kind: "remove" }
  | { readonly kind: "reset" }
  /** macOS: open Apple's installer of the Command Line Tools the preflight found missing. */
  | { readonly kind: "install-clt" }
  /** D109: run the environment's engine on the failure, stop it, and what to do with its report. */
  | { readonly kind: "fix-start" }
  | { readonly kind: "fix-cancel" }
  /** `gh issue create` (only when publishable). */
  | { readonly kind: "report-publish" }
  /** GitHub's new-issue page in the browser, filled in. */
  | { readonly kind: "report-open" }
  | { readonly kind: "report-copy" }
  /** The published issue in the browser. */
  | { readonly kind: "report-view-issue" };

export const CREATE_COMMANDS: readonly CreateCommand["kind"][] = [
  "choose-folder", "start", "cancel", "resume", "remove", "reset", "install-clt",
  "fix-start", "fix-cancel", "report-publish", "report-open", "report-copy", "report-view-issue",
];

/**
 * "Conectar Claude" (D100): a long-lived Claude Code token for every environment. The token never
 * reaches the window, which sends one only when the person pastes it.
 */
export type ClaudeConnectView =
  | { readonly kind: "idle" }
  /** `claude setup-token` waits for the browser; `url` is its sign-in page once it printed it. */
  | { readonly kind: "signing-in"; readonly url: string | null; readonly asksCode: boolean }
  | { readonly kind: "saving" }
  | {
      readonly kind: "saved";
      /** Environments that hold it now. Zero: none yet, the next one created gets it. */
      readonly environments: number;
      /** Their framework does not hand it to the services yet: they need the panel's Update. */
      readonly needsUpdate: readonly string[];
      /** Where it could not be written (names). */
      readonly failed: readonly string[];
    }
  | { readonly kind: "failed"; readonly reason: "missing" | "exited" | "timeout" | "invalid" | "write" };

export type EnginesView = {
  /** Null until the first check finished. */
  readonly states: EngineStates | null;
  readonly checking: boolean;
  /** Whether "Conectar Claude" is offered for Claude's current state on this system. */
  readonly canConnectClaude: boolean;
  readonly claude: ClaudeConnectView;
  /** Where the person started it: the engine step, or an environment's card. */
  readonly from: "engines" | "card";
};

export type EnginesCommand =
  | { readonly kind: "check" }
  | { readonly kind: "connect"; readonly from: "engines" | "card" }
  /** A code the browser showed, typed into `claude setup-token`. */
  | { readonly kind: "code"; readonly code: string }
  /** A token the person got with `claude setup-token` in a terminal. */
  | { readonly kind: "token"; readonly token: string }
  | { readonly kind: "reopen" }
  | { readonly kind: "cancel" }
  | { readonly kind: "dismiss" };

export const ENGINES_COMMANDS: readonly EnginesCommand["kind"][] = ["check", "connect", "code", "token", "reopen", "cancel", "dismiss"];

/** The preload's `window.fyso`. */
/**
 * The app's own update (D105, src/main/updates.ts): a newer version to download by hand, one
 * downloading by itself, or one installed on the next restart.
 */
export type UpdateView =
  | { readonly kind: "script" }
  | { readonly kind: "none" }
  | { readonly kind: "available"; readonly version: string }
  | { readonly kind: "downloading"; readonly version: string; readonly percent: number }
  | { readonly kind: "ready"; readonly version: string };

/** "download": the release page in the browser; "restart": install the downloaded version now. */
export type UpdateCommand = "download" | "restart";
export const UPDATE_COMMANDS: readonly UpdateCommand[] = ["download", "restart"];

/**
 * The window's toolbar over a panel (src/main/panel-windows.ts). `visible` while a panel is shown
 * or still signing in; `current` is the environment it shows; `embedded` when an embedded app
 * took the view away from the panel's own site ("Back to panel"). `pending` is the environment a
 * switch under way is opening, wherever it started (the toolbar's selector or the panel's own
 * switcher): the selector names it, and reload and the browser act on it.
 */
export type PanelToolbar = {
  readonly visible: boolean;
  readonly current: string | null;
  readonly pending: string | null;
  readonly embedded: boolean;
  readonly opening: boolean;
};

export type FysoApi = {
  panelToolbar(): Promise<PanelToolbar>;
  onPanelToolbar(listener: (toolbar: PanelToolbar) => void): void;
  returnToPanel(): Promise<void>;
  /** Reload the shown panel without the HTTP cache; cookies and local storage stay. */
  reloadPanel(): Promise<void>;
  /** The shown environment's panel in the system's default browser. */
  openPanelInBrowser(): Promise<void>;
  /** Show another environment's panel in the same window (started first when stopped). */
  switchPanel(id: string): Promise<boolean>;
  snapshot(): Promise<Snapshot>;
  texts(): Promise<Texts>;
  act(kind: ActionKind, id: string): Promise<void>;
  onSnapshot(listener: (snapshot: Snapshot) => void): void;
  onPassword(listener: (copy: PasswordCopy) => void): void;
  onView(listener: (view: View) => void): void;
  createView(): Promise<CreateView>;
  create(command: CreateCommand): Promise<void>;
  onCreate(listener: (view: CreateView) => void): void;
  bizView(): Promise<BizView>;
  biz(command: BizCommand): Promise<void>;
  onBiz(listener: (view: BizView) => void): void;
  enginesView(): Promise<EnginesView>;
  engines(command: EnginesCommand): Promise<void>;
  onEngines(listener: (view: EnginesView) => void): void;
  updateView(): Promise<UpdateView>;
  update(command: UpdateCommand): Promise<void>;
  onUpdate(listener: (view: UpdateView) => void): void;
};

declare global {
  interface Window {
    fyso: FysoApi;
  }
}
