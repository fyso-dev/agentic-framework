// The window's toolbar over a panel (panel-windows.ts): force reload, open in the browser and the
// environment selector, next to "Back to panel" when an embedded app took the view. Kept free of
// Electron so the tests run on Node alone; panel-windows.ts and main.ts pass in what they act on.
import type { EnvironmentView, Snapshot } from "../shared/api.ts";

/** The toolbar's height in pixels; the renderer's `.panel-open .topbar` (style.css) has the same. */
export const TOOLBAR_HEIGHT = 56;

/** What a force reload needs of the panel's web contents (Electron's WebContents has it). */
export type ReloadContents = {
  isDestroyed(): boolean;
  getURL(): string;
  reloadIgnoringCache(): void;
  loadURL(url: string): Promise<unknown>;
  once(event: "did-finish-load" | "destroyed", listener: () => void): unknown;
  on(event: "did-fail-load", listener: (event: unknown, code: number, description: string, url: string, isMainFrame: boolean) => void): unknown;
  removeListener(event: "did-finish-load" | "did-fail-load" | "destroyed", listener: (...args: any[]) => void): unknown;
};

/**
 * Reload what the panel shows without the HTTP cache: the page and every asset it loads are
 * fetched again. Cookies and the page's local storage stay, so the session and local settings
 * survive. The page is kept only while it is on the panel's own origin: a blank panel, or one
 * where an embedded app (OpenMausBot, …) took the view, loads the registered panel address the
 * same way, so the panel's assets are the ones refetched.
 */
export async function forceReload(contents: ReloadContents, panelUrl: string): Promise<"reloaded" | "loaded" | "none"> {
  if (contents.isDestroyed()) return "none";
  if (onPanel(contents, panelUrl)) {
    contents.reloadIgnoringCache();
    return "reloaded";
  }
  await loadFresh(contents, panelUrl);
  return "loaded";
}

function onPanel(contents: ReloadContents, panelUrl: string): boolean {
  const url = contents.getURL();
  return URL.canParse(url) && new URL(url).origin === new URL(panelUrl).origin;
}

/**
 * Load a panel's address without the HTTP cache: a blank panel, an embedded app, or a reload asked
 * for while the panel was still signing in (panel-windows.ts) loads the selected environment this
 * way, not the page on screen. A plain load may reuse assets Blink already holds in memory, even
 * with no-cache request headers, so once the address is loaded it is reloaded with Electron's own
 * `reloadIgnoringCache`, the same as the toolbar does over the panel. It replaces any earlier load
 * at once, so a cached load that stalls or fails cannot keep the fresh one from happening.
 */
export async function loadFresh(contents: ReloadContents, panelUrl: string): Promise<void> {
  await contents.loadURL(panelUrl);
  // Sent off the panel's site (a sign-in elsewhere) or closed meanwhile: nothing of the panel to refetch.
  if (contents.isDestroyed() || !onPanel(contents, panelUrl)) return;
  const reloaded = new Promise<void>((resolve, reject) => {
    const finished = () => (done(), resolve());
    const failed = (_event: unknown, code: number, description: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) (done(), reject(new Error(`${description} (${code}) reloading ${panelUrl}`)));
    };
    const done = () => {
      contents.removeListener("did-finish-load", finished);
      contents.removeListener("did-fail-load", failed);
      contents.removeListener("destroyed", finished);
    };
    contents.once("did-finish-load", finished);
    contents.on("did-fail-load", failed);
    contents.once("destroyed", finished);
  });
  contents.reloadIgnoringCache();
  await reloaded;
}

/** The panel address to give to the system browser, only http(s). */
export function browserUrl(panelUrl: string | null | undefined): string | null {
  if (!panelUrl || !URL.canParse(panelUrl)) return null;
  const url = new URL(panelUrl);
  return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
}

/** Whether the selector may open this environment (the panel's switcher uses the same rule). */
export function selectable(environment: Pick<EnvironmentView, "state">): boolean {
  return environment.state === "running" || environment.state === "stopped" || environment.state === "failed";
}

export type OpenEnvironment = {
  snapshot(): Snapshot;
  start(id: string): Promise<void>;
  refresh(): Promise<Snapshot>;
  /**
   * Open the panel; `latest` is checked again right before it opens, after any reading it
   * does first, so a later switch still wins.
   */
  openPanel(id: string, latest: () => boolean): Promise<void>;
  /** False once a later switch started: then this one does not open its panel. */
  latest?: () => boolean;
};

/**
 * Show another environment's panel in the same window, Fyso Business-managed or not: a stopped
 * one is started first, and its panel opens once it runs. False when it cannot be opened.
 */
export async function openEnvironment(id: unknown, deps: OpenEnvironment): Promise<boolean> {
  if (typeof id !== "string") return false;
  const found = deps.snapshot().environments.find((e) => e.id === id);
  if (!found || found.state === "missing") return false;
  if (found.state !== "running") await deps.start(id);
  if ((await deps.refresh()).environments.find((e) => e.id === id)?.state !== "running") return false;
  const latest = deps.latest ?? (() => true);
  if (!latest()) return false;
  await deps.openPanel(id, latest);
  return true;
}

export type LatestSwitch = {
  (id: unknown): Promise<boolean>;
  /**
   * The environment chosen last while its switch is under way (the selector already names it),
   * else null: the toolbar's reload and browser act on it, not on the panel still on screen.
   */
  pending(): string | null;
};

/**
 * The switches of one window: the toolbar's selector and the panel's switcher share it, so the
 * latest choice wins even when an earlier one is still starting its environment.
 */
export function latestSwitch(
  deps: Omit<OpenEnvironment, "latest"> & {
    /** Told every time the pending environment changes, so the toolbar can publish it. */
    onPending?: (id: string | null) => void;
  },
): LatestSwitch {
  let turn = 0;
  let pending: string | null = null;
  const publish = (id: string | null) => {
    pending = id;
    deps.onPending?.(id);
  };
  const switchTo = async (id: unknown) => {
    const mine = ++turn;
    publish(typeof id === "string" ? id : null);
    try {
      return await openEnvironment(id, { ...deps, latest: () => mine === turn });
    } finally {
      if (mine === turn) publish(null);
    }
  };
  return Object.assign(switchTo, { pending: () => pending });
}
