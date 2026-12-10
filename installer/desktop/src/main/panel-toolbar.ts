// The window's toolbar over a panel (panel-windows.ts): force reload, open in the browser and the
// environment selector, next to "Back to panel" when an embedded app took the view. Kept free of
// Electron so the tests run on Node alone; panel-windows.ts and main.ts pass in what they act on.
import type { EnvironmentView, Snapshot } from "../shared/api.ts";

/** The toolbar's height in pixels; the renderer's `.panel-open .topbar` (style.css) has the same. */
export const TOOLBAR_HEIGHT = 56;
/** The custom macOS title bar reserves the same space as .mac-titlebar in the renderer. */
export const MAC_TITLEBAR_HEIGHT = 34;

/** What a force reload needs of the panel's web contents (Electron's WebContents has it). */
export type ReloadContents = {
  isDestroyed(): boolean;
  getURL(): string;
  reloadIgnoringCache(): void;
  loadURL(url: string): Promise<unknown>;
  readonly debugger: {
    isAttached(): boolean;
    attach(protocolVersion?: string): void;
    detach(): void;
    sendCommand(method: string, params?: object): Promise<unknown>;
  };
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
  if (sameOrigin(contents.getURL(), panelUrl)) {
    contents.reloadIgnoringCache();
    return "reloaded";
  }
  await loadFresh(contents, panelUrl);
  return "loaded";
}

function sameOrigin(url: string, panelUrl: string): boolean {
  return URL.canParse(url) && new URL(url).origin === new URL(panelUrl).origin;
}

/**
 * The fresh loads under way per web contents (a second "Reload" replaces the first's load), and
 * whether they attached the debugger: the last one to end turns the cache back on.
 */
const freshLoads = new WeakMap<ReloadContents, { loads: number; attached: boolean }>();

/**
 * Load a panel's address without any cache: a blank panel, an embedded app, or a reload asked for
 * while the panel was still opening (panel-windows.ts) loads the selected environment this way,
 * not the page on screen. Electron's `loadURL` bypasses neither the HTTP cache for the page's
 * assets nor the copies Blink keeps in memory, and `reloadIgnoringCache` only reloads a page that
 * already ran its cached assets. So, through Electron's `webContents.debugger`, the load runs with
 * the cache disabled (`Network.setCacheDisabled`, DevTools' "Disable cache"), for this web contents
 * only: the page and every asset are fetched again and no cached copy runs, not even for a moment.
 * Cookies, local storage and the other environments' cache stay. A load already under way is
 * replaced. Resolves when the load finishes; rejects when it fails.
 */
export async function loadFresh(contents: ReloadContents, panelUrl: string): Promise<void> {
  const { debugger: devtools } = contents;
  let fresh = freshLoads.get(contents);
  if (!fresh) {
    // Already attached by someone else (DevTools' own client does not count): use it, leave it attached.
    fresh = { loads: 0, attached: !devtools.isAttached() };
    if (fresh.attached) devtools.attach("1.3");
    freshLoads.set(contents, fresh);
  }
  fresh.loads++;
  try {
    await devtools.sendCommand("Network.enable");
    await devtools.sendCommand("Network.setCacheDisabled", { cacheDisabled: true });
    await contents.loadURL(panelUrl);
  } finally {
    if (--fresh.loads === 0) {
      freshLoads.delete(contents);
      // Detaching ends the session and its setting; a session kept attached gets the cache back.
      if (!contents.isDestroyed() && devtools.isAttached()) {
        if (fresh.attached) devtools.detach();
        else await devtools.sendCommand("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => {});
      }
    }
  }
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
