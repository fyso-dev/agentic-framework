// Whether the desktop shows tray icons. Electron's Tray never fails on Linux: without a
// StatusNotifierItem host it falls back to GtkStatusIcon, which GNOME no longer shows. So ask
// the session bus whether a host is registered (on GNOME, the AppIndicator extension), using
// gdbus from GLib, which every GTK desktop has.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function traySupported(platform: NodeJS.Platform = process.platform): Promise<boolean> {
  if (platform !== "linux") return true; // macOS menu bar and the Windows notification area always exist
  try {
    const { stdout } = await run(
      "gdbus",
      [
        "call", "--session",
        "--dest", "org.kde.StatusNotifierWatcher",
        "--object-path", "/StatusNotifierWatcher",
        "--method", "org.freedesktop.DBus.Properties.Get",
        "org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered",
      ],
      { timeout: 3000 },
    );
    return /\btrue\b/.test(stdout);
  } catch {
    return false; // no watcher, no session bus or no gdbus: the window must stay the way back in
  }
}
