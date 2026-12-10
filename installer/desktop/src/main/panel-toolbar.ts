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
  once(event: "destroyed", listener: () => void): unknown;
  on(event: "did-finish-load", listener: () => void): unknown;
  on(event: "did-navigate", listener: (event: unknown, url: string) => void): unknown;
  on(event: "did-fail-load", listener: (event: unknown, code: number, description: string, url: string, isMainFrame: boolean) => void): unknown;
  removeListener(event: "did-navigate" | "did-finish-load" | "did-fail-load" | "destroyed", listener: (...args: any[]) => void): unknown;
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
  return sameOrigin(contents.getURL(), panelUrl);
}

function sameOrigin(url: string, panelUrl: string): boolean {
  return URL.canParse(url) && new URL(url).origin === new URL(panelUrl).origin;
}

/**
 * Load a panel's address without the HTTP cache: a blank panel, an embedded app, or a reload asked
 * for while the panel was still signing in (panel-windows.ts) loads the selected environment this
 * way, not the page on screen. Electron's `loadURL` has no cache-bypassing mode, and a plain load
 * may reuse assets Blink already holds, so as soon as the load commits on the panel's origin
 * (`did-navigate`) it is reloaded with Electron's own `reloadIgnoringCache`, the same as the
 * toolbar does over the panel. The reload replaces the plain load right there: it does not wait
 * for the cached page's resources, so one that stalls cannot keep the fresh load from happening.
 * Resolves when the reload finishes; rejects when the load or the reload fails.
 */
export function loadFresh(contents: ReloadContents, panelUrl: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let reloading = false;
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      contents.removeListener("did-navigate", navigated);
      contents.removeListener("did-finish-load", finished);
      contents.removeListener("did-fail-load", failed);
      contents.removeListener("destroyed", finished);
      if (error) reject(error);
      else resolve();
    };
    const finished = () => settle();
    const failed = (_event: unknown, code: number, description: string, _url: string, isMainFrame: boolean) => {
      // -3 (ERR_ABORTED) is the plain load the reload just replaced, reported after it started.
      if (isMainFrame && code !== -3) settle(new Error(`${description} (${code}) reloading ${panelUrl}`));
    };
    const reload = () => {
      if (reloading || settled) return;
      reloading = true;
      contents.on("did-finish-load", finished);
      contents.on("did-fail-load", failed);
      contents.reloadIgnoringCache();
    };
    const navigated = (_event: unknown, url: string) => {
      if (reloading || settled) return;
      // Sent off the panel's site (a sign-in elsewhere): nothing of the panel to refetch there.
      if (sameOrigin(url, panelUrl)) reload();
      else contents.removeListener("did-navigate", navigated);
    };
    contents.on("did-navigate", navigated);
    contents.once("destroyed", finished);
    contents.loadURL(panelUrl).then(
      // Ended without a commit seen (none is expected): reload it now if it is on the panel.
      () => {
        if (reloading || settled) return;
        if (!contents.isDestroyed() && onPanel(contents, panelUrl)) reload();
        else settle();
      },
      // Once the reload started it replaces the plain load, which then ends as aborted.
      (error: Error) => {
        if (!reloading) settle(error);
      },
    );
  });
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
