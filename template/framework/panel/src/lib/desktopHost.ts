/**
 * The Fyso desktop app as a second source of the instance switcher (D94, D102). When the
 * panel runs in one of the app's panel windows, the app's preload exposes `window.fysoDesktop`:
 * the environments registered in the app, opening one (the app signs in, starting it first
 * when it is stopped) and the app's create form. In a browser there is no such object and the
 * switcher keeps its extension source. Everything it answers is validated here, as a list
 * server's answer is.
 */
export type HostState = "running" | "starting" | "stopping" | "stopped" | "failed" | "missing";
export type HostItem = { id: string; name: string; state: HostState; current: boolean };
export type HostList = { items: HostItem[]; canCreate: boolean };

export type DesktopHost = {
  environments: () => Promise<unknown>;
  open: (id: string) => Promise<unknown>;
  create: () => Promise<unknown>;
  /** Back to the app's list of environments; absent in apps before D104. */
  home?: () => Promise<unknown>;
  watchAppearance?: (receive: (value: unknown) => void) => () => void;
  setAppearance?: (key: "lng" | "theme", value: string) => Promise<unknown>;
  recoverSession?: () => Promise<unknown>;
};

export const MAX_HOST_ITEMS = 50;
const STATES: readonly HostState[] = ["running", "starting", "stopping", "stopped", "failed", "missing"];

export function desktopHost(scope: unknown = globalThis): DesktopHost | null {
  const host = scope && typeof scope === "object" ? (scope as { fysoDesktop?: unknown }).fysoDesktop : undefined;
  if (!host || typeof host !== "object") return null;
  const { environments, open, create, home, recoverSession, watchAppearance, setAppearance } = host as Partial<DesktopHost>;
  if (typeof environments !== "function" || typeof open !== "function" || typeof create !== "function") return null;
  return {
    environments, open, create,
    ...(typeof watchAppearance === "function" && typeof setAppearance === "function" && { watchAppearance, setAppearance }),
    ...(typeof home === "function" && { home }),
    ...(typeof recoverSession === "function" && { recoverSession }),
  };
}

export function hostList(data: unknown): HostList {
  const raw = data && typeof data === "object" && !Array.isArray(data) ? (data as { items?: unknown; canCreate?: unknown }) : {};
  const items: HostItem[] = [];
  for (const entry of Array.isArray(raw.items) ? raw.items.slice(0, MAX_HOST_ITEMS) : []) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name, state, current } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,100}$/.test(id) || typeof name !== "string" || !name.trim()) continue;
    items.push({ id, name: name.trim().slice(0, 80), state: STATES.includes(state as HostState) ? (state as HostState) : "missing", current: current === true });
  }
  return { items, canCreate: raw.canCreate === true };
}

/** Running ones open at once; stopped or failed ones are started first; missing or busy ones cannot open. */
export function canOpen(item: HostItem): boolean {
  return !item.current && ["running", "stopped", "failed"].includes(item.state);
}
