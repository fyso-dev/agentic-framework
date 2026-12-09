// Bringing an environment from Fyso Business, up to the moment the create form takes over:
//
//   idle ──sign-in──▶ signing-in ──callback──▶ listing ──▶ organization ──bring──▶ chosen ──take──▶ idle
//                        │ timeout/denied/…        │         (legacy: projects ──pick──▶ chosen)
//                        ▼                         ▼            ◀──back──┘   (the creator owns the grant)
//                      failed ◀────────────────  failed, no-access (legacy: empty)
//
// The grant lives only here, in memory, until the creator takes it; any way out without it
// (cancel, no access, an error, quitting) revokes it, so Biz keeps no unused connection. No
// Electron here: the browser and the page text come in as functions.
import type { BizOrigin } from "../registry/model.ts";
import type { InstallRun } from "../create/installer.ts";
import { BizFailure, revoke, signIn, type BizError, type Fetch, type Grant, type SignedIn } from "./oauth.ts";
import type { BizTarget } from "./origin.ts";
import { readAccess, type BizDepartment, type BizProject, type ReadingError } from "./reading.ts";

export type BizFailureReason = BizError | ReadingError | "invalid_origin";

type Organization = {
  readonly organization: string;
  readonly organizationName: string | null;
  readonly admin: boolean;
  readonly departments: readonly BizDepartment[];
};
type Projects = { readonly organization: string; readonly projects: readonly BizProject[] };

export type BizView =
  | { readonly kind: "idle" }
  | { readonly kind: "signing-in"; readonly bizUrl: string; readonly dev: boolean }
  | { readonly kind: "listing"; readonly bizUrl: string }
  | ({ readonly kind: "organization" } & Organization)
  /** Legacy: a Biz without departments binds the environment to one project. */
  | ({ readonly kind: "projects" } & Projects)
  /** Ready for the form: the organization, and the project only on the legacy path. */
  | { readonly kind: "chosen"; readonly organization: string; readonly organizationName: string | null; readonly project: BizProject | null }
  | { readonly kind: "empty"; readonly organization: string }
  | { readonly kind: "no-access"; readonly organization: string | null; readonly message: string | null }
  | { readonly kind: "failed"; readonly reason: BizFailureReason; readonly message: string | null };

export type BizCommand =
  | { readonly kind: "sign-in" }
  | { readonly kind: "reopen" }
  | { readonly kind: "cancel" }
  | { readonly kind: "retry" }
  | { readonly kind: "bring" }
  | { readonly kind: "pick"; readonly projectId: string }
  | { readonly kind: "back" };

export const BIZ_COMMANDS: readonly BizCommand["kind"][] = ["sign-in", "reopen", "cancel", "retry", "bring", "pick", "back"];

/**
 * What the creator receives for a Biz environment: the origin it registers, and the step that
 * runs once install.py has finished. `release` revokes the grant when the install never got
 * as far as handing it over; after the hand-off the grant belongs to the project.
 */
export type Bring = {
  readonly origin: BizOrigin;
  readonly connect: (folder: string, log: string) => Promise<InstallRun>;
  readonly release: () => Promise<void>;
};

export type BizFlowDeps = {
  readonly target: BizTarget;
  readonly timeoutMs: number;
  /** The app's name in Fyso Business's consent page; "Fyso desktop" unless the channel's differs (D114). */
  readonly clientName?: string;
  readonly openBrowser: (url: string) => Promise<void>;
  /** The page the browser shows after the callback, in the person's language. */
  readonly page: (ok: boolean) => string;
  /**
   * Install the extension in a generated project with this grant (see extension.ts). `panel` is the
   * person's panel session grant from the same browser tab, left for the extension when it arrives.
   */
  readonly connect: (folder: string, log: string, grant: Grant, origin: BizOrigin, panel: Promise<Grant | null>) => Promise<InstallRun>;
  readonly onChange: (view: BizView) => void;
  readonly transport?: Fetch;
};

type Held = SignedIn;

export class BizFlow {
  readonly #deps: BizFlowDeps;
  #view: BizView = { kind: "idle" };
  #held: Held | null = null;
  /** What Biz answered, so "back" from the form returns to it. */
  #read: BizView | null = null;
  #cancelWait: (() => void) | null = null;
  #url: string | null = null;
  /** Bumped on every new attempt, so a late answer of an abandoned one changes nothing. */
  #attempt = 0;

  constructor(deps: BizFlowDeps) {
    this.#deps = deps;
  }

  view(): BizView {
    return this.#view;
  }

