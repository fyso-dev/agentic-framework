# F2 app shell: live checks (2026-11-27, Ubuntu 24.04 GNOME on X11, `ubuntu-appindicators` enabled)

Branch `feat/desktop-app-f2-shell`. Driver: `installer/desktop/driver/live.ts` (Playwright 1.65.1 Electron support, Electron 45.4.1, unpackaged). Raw results: [f2-live.json](f2-live.json) (real desktop) and [f2-live-no-tray.json](f2-live-no-tray.json) (simulated desktop without a tray).

## Isolation

- `FYSO_HOME` was a fresh folder `<spike-workspace>/f2-home-*`, and Chromium's profile was inside it.
- `XDG_STATE_HOME` was `<spike-workspace>/state`. That is the F0 spike's state, whose `fyso/projects.txt` lists five disposable projects on ports 8400 to 8480. The launch reconcile imported those five.
- Only `<spike-workspace>/projects/desktop-spike` (port block 8400–8419, `FYSO_CONFINE=off` in its `mise.local.toml`) was started.
- The driver refuses to run if that block has a listener before it starts.
- The person's own registry and environments were not read or written.
- `~/.config/openmausbot` and `mimeapps.list` had timestamps that matched one of these runs. A separate `up` of the same project changed neither. Its OpenMausBot server held no file under `~/.config` and used the project's `.data/omb`. The earlier timestamps were a coincidence (measured).

Command, from `installer/desktop`:

```
FYSO_LIVE_WORKSPACE=<spike-workspace> FYSO_LIVE_START=<spike-workspace>/projects/desktop-spike \
FYSO_LIVE_PASSWORD_FILE=<spike-workspace>/projects/desktop-spike.password FYSO_LIVE_TRAY=1 mise run live
```

## Results (measured; the last full run on the real desktop)

| Box | Result | How |
|---|---|---|
| Perf: launch to rendered list | 479, 480, 492 ms over three launches (budget 3000 ms) | Measured from Playwright's `electron.launch` call until the window lists the registry's rows. The app is unpackaged and the cache was warm. The first launch includes the reconcile write. All five environments were stopped, so every probe found no socket. The first paint waits for one probe round, and each probe has a 2 s timeout, so a hung socket could use most of the budget (inferred). |
| List matches the registry | 5 rows, in registry order, all `stopped` | DOM ids compared with `environments.json` |
| Start | `starting` → `running` in 8.6 s; listeners on 8400, 8401, 8404–8406, 8408, 8409; socket `/tmp/fyso-desktop-spike-8400.sock` present; the tray entry read `Desktop Spike · En marcha` | Clicked "Iniciar" in the window. The app runs `mise run up` in the project. The state is read from the process-compose socket. |
| Panel answers 200 behind its login | anonymous `302`; `POST /api/user/login` `200`; then panel `200` with `<title>Fyso</title>` | HTTP through the project's gateway with the panel password from its file. The password is never printed. |
| Open panel, open folder | the app called `shell.openExternal("http://panel.desktop-spike-8400.localhost:8400")` and `shell.openPath(<the project folder>)` | The driver replaced those two Electron functions with recorders before clicking, so no real browser or file manager opened. This proves that the click reaches the system opener with the right target. It does not prove that the browser opened. |
| Stop | `stopping` → `stopped` in 0.27 s; no listener in 8400–8419; socket gone | Clicked "Detener" (`mise run down`), then `ss -ltn` |
| Make current from the window | `environments.json` `current` and the window's only `data-current="true"` row name the same environment | Clicked "Usar como actual" |
| Tray: icon in the top bar | [f2-tray-topbar.png](f2-tray-topbar.png) shows the white Fyso mark left of the other indicators; [f2-tray-topbar-without-app.png](f2-tray-topbar-without-app.png), taken after the app quit, does not | Right 40% of the top bar only, captured with Electron's `desktopCapturer` |
| Tray: menu lists every environment with state, marks current | `( ) Desktop Spike · Detenido`, `(x) Spike desktop · Detenido`, three more `( ) Spike desktop · Detenido`, then `Actual: …`, `Iniciar`, `Abrir panel` (disabled), `Abrir carpeta`, `Nuevo entorno…`, `Abrir Fyso`, `Salir de Fyso` | `com.canonical.dbusmenu.GetLayout` on the StatusNotifierItem that the app's main process registered |
| Tray: switching changes registry and window | after clicking `Desktop Spike · Detenido`, `environments.json` `current` is Desktop Spike, the window marks it, and the menu's radio moved | `com.canonical.dbusmenu.Event(id, "clicked")` |
| Tray: "New environment" | the window shows the placeholder view ([f2-window-new.png](f2-window-new.png)) | Same D-Bus click |
| Closing the window keeps the app in the tray | window hidden, main process alive; "Abrir Fyso" from the tray shows it again | `BrowserWindow.close()`, then a D-Bus click |
| Renderer isolation | in the page, `require` and `process` are undefined; `window.fyso` has exactly `act, onSnapshot, onView, snapshot, texts`; the page is `app://fyso/` | `page.evaluate` |
| Everything stopped at the end | the app process exited; 8400–8419 had no listener | `/proc/<pid>` and `ss` |

Screenshots: [f2-window.png](f2-window.png) (list), [f2-window-running.png](f2-window-running.png) (Desktop Spike running).

### What the tray proof covers

The GNOME AppIndicator extension talks to the app over D-Bus. It reads the menu with `GetLayout` and reports a click with `Event`. The driver made the same calls to the item whose bus connection belongs to the app's process. This proves the exported menu, its contents and the app's click handlers, end to end through the native tray path. It does not prove the extension's drawing of the menu or its pointer handling; Playwright cannot click a native menu, and the host has no `xdotool`. The two top-bar captures prove that the icon is shown.

## Desktop without a tray (simulated)

Run under `dbus-run-session -- xvfb-run -a`, a private session bus with no StatusNotifierWatcher:

- the app detected no tray (`gdbus` found no watcher);
- the window showed the notice ([f2-window-no-tray.png](f2-window-no-tray.png));
- closing the window ended the app.

The same start, panel, stop and make-current checks passed there (start 8.9 s). This was not a real desktop without the extension. A real stock GNOME session without `ubuntu-appindicators` is unverified.

## Caveats (measured)

- **Chromium's OS sandbox was off.** `chrome-sandbox` in `node_modules` is not root-owned 4755, and this host restricts unprivileged user namespaces, so `scripts/electron.sh` and the driver pass `--no-sandbox`. `sandbox: true` in `webPreferences` still applies Electron's renderer restrictions (no Node, limited preload). A root-owned helper in the package is F6.
- **npm 11.12.1 did not run Electron's install script.** The `app` and `live` tasks run `node node_modules/electron/install.js` when the binary is missing.
- English copy is covered by the locale key test only. The live runs used `FYSO_LANG=es`.
