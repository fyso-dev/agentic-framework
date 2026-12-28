// What the shell of the app does differently per operating system, in one table, so main.ts
// branches on a trait instead of on process.platform.

export type DesktopTraits = {
  /** The tray image (a file of the brand folder), its height in pixels, and whether macOS draws it as a template. */
  readonly trayIcon: { readonly file: string; readonly height: number; readonly template: boolean };
  /** The standard application menu (copy, paste, hide, quit), which macOS apps are expected to have. */
  readonly appMenu: boolean;
  /** The AppImage writes its own launcher entry (src/main/desktop-entry.ts). */
  readonly desktopEntry: boolean;
  /** Refuse to run a package without Chromium's sandbox: only the AppImage launcher adds --no-sandbox. */
  readonly sandboxGuard: boolean;
  /**
   * Notifications follow the freedesktop specification: the body is read as markup, and Electron
   * (45.4.1) does not pass `silent` on, so a quiet one is of low urgency instead.
   */
  readonly freedesktopNotifications: boolean;
};

const TRAITS: Readonly<Record<"linux" | "darwin" | "win32", DesktopTraits>> = {
  linux: {
    trayIcon: { file: "fyso-mark-white.png", height: 22, template: false },
    appMenu: false,
    desktopEntry: true,
    sandboxGuard: true,
    freedesktopNotifications: true,
  },
  // A menu bar item: a template image (macOS takes its shape and draws it for the bar's colour), no title.
  darwin: {
    trayIcon: { file: "fyso-mark-white.png", height: 16, template: true },
    appMenu: true,
    desktopEntry: false,
    sandboxGuard: false,
    freedesktopNotifications: false,
  },
  // The notification area is light or dark: the coloured mark reads on both.
  win32: {
    trayIcon: { file: "fyso-mark.png", height: 16, template: false },
    appMenu: false,
    desktopEntry: false,
    sandboxGuard: false,
    freedesktopNotifications: false,
  },
};

/** The traits of `platform`; other Unix systems behave as Linux. */
export function desktopTraits(platform: NodeJS.Platform): DesktopTraits {
  return platform === "darwin" || platform === "win32" ? TRAITS[platform] : TRAITS.linux;
}
