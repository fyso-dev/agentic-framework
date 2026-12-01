// A person who runs the AppImage directly has no launcher entry, and GNOME then shows a generic
// icon for the window (it takes an app's icon from its .desktop file, not from the window). The
// .deb installs its own entry; for the AppImage the app writes one in the person's profile.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const DESKTOP_ID = "fyso.desktop";

/** Quote one argument of a desktop entry's Exec line (Desktop Entry Specification). */
function quoteExec(path: string): string {
  return `"${path.replace(/([\\"`$])/g, "\\$1").replace(/%/g, "%%")}"`;
}

export function desktopEntry(input: { appImage: string; icon: string; comment: string }): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Fyso",
    `Comment=${input.comment.replace(/\s+/g, " ")}`,
    `Exec=${quoteExec(input.appImage)}`,
    `Icon=${input.icon}`,
    "Terminal=false",
    "Categories=Development;",
    // The window's WM_CLASS, so the dock ties the running window to this entry.
    "StartupWMClass=fyso",
    "",
  ].join("\n");
}

export type DesktopEntryPaths = { entry: string; icon: string };

export function desktopEntryPaths(env: NodeJS.ProcessEnv, home: string): DesktopEntryPaths {
  const data = env.XDG_DATA_HOME || join(home, ".local", "share");
  return { entry: join(data, "applications", DESKTOP_ID), icon: join(data, "icons", "hicolor", "512x512", "apps", "fyso.png") };
}

/**
 * Write the launcher entry for this AppImage, or refresh it when the file moved. Returns whether
 * anything was written. It never throws: a missing icon in the dock must not stop the app.
 */
export async function ensureDesktopEntry(input: {
  appImage: string | undefined;
  iconSource: string;
  paths: DesktopEntryPaths;
  comment: string;
}): Promise<boolean> {
  if (!input.appImage) return false;
  try {
    const wanted = desktopEntry({ appImage: input.appImage, icon: input.paths.icon, comment: input.comment });
    const current = await readFile(input.paths.entry, "utf8").catch(() => null);
    if (current === wanted) return false;
    await mkdir(dirname(input.paths.icon), { recursive: true });
    await copyFile(input.iconSource, input.paths.icon);
    await mkdir(dirname(input.paths.entry), { recursive: true });
    await writeFile(input.paths.entry, wanted, { mode: 0o644 });
    return true;
  } catch {
    return false;
  }
}
