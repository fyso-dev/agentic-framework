# Tray menu: one submenu per environment (2026-11-30, Ubuntu 24.04 GNOME, `ubuntu-appindicators`)

Branch `feat/desktop-app-tray-submenus`. Driver: `installer/desktop/driver/live.ts` with the tray helpers in `installer/desktop/driver/tray.ts` (Electron 45.4.1, unpackaged, `FYSO_LANG=es`). Raw results: [tray-submenus-live.json](tray-submenus-live.json). The driver writes `f2-live.json` and the F2 screenshots; this run's JSON was kept under the new name and the F2 files were restored, so the F2 evidence still describes its own run.

## Why

Clicking an environment in the tray only made it current. Its actions sat in a separate "Actual: …" block, so opening a panel took two clicks and was not discoverable. Each environment now opens a submenu with its own actions.

## The menu

```
Tray Uno · Detenido      >  Abrir panel        (enabled only when running)
✓ Tray Dos · Detenido    >  Iniciar / Detener  (window rule: Detener when it can stop)
                            Abrir carpeta
                            ─────
                            Usar como actual   (checked and disabled on the current one)
─────
Nuevo entorno…
Abrir Fyso
─────
Salir de Fyso
```

- The current environment is marked with `✓ ` at the start of its label (locale key `tray.environment_current`). Electron cannot export a check and a submenu on one item (measured). A submenu parent goes out with `children-display: submenu` and no `toggle-type`, as in the layout below. A probe that gave the environment item `type: "checkbox"` got a `checkmark` toggle but lost the submenu. The mark wraps the existing label, so "Sin acceso" stays on it.
- The enabled rules are the window's (`availableActions`, `renderer/app.js` `row()`). Two states leave entries out: a failed environment has no "Abrir panel", and an environment whose folder is gone has neither "Abrir panel" nor start or stop. It still has "Abrir carpeta", as in the window.
- The clicks go to the same handler as before (`environments.act`), so the actions behave as they did.
- With no environments the menu shows the empty line, then "Nuevo entorno…".

## Isolation

- `FYSO_HOME` was a fresh `<spike-workspace>/f2-home-*`, and `XDG_STATE_HOME` was `<spike-workspace>/state`. The workspace is `desktop-spike/tray`.
- Two disposable projects were created there with `install.py` from this checkout: `Tray Uno` on ports 11600–11619 and `Tray Dos` on 11620–11639. They were stopped before the run.
- The driver addressed only the StatusNotifierItem whose bus connection belongs to the app's main process. No other tray item was read or clicked.
- The person's own registry, environments and tray item were not touched. After the run, ports 11600–11799 had no listener and no `/tmp/fyso-*-116*.sock` was left.

Command, from `installer/desktop`:

```
FYSO_LIVE_WORKSPACE=<spike-workspace> FYSO_LIVE_START=<spike-workspace>/projects/tray-uno \
FYSO_LIVE_PASSWORD_FILE=<spike-workspace>/tray-uno.password FYSO_LIVE_TRAY=1 FYSO_LIVE_LAUNCHES=1 mise run live
```

## Results (measured; 13 of 13 checks passed)

| Check | Result | How |
|---|---|---|
| Unit: menu model | 123 tests and the type check pass. They cover running, stopped, starting, stopping, failed, missing, a stack coming up on its own, current and non-current, lost and unreachable Biz access, and the empty and unreadable registry. | `mise -C installer/desktop run test` |
| Layout has submenus | One top-level entry per environment, each with its own five children (layout below) | `GetLayout(0, -1)` read with `busctl --json`, which keeps the nesting |
| Start from a submenu | "Iniciar" under the non-current `Tray Uno`: `starting` → `running` in 9.4 s | `AboutToShow(parent)`, then `Event(child, "clicked")` |
| Open panel from a submenu | the opener got `http://panel.tray-uno-11600.localhost:11600`, then "Abrir carpeta" got the project folder. `current` stayed `Tray Dos` in the registry and the window | Same D-Bus calls. `shell.openExternal` and `shell.openPath` were replaced with recorders first, so no browser or file manager opened |
| Stop from a submenu | `stopping` → `stopped` in 0.27 s; no listener left in 11600–11619 | Same D-Bus calls, then `ss -ltn` |
| "Usar como actual" from a submenu | `environments.json` `current` became `Tray Uno`, the window marked only it, and the tray moved the `✓` and the check | Same D-Bus calls |
| Rest of F2 | window start, panel behind login (`302`, then `200` signed in), open, stop, make current, close to tray, "Abrir Fyso", second launch, quit | Unchanged checks in the same run |

### Layout dump

Before, with `Tray Dos` current:

```
Tray Uno · Detenido >
    Abrir panel (disabled)
    Iniciar
    Abrir carpeta
    [ ] Usar como actual
✓ Tray Dos · Detenido >
    Abrir panel (disabled)
    Iniciar
    Abrir carpeta
    [x] Usar como actual (disabled)
Nuevo entorno…
Abrir Fyso
Salir de Fyso
```

While `Tray Uno` ran, still not current:

```
Tray Uno · En marcha >
    Abrir panel
    Detener
    Abrir carpeta
    [ ] Usar como actual
✓ Tray Dos · Detenido >
    …
```

After "Usar como actual" on `Tray Uno`, the `✓` and `[x]` moved to it. The JSON has all three dumps in full. Separators are left out of the dump.

## What this proves, and what it does not

- The GNOME AppIndicator extension reads the menu with `GetLayout` and reports clicks with `Event`. The driver made the same calls, so the exported submenus and the app's handlers are proven end to end. Every tray click was a D-Bus `Event`, not a pointer click. The window clicks in the rest of F2 were real DOM clicks through Playwright.
- That the extension draws them as submenus is inferred from its source. `dbusMenu.js` builds a `PopupSubMenuMenuItem` for an item with `children-display: submenu`. GNOME shows that as an entry that expands in place, not as a side cascade.
- The open menu could not be captured. Opening it needs a pointer click on the Shell's top bar. The host has no `xdotool`, and synthesizing input on the owner's live session was ruled out. The layout dump above stands in for it. The top-bar strip of this run showed the app's icon next to the owner's, as in F2.
- `driver/switch.ts` uses the same tray helpers and now switches through "Usar como actual". It type-checks but was not run, because it needs the local Fyso Business fixture.
- Chromium's OS sandbox was off (unpackaged `--no-sandbox`), as in every unpackaged run.
