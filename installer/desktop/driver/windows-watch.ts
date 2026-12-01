// Visible top-level windows on a Windows desktop, to prove an environment shows none: every visible
// top-level window (EnumWindows + IsWindowVisible), its process and class, compared with the ones
// there before the app started. A console program started without a console of its own shows up
// as Windows Terminal (class CASCADIA_HOSTING_WINDOW_CLASS, its title the program) or a classic
// console (ConsoleWindowClass): the window belongs to the terminal, not to the program, so the
// check names console hosts and the programs an environment runs. Used by the Windows drivers.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type ShownWindow = { readonly pid: number; readonly process: string; readonly className: string; readonly title: string };

const SCRIPT = String.raw`
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class FysoWindows {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static List<string> Visible() {
    var found = new List<string>();
    EnumWindows((h, p) => {
      if (!IsWindowVisible(h)) return true;
      var title = new StringBuilder(512); GetWindowText(h, title, 512);
      var cls = new StringBuilder(256); GetClassName(h, cls, 256);
      uint owner; GetWindowThreadProcessId(h, out owner);
      found.Add(owner + "\t" + cls + "\t" + title.ToString().Replace("\t", " "));
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$tab = [string][char]9
foreach ($line in [FysoWindows]::Visible()) {
  $owner, $cls, $title = $line -split $tab, 3
  $name = (Get-Process -Id ([int]$owner) -ErrorAction SilentlyContinue).ProcessName
  [string]::Join($tab, @($owner, $name, $cls, $title))
}`;

export async function visibleWindows(): Promise<ShownWindow[]> {
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { windowsHide: true, maxBuffer: 8 << 20 });
  return stdout
    .split(/\r?\n/)
    .filter((l) => l.includes("\t"))
    .map((l) => {
      const [pid, process, className, title] = l.split("\t");
      return { pid: Number(pid), process: process ?? "", className: className ?? "", title: title ?? "" };
    });
}

const key = (w: ShownWindow) => `${w.process}|${w.className}|${w.title}`;

/** Console hosts and the programs an environment runs (and the editor a .sh file association opens). */
const ENVIRONMENT = /^(windowsterminal|openconsole|conhost|cmd|powershell|pwsh|node|mise|caddy|dagu|process-compose|tinyauth|openmausbot|pi|claude|codex|git|bash|sh|uv|uvx|python|notepad)$/i;
const CONSOLE_CLASS = /^(ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS)$/;
export const fromEnvironment = (w: ShownWindow) => ENVIRONMENT.test(w.process) || CONSOLE_CLASS.test(w.className);

/**
 * Sample the desktop every `everyMs` until stop(): the windows not there at `baseline` (by process,
 * class and title), each once, with the label of the moment it was first seen.
 */
export function watchWindows(baseline: readonly ShownWindow[], everyMs = 4000): { mark: (label: string) => void; sample: () => Promise<void>; stop: () => Promise<{ seen: (ShownWindow & { at: string })[]; samples: number; errors: string[] }> } {
  const before = new Set(baseline.map(key));
  const seen = new Map<string, ShownWindow & { at: string }>();
  const errors: string[] = [];
  let label = "start";
  let samples = 0;
  let stopped = false;
  const sample = async () => {
    try {
      for (const w of await visibleWindows()) if (!before.has(key(w)) && !seen.has(key(w))) seen.set(key(w), { ...w, at: label });
      samples++;
    } catch (error) {
      if (errors.length < 5) errors.push((error as Error).message.slice(0, 300));
    }
  };
  const loop = (async () => {
    while (!stopped) {
      await sample();
      await new Promise((r) => setTimeout(r, everyMs));
    }
  })();
  return {
    mark: (next) => void (label = next),
    sample,
    stop: async () => ((stopped = true), await loop, { seen: [...seen.values()], samples, errors }),
  };
}
