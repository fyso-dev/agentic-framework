// The tray menu as data, built from what the window shows. main.ts turns it into an Electron
// menu; keeping it pure lets the tests read it, and lets main rebuild the native menu only
// when this model changes (Linux needs setContextMenu again after every change).
import type { ActionKind, EnvironmentView, Snapshot, UpdateCommand, UpdateView } from "../shared/api.ts";

export type Translate = (key: string, values?: Record<string, string | number>) => string;

/** An action on one environment, in its submenu. */
export type TrayAction = {
  readonly kind: "action";
  readonly action: Exclude<ActionKind, "remove">;
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
};

type Separator = { readonly kind: "separator" };

export type TrayItem =
  | { readonly kind: "label"; readonly label: string }
  | Separator
  /** One per environment, opening a submenu of its actions. */
  | { readonly kind: "environment"; readonly id: string; readonly label: string; readonly submenu: readonly TrayAction[] }
  | TrayAction
  | { readonly kind: "new" | "show" | "quit"; readonly label: string }
  /** The one checkbox: whether system notifications show. */
  | { readonly kind: "notifications"; readonly label: string; readonly checked: boolean }
  /** The app's own update (D105): download a newer version, or restart into the downloaded one. */
  | { readonly kind: "update"; readonly command: UpdateCommand; readonly label: string };

export const lostAccess = (e: EnvironmentView) => e.access === "no-access" || e.access === "revoked";

/** The window's buttons for one environment (renderer/app.js row()), minus remove. */
function actions(e: EnvironmentView, t: Translate): TrayAction[] {
  const out: TrayAction[] = [];
  // A gone folder cannot run and a failed stack has no panel to open: those are left out.
  if (e.state !== "missing" && e.state !== "failed") {
    out.push({ kind: "action", action: "open-panel", id: e.id, label: t("action.open_panel"), enabled: e.can.openPanel });
  }
  if (e.state !== "missing") {
    out.push(
      e.can.stop
        ? { kind: "action", action: "stop", id: e.id, label: t("action.stop"), enabled: true }
        : { kind: "action", action: "start", id: e.id, label: t("action.start"), enabled: e.can.start },
    );
    // Signing in with Fyso Business, the local password is an emergency key, not offered.
    if (e.signIn === "password") out.push({ kind: "action", action: "copy-password", id: e.id, label: t("action.copy_password"), enabled: true });
  }
  out.push({ kind: "action", action: "open-folder", id: e.id, label: t("action.open_folder"), enabled: true });
  return out;
}

/** The update entry, when there is something the person can do: not while it downloads. */
function updateItem(update: UpdateView, t: Translate): TrayItem[] {
  if (update.kind === "ready") return [{ kind: "update", command: "restart", label: t("update.tray_restart", { version: update.version }) }];
  if (update.kind === "available") return [{ kind: "update", command: "download", label: t("update.tray_download", { version: update.version }) }];
  return [];
}

/** `notifications`: the person's choice, or null where the desktop shows none. */
export function trayMenuModel(snapshot: Snapshot, t: Translate, update: UpdateView = { kind: "none" }, notifications: boolean | null = null): TrayItem[] {
  const items: TrayItem[] = [];
  if (snapshot.error) items.push({ kind: "label", label: t("error.registry") });
  else if (snapshot.environments.length === 0) items.push({ kind: "label", label: t("list.empty") });
  for (const e of snapshot.environments) {
    // Lost access shows where the person picks an environment, not only in the window.
    const label = t(lostAccess(e) ? "tray.environment_lost" : "tray.environment", { name: e.name, state: t(`state.${e.state}`) });
    items.push({ kind: "environment", id: e.id, label, submenu: actions(e, t) });
  }
  items.push(
    { kind: "separator" },
    { kind: "new", label: t("action.new") },
    { kind: "show", label: t("tray.show") },
    ...(notifications === null ? [] : [{ kind: "notifications", label: t("tray.notifications"), checked: notifications } as const]),
    { kind: "separator" },
    ...updateItem(update, t),
    { kind: "quit", label: t("tray.quit") },
  );
  return items;
}