  #set(view: BizView): void {
    this.#view = view;
    this.#deps.onChange(view);
  }

  async command(command: BizCommand): Promise<void> {
    const v = this.#view;
    switch (command.kind) {
      case "sign-in":
        if (v.kind === "idle" || v.kind === "failed" || v.kind === "empty" || v.kind === "no-access" || v.kind === "organization") await this.#signIn();
        return;
      case "reopen":
        if (v.kind === "signing-in" && this.#url) await this.#deps.openBrowser(this.#url).catch(() => {});
        return;
      case "retry":
        if (v.kind !== "failed") return;
        if (this.#held) return this.#list(this.#attempt);
        return this.#signIn();
      case "bring":
        if (v.kind === "organization") this.#set({ kind: "chosen", organization: v.organization, organizationName: v.organizationName, project: null });
        return;
      case "pick": {
        if (v.kind !== "projects") return;
        const project = v.projects.find((p) => p.id === command.projectId);
        if (project) this.#set({ kind: "chosen", organization: v.organization, organizationName: null, project });
        return;
      }
      case "back":
        if (v.kind === "chosen" && this.#read) this.#set(this.#read);
        return;
      case "cancel":
        return this.reset();
    }
  }

  /** Abandon whatever is in progress and revoke an unused grant. */
  async reset(): Promise<void> {
    this.#attempt++;
    this.#cancelWait?.();
    this.#cancelWait = null;
    this.#url = null;
    this.#read = null;
    const held = this.#held;
    this.#held = null;
    this.#set({ kind: "idle" });
    if (held) await this.#drop(held);
  }

  /** The chosen organization's environment, handed to the creator once its form is valid. */
  take(): Bring | null {
    const v = this.#view;
    const held = this.#held;
    if (v.kind !== "chosen" || !held || !("url" in this.#deps.target)) return null;
    const origin: BizOrigin = {
      kind: "biz",
      bizUrl: this.#deps.target.url,
      organization: v.organization,
      organizationName: v.organizationName,
      account: null, // the `mcp` grant does not tell the app the account
      projectId: v.project?.id ?? null,
      projectName: v.project?.name ?? null,
    };
    this.#held = null;
    this.#read = null;
    this.#attempt++;
    this.#set({ kind: "idle" });
    let handedOver = false;
    let released = false;
    return {
      origin,
      connect: (folder, log) => {
        handedOver = true;
        return this.#deps.connect(folder, log, held.grant, origin, held.panel);
      },
      release: async () => {
        if (handedOver || released) return;
        released = true;
        await this.#drop(held);
      },
    };
  }

  /** Give back both grants of a sign-in nobody will use: the environment's and the panel session's. */
  async #drop(held: Held): Promise<void> {
    // Cancelled first, so a panel session the browser never answered settles at once.
    held.cancelPanel();
    const transport = this.#deps.transport;
    const panel = await held.panel.catch(() => null);
    await Promise.all([revoke(held.meta, held.grant, transport), panel ? revoke(held.meta, panel, transport) : null]);
  }

  async #signIn(): Promise<void> {
    await this.reset();
    const attempt = this.#attempt;
    const target = this.#deps.target;
    if (!("url" in target)) return this.#set({ kind: "failed", reason: "invalid_origin", message: null });
    this.#set({ kind: "signing-in", bizUrl: target.url, dev: target.dev });
    try {
      const held = await signIn({
        origin: target.url,
        clientName: this.#deps.clientName ?? "Fyso desktop",
        timeoutMs: this.#deps.timeoutMs,
        open: this.#deps.openBrowser,
        panel: true,
        page: this.#deps.page,
        ...(this.#deps.transport ? { transport: this.#deps.transport } : {}),
        onWaiting: (cancel, url) => {
          this.#cancelWait = cancel;
          this.#url = url;
        },
      });
      this.#cancelWait = null;
      this.#url = null;
      if (attempt !== this.#attempt) return void (await this.#drop(held));
      this.#held = held;
    } catch (error) {
      if (attempt !== this.#attempt) return;
      this.#cancelWait = null;
      this.#url = null;
      const reason = error instanceof BizFailure ? error.reason : "unreachable";
      return this.#set(reason === "cancelled" ? { kind: "idle" } : { kind: "failed", reason, message: null });
    }
    await this.#list(attempt);
  }

  async #list(attempt: number): Promise<void> {
    const held = this.#held;
    if (!held) return;
    this.#set({ kind: "listing", bizUrl: held.grant.origin });
    const reading = await readAccess(held.grant.origin, held.grant.accessToken, this.#deps.transport);
    if (attempt !== this.#attempt) return;
    switch (reading.kind) {
      case "organization":
      case "projects":
        this.#read = reading;
        return this.#set(reading);
      case "empty":
      case "no-access":
        // Nothing to bring with this grant: give it back now.
        this.#held = null;
        this.#set(reading);
        return void (await this.#drop(held));
      case "error":
        return this.#set({ kind: "failed", reason: reading.reason, message: reading.message });
    }
  }
}
