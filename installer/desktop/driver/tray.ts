// The tray, over D-Bus: the calls the GNOME AppIndicator extension makes. It reads the menu
// with com.canonical.dbusmenu GetLayout, sends AboutToShow when a submenu opens, and reports a
// click with Event. Only the StatusNotifierItem whose bus connection belongs to the app's own
// process is ever addressed, never another app's icon.
import { run, sleep } from "./helpers.ts";

export type Tray = { readonly bus: string; readonly item: string; readonly menu: string };

export type MenuEntry = {
  readonly id: number;
  readonly label: string;
  readonly toggle: string | null;
  readonly checked: boolean;
  readonly enabled: boolean;
  /** Separators are left out; a submenu parent has children here. */
  readonly children: readonly MenuEntry[];
};

async function gdbus(dest: string, path: string, method: string, ...args: string[]): Promise<string> {
  return (await run("gdbus", ["call", "--session", "--dest", dest, "--object-path", path, "--method", method, "--", ...args])).stdout;
}

export async function trayItem(pid: number): Promise<Tray> {
  for (let i = 0; i < 40; i++) {
    const items = await gdbus("org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", "org.freedesktop.DBus.Properties.Get", "org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems");
    for (const [, bus, path] of items.matchAll(/'(:[\d.]+)@([^']+)'/g)) {
      const owner = await gdbus("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus.GetConnectionUnixProcessID", bus!);
      if (Number(/uint32 (\d+)/.exec(owner)?.[1]) !== pid) continue;
      const menu = await gdbus(bus!, path!, "org.freedesktop.DBus.Properties.Get", "org.kde.StatusNotifierItem", "Menu");
      return { bus: bus!, item: path!, menu: /'([^']+)'/.exec(menu)![1]! };
    }
    await sleep(250);
  }
  throw new Error("no StatusNotifierItem registered by the app");
}

type Variant = { type: string; data: unknown };
type Node = [number, Record<string, Variant>, Variant[]];

function entry([id, props, children]: Node): MenuEntry | null {
  if (props.type?.data === "separator") return null;
  return {
    id,
    label: String(props.label?.data ?? ""),
    toggle: (props["toggle-type"]?.data as string | undefined) ?? null,
    checked: props["toggle-state"]?.data === 1,
    enabled: props.enabled?.data !== false,
    children: children.map((c) => entry(c.data as Node)).filter((e): e is MenuEntry => e !== null),
  };
}

/** The icon as the desktop is given it: a name or pixels, whichever this item uses. */
export async function trayIcon({ bus, item }: Tray): Promise<string> {
  const one = (name: string) => gdbus(bus, item, "org.freedesktop.DBus.Properties.Get", "org.kde.StatusNotifierItem", name).catch(() => "");
  return (await Promise.all([one("IconName"), one("IconPixmap")])).join();
}

/** The whole menu as a tree, read with busctl's JSON output so submenus keep their nesting. */
export async function trayMenu(tray: Tray): Promise<MenuEntry[]> {
  const { stdout } = await run("busctl", ["--user", "--json=short", "call", "--", tray.bus, tray.menu, "com.canonical.dbusmenu", "GetLayout", "iias", "0", "-1", "0"]);
  const [, root] = (JSON.parse(stdout) as { data: [number, Node] }).data;
  return entry(root)!.children as MenuEntry[];
}

/** The top-level entries that open a submenu: one per environment. */
export const environmentEntries = (menu: readonly MenuEntry[]) => menu.filter((e) => e.children.length > 0);

/** The menu as text, one line per entry, submenus indented: the evidence's layout dump. */
export function menuText(menu: readonly MenuEntry[], depth = 0): string[] {
  return menu.flatMap((e) => [
    `${"    ".repeat(depth)}${e.toggle === "checkmark" ? (e.checked ? "[x] " : "[ ] ") : ""}${e.label}${e.enabled ? "" : " (disabled)"}${e.children.length ? " >" : ""}`,
    ...menuText(e.children, depth + 1),
  ]);
}

/**
 * Click an entry the way the extension does, found by its labels on a fresh read (ids can change
 * when the app rebuilds the menu). `top` matches a top-level label; `child` a label in its submenu.
 */
export async function trayClick(tray: Tray, top: (label: string) => boolean, child?: string): Promise<MenuEntry> {
  const parent = (await trayMenu(tray)).find((e) => top(e.label));
  if (!parent) throw new Error("no such tray entry");
  let target = parent;
  if (child !== undefined) {
    await gdbus(tray.bus, tray.menu, "com.canonical.dbusmenu.AboutToShow", String(parent.id));
    const found = parent.children.find((c) => c.label === child);
    if (!found) throw new Error(`no "${child}" in ${parent.label}: ${parent.children.map((c) => c.label).join(" | ")}`);
    target = found;
  }
  await gdbus(tray.bus, tray.menu, "com.canonical.dbusmenu.Event", String(target.id), "clicked", "<int32 0>", "0");
  return target;
}
