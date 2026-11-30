# Desktop app without a current environment (2026-11-30, Ubuntu 24.04 GNOME)

Branch `feat/desktop-app-no-current` (local), on `feat/desktop-app`. Driven unpackaged (Electron 45.4.1, `FYSO_LANG=es`); the AppImage and .deb were rebuilt from the same sources.

## Why

"Usar como actual" came from the macOS app, where the `fyso` command line acts on the current environment by default. In this app every environment has its own actions in its row and in its tray submenu, and environments run side by side. No action depended on which one was current: it drew a mark and remembered the choice. A row's five buttons also wrapped onto two lines at the minimum window width.

## What a person sees now

- Window: each row has start or stop, "Abrir panel", "Abrir carpeta" and "Quitar de la lista". There is no "Usar como actual" button, no "Actual" pill and no violet edge. At 560 px every row's four actions sit on one line (`driver/design.ts` asserts it: one `offsetTop` per row, measured on all ten rows in the dark theme; the light screenshot shows the same). Before, "Quitar de la lista" wrapped onto a second line in every row and the list was 2261 px tall; it is now 1858 px.
- Tray: one entry per environment, `name · state`, with no `✓`. Its submenu is "Abrir panel", "Iniciar" or "Detener", "Abrir carpeta", with no separator and no "Usar como actual". The icon's tooltip is "Fyso".
- Order: registry order, which is the order environments were added. A created or brought one is appended last. Re-registering a folder already listed keeps its place.
- After creating or bringing an environment the "done" view is unchanged: it names the environment and offers "Abrir panel" and "Ver entornos". Before, the new row also got the current mark; nothing replaces it.

## Registry

The file format and version are unchanged. The app never sets `current`: it keeps the value it finds. Two writes remain, both for compatibility. Removing the environment `current` names clears it, because a `current` that names no environment makes the file corrupt. The launch reconcile still imports the macOS app's current selection when `current` is empty.

## Biz access check

Switching used to force an immediate check. Now the 2 s poll asks a running Fyso Business environment again once its answer is a minute old, whether the window is shown or hidden. A trigger on showing or focusing the window, kept to the same once-a-minute limit, could never ask sooner than the poll, so none was added. Launch is unchanged.

## Screenshots

Recorded state drawn by the real app (`driver/design.ts` under `dbus-run-session`, isolated `FYSO_HOME` and `XDG_STATE_HOME`):

| Theme | Minimum (560×480) | Wide (1919×1043) |
|---|---|---|
| Light | [light-min-list.png](design/light-min-list.png) | [light-wide-list.png](design/light-wide-list.png) |
| Dark | [dark-min-list.png](design/dark-min-list.png) | [dark-wide-list.png](design/dark-wide-list.png) |

Also regenerated: [light-min-list-no-tray-pending.png](design/light-min-list-no-tray-pending.png), [dark-min-list-no-tray-pending.png](design/dark-min-list-no-tray-pending.png), [dark-min-focus.png](design/dark-min-focus.png). Live window from the tray run: [no-current-window.png](no-current-window.png).

## Verification

| Check | Result |
|---|---|
| `mise -C installer/desktop run test` | 122 tests and the type check pass (measured). One tray test that only covered "make current" was removed; the others were rewritten. New cases: create leaves an existing `current` as it is and appends; no action changes `current`; no environment view carries it; no action asks Biz access before the answer is a minute old. |
| `driver/live.ts` with the tray (`FYSO_LIVE_TRAY=1`, one disposable project on ports 11800–11819) | 14 of 14 checks passed (measured): [no-current-live.json](no-current-live.json). Rows carry exactly start, open panel, open folder, remove; no `[data-current]` or "Actual" pill. The tray exports no toggle and no `✓`; each submenu is "Abrir panel", "Iniciar", "Abrir carpeta". Start, open panel, open folder and stop from the submenu worked (the opener got `http://panel.nc-uno-11800.localhost:11800` and the folder). `current` on disk was the same at the start and end of the run (it was empty in this fixture; the non-empty case is covered by the unit tests). |
| `driver/design.ts` | Passed: both themes, minimum and wide, no horizontal overflow, fonts loaded, no console error or failed request, row actions on one line at 560 px in the dark theme (measured). |
| `driver/switch.ts` | Type-checks; not run (it needs the local Fyso Business stack). Its switch timing is replaced by `moving`: open each running environment's panel from the window and from its tray submenu and assert that environment's URL, untimed, since the click only hands a URL to the system opener. Its access scenarios now wait up to 100 s for the once-a-minute check instead of forcing one by switching (inferred to be enough: 60 s plus the extension's 25 s limit). |
| `driver/create.ts`, `driver/biz.ts` | Type-check; assert that creating or bringing an environment leaves `current` empty. Not run. |
| `mise -C installer/desktop run package` | AppImage and .deb built; the packaged `app.asar` has no `make-current` (measured). |
| `scripts/check-paths.sh` | exit 0 before each commit. |

## Isolation

`FYSO_HOME` and `XDG_STATE_HOME` were fresh folders under `<spike-workspace>` (`desktop-spike/nocurrent`). The fixture project was created there with `install.py` from this checkout on 11800–11819 and stopped before the run. The tray driver addressed only the StatusNotifierItem owned by the app's own process. After the runs no port in 11800–11999 listened and no `/tmp/fyso-*-118*.sock` was left. The `f2-*` evidence files the driver overwrites were restored.
