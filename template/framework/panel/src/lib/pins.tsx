// Apps pinned to the menu: one ordered list per project (project/panel-menu.json). Anyone who
// can open the panel reads it (GET /config/panel-menu.json) and sees the pins of the apps they
// may open; saving runs the fyso-app-pins workflow, which the gateway's policy only lets people
// with `workflow:fyso-app-pins:run` start. The panel hides the controls for everyone else.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { DAGS, type App } from "../api/types";
import { useStore } from "../store";
import { useCapability, usePageAccess } from "./access";
import { useDaguAction } from "./useDaguAction";

type PinsResult = { pins: string[]; versioned: boolean };

export type Pins = {
  /** Pinned apps the person can open, in pin order. Stale or hidden pins are left out. */
  apps: App[];
  /** Whether this app can be pinned (installed, enabled and visible to the person). */
  pinnable(id: string): boolean;
  pinned(id: string): boolean;
  /** The person may change the project's pins. */
  canEdit: boolean;
  saving: boolean;
  error?: string;
  toggle(id: string): void;
  move(id: string, delta: -1 | 1): void;
};

const empty: Pins = { apps: [], pinnable: () => false, pinned: () => false, canEdit: false, saving: false, toggle: () => {}, move: () => {} };
const Ctx = createContext<Pins>(empty);

export const usePins = () => useContext(Ctx);

const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

export function PinsProvider({ children }: { children: ReactNode }) {
  const s = useStore();
  const canOpen = usePageAccess();
  const canEdit = useCapability(`workflow:${DAGS.appPins}:run`);
  const action = useDaguAction<PinsResult>(s.backend, DAGS.appPins, "RESULT");
  const { start } = action;
  // The person's last choice shows at once; the saved list replaces it when the run ends.
  const [local, setLocal] = useState<string[] | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    s.backend.getAppPins().then((pins) => { if (live) setSaved(pins); }, () => {});
    return () => { live = false; };
  }, [s.backend]);
  useEffect(() => {
    if (action.phase === "ok" && Array.isArray(action.output?.pins)) setSaved(action.output.pins);
    if (action.phase === "ok" || action.phase === "failed") setLocal(null);
  }, [action.phase, action.output]);

  const usable = new Map((s.apps.data ?? []).filter((app) => app.enabled && canOpen(`app:${app.id}`)).map((app) => [app.id, app]));
  const ids = local ?? saved;
  const apps = ids.flatMap((id) => usable.get(id) ?? []);
  const visibleIds = apps.map((app) => app.id);

  const save = (next: string[]) => {
    if (!canEdit) return;
    // Saving also drops pins of apps that are no longer installed or visible.
    const clean = next.filter((id, i) => usable.has(id) && next.indexOf(id) === i);
    setLocal(clean);
    void start({ PINS_B64: base64(JSON.stringify(clean)) });
  };

  const value: Pins = {
    apps,
    pinnable: (id) => usable.has(id),
    pinned: (id) => visibleIds.includes(id),
    canEdit,
    saving: action.phase === "running",
    error: action.phase === "failed" ? action.error ?? "" : undefined,
    toggle: (id) => save(visibleIds.includes(id) ? visibleIds.filter((x) => x !== id) : [...visibleIds, id]),
    move: (id, delta) => {
      const i = visibleIds.indexOf(id), j = i + delta;
      if (i < 0 || j < 0 || j >= visibleIds.length) return;
      const next = [...visibleIds];
      [next[i], next[j]] = [next[j], next[i]];
      save(next);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
