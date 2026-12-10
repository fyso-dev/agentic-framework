// The app's own updates (D105): the launcher, not the framework (environments update with
// `copier update`). electron-builder's electron-updater reads the feed the release publishes
// next to the packages (latest.yml, latest-mac.yml, latest-linux.yml at the rolling
// `desktop-preview` release, or `desktop-canary` for a canary build (D114); the address is
// electron-builder.yml's `publish` (scripts/package.ts for canary), which the package
// carries in app-update.yml) and compares its version with this build's.
//
// Where the installed package can replace itself (Windows' NSIS installer, an AppImage, a
// signed macOS app) the update downloads in the background and installs on restart or quit.
// Where it cannot (a .deb, a macOS app without a Developer ID signature, whose new bundle
// Squirrel.Mac refuses: "code failed to satisfy specified code requirement(s)") the window says
// a newer version exists and opens its download page. A failed automatic update falls back to
// that for the rest of the session. Nothing is sent but the feed request.
import { execFile } from "node:child_process";
import { dirname } from "node:path";
import type { UpdateView } from "../shared/api.ts";

/** The download page of the channel's rolling release (src/shared/channel.ts): desktop-preview, or desktop-canary. */
export function downloadPage(release: string): string {
  return `https://github.com/fyso-dev/agentic-framework/releases/tag/${release}`;
}
/** First check shortly after launch, then every six hours while the app runs. */
export const FIRST_CHECK_MS = 15_000;
export const CHECK_EVERY_MS = 6 * 60 * 60_000;

export type UpdateMode = "auto" | "manual";

/**
 * Whether this package can replace itself. Linux: only the AppImage (APPIMAGE is set by its
 * runtime); a .deb belongs to the system's package manager. macOS: only a bundle signed with a
 * certificate (`macSigned`); an ad hoc one would download every new version only to have
 * Squirrel.Mac refuse it.
 */
export function updateMode(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, macSigned = false): UpdateMode {
  if (platform === "win32") return "auto";
  if (platform === "darwin") return macSigned ? "auto" : "manual";
  return platform === "linux" && env.APPIMAGE ? "auto" : "manual";
}

/** codesign's description of a bundle (it writes it to stderr), or "" when it cannot tell. */
const describe = (bundle: string) =>
  new Promise<string>((resolve) => execFile("codesign", ["-dv", bundle], (error, _out, err) => resolve(error ? "" : String(err))));

/** Whether the running macOS app has a team's signature, not an ad hoc one. `executable` is process.execPath. */
export async function macSigned(executable: string, read: (bundle: string) => Promise<string> = describe): Promise<boolean> {
  const bundle = dirname(dirname(dirname(executable)));
  if (!bundle.endsWith(".app")) return false;
  const info = await read(bundle);
  return !/^Signature=adhoc$/m.test(info) && /^TeamIdentifier=(?!not set$)\S+$/m.test(info);
}

type Info = { readonly version?: unknown };

/** The part of electron-updater's autoUpdater this uses. */
export type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: "update-available" | "update-not-available" | "update-downloaded", listener: (info: Info) => void): unknown;
  on(event: "download-progress", listener: (progress: { readonly percent?: unknown }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

const versionOf = (info: Info): string | null => (typeof info?.version === "string" && /^\d+\.\d+\.\d+/.test(info.version) ? info.version : null);

export class Updates {
  #view: UpdateView = { kind: "none" };
  #mode: UpdateMode;
  #timer: ReturnType<typeof setInterval> | null = null;
  readonly #updater: Updater;
  readonly #onChange: (view: UpdateView) => void;
  readonly #log: (message: string) => void;
  /** Gives the quit back when the install that `restart` started fails: the app keeps running. */
  #abandoned: (() => void) | null = null;

  constructor(updater: Updater, mode: UpdateMode, onChange: (view: UpdateView) => void, log: (message: string) => void = (m) => console.warn(m)) {
    this.#updater = updater;
    this.#mode = mode;
    this.#onChange = onChange;
    this.#log = log;
    // Downloads are started here, so a manual mode or a fallback never downloads by itself.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = mode === "auto";
    updater.on("update-available", (info) => this.#available(info));
    updater.on("update-not-available", () => {
      if (this.#view.kind === "available") this.#set({ kind: "none" });
    });
    updater.on("download-progress", (progress) => {
      if (this.#view.kind !== "downloading") return;
      const percent = typeof progress?.percent === "number" && Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, Math.floor(progress.percent))) : 0;
      if (percent !== this.#view.percent) this.#set({ ...this.#view, percent });
    });
    updater.on("update-downloaded", (info) => {
      const version = versionOf(info) ?? ("version" in this.#view ? this.#view.version : null);
      if (version) this.#set({ kind: "ready", version });
    });
    updater.on("error", (error) => this.#failed(error));
  }

  get view(): UpdateView {
    return this.#view;
  }

  /** Checks now (after FIRST_CHECK_MS) and then every CHECK_EVERY_MS; the timers never keep the app alive. */
  start(): void {
    if (this.#timer) return;
    const first = setTimeout(() => void this.check(), FIRST_CHECK_MS);
    first.unref?.();
    this.#timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async check(): Promise<void> {
    // A download under way or a version waiting for the restart: nothing to ask.
    if (this.#view.kind === "downloading" || this.#view.kind === "ready") return;
    await this.#updater.checkForUpdates().catch((error: unknown) => this.#failed(error));
  }

  /**
   * "Reiniciar y actualizar": only with a downloaded version. `quitting` runs first, before
   * quitAndInstall: on macOS Electron closes every window before it emits `before-quit`, so a
   * window that hides to the tray must already know the app is quitting, or it vetoes its close
   * and the old process stays alive with the new version staged. `abandoned` undoes it if the
   * updater then reports an error, so the window hides to the tray again.
   */
  restart(quitting: () => void, abandoned: () => void): boolean {
    if (this.#view.kind !== "ready") return false;
    quitting();
    this.#abandoned = abandoned;
    // Silent and opened again afterwards: Windows' per-user installer shows no wizard.
    this.#updater.quitAndInstall(true, true);
    return true;
  }

  #available(info: Info): void {
    const version = versionOf(info);
    if (!version) return;
    if (this.#mode === "manual") return this.#set({ kind: "available", version });
    this.#set({ kind: "downloading", version, percent: 0 });
    this.#updater.downloadUpdate().catch((error: unknown) => this.#failed(error));
  }

  #failed(error: unknown): void {
    this.#log(`update: ${error instanceof Error ? error.message : String(error)}`);
    const abandoned = this.#abandoned;
    this.#abandoned = null;
    abandoned?.();
    // An automatic update that cannot download or install (an unsigned macOS app, a read-only
    // install) becomes a download link, for this version and the rest of the session.
    if (this.#view.kind === "downloading" || this.#view.kind === "ready") {
      this.#mode = "manual";
      this.#updater.autoInstallOnAppQuit = false;
      this.#set({ kind: "available", version: this.#view.version });
    }
    // A failed check (offline, a release being replaced) changes nothing: the next one retries.
  }

  #set(view: UpdateView): void {
    this.#view = view;
    this.#onChange(view);
  }
}
