/**
 * The mobile Apps tab. Pinned apps live in its menu (no extra tabs), so a person who may open
 * pinned apps but not the Apps page still gets the tab, with only the pins and no "All apps".
 * `null`: no tab; "link": the plain Apps link; "menu": the pins menu.
 */
export type AppsTab = null | { kind: "link" } | { kind: "menu"; allApps: boolean };

export function appsTab(appsPage: boolean, pinned: number): AppsTab {
  if (pinned > 0) return { kind: "menu", allApps: appsPage };
  return appsPage ? { kind: "link" } : null;
}
