# Desktop app in the Fyso design system

Branch `feat/desktop-app-design` (local), on `feat/desktop-app`. The window now follows the "Fyso Panel" design system, the same visual language as the framework panel (`template/framework/panel/src/styles.css`). Behaviour is unchanged: preload, IPC, main-process logic, registry and install flow are as they were.

## What changed, view by view

| View | Before | Now |
| --- | --- | --- |
| Header | `h1` and a plain button | Top bar: the Fyso mark (28 px, white on dark) and "Fyso", a quiet running count ("5 de 9 en marcha", hidden below 640 px), a warning pill when something needs attention, "Nuevo entorno…" as the one violet action. Content centred at 880 px from the minimum window up to 1920 px |
| Environment rows | A bordered card each, state as coloured bold text, ports as plain text | Rows in one card, hairline separated. Running is a green dot and grey text; stopped `−` and grey; starting and stopping a spinner and the gerund; failed and missing a status pill with `×` or `!`. Ports are 12 px JetBrains Mono metadata. Start/stop and "Abrir panel" are soft pill buttons, folder and current are ghost, removal is danger text. The current row has an accent edge and an "Actual" pill. Long names truncate with an ellipsis (full name as tooltip) |
| Access line | Grey text, red bold when lost | Connected: green dot, grey. Checking: spinner. Unreachable: `!` in amber. Not connected: `?` grey. No access and revoked: a red-soft alert in the row with `×` |
| Failure and missing hints | Red 12 px text | Red-soft and amber-soft boxes in the row |
| Empty list | One grey line | Empty state: violet `+` circle, Demo title, one sentence pointing at "Nuevo entorno" |
| No-tray notice, registry error, pending install | Left-bordered paragraph | Alerts: amber `!`, red `×`, violet with a spinner (install running) or amber (unfinished) and a "Ver" soft button |
| First-run choice | Two plain buttons | Two cards with title, description and an arrow; hover turns them violet-soft. They still act on click |
| Local form | Stacked labels, a select | Fields in a two-column grid that collapses to one; 38 px inputs, 8 px radius; folder as a mono read-only box with "Elegir…"; the engine as three radio cards; port input in mono; errors and the preflight block as a red-soft alert; development source as an amber mono alert; "Crear entorno" as the primary action under a hairline |
| Fyso Business | Plain headings and lists | Demo titles ending in a period; departments as a hairline list with roles right-aligned; legacy projects as selectable rows; "ya tenés" as an amber alert; refused, no access and failures as red-soft alerts that keep Biz's own words; sign-in again and cancel as ghost buttons |
| Progress | Numbered list in colours | Step list: `✓` for past stages, a spinner for the current one, dashed rings for the next; elapsed time in mono; "Cancelando…" disabled with a spinner; output tail in a mono box under "Detalles" |
| Done | Heading and two buttons | Centred green `✓`, title, help, "Abrir panel" primary and "Ver entornos" soft |
| Unfinished install | Heading, red text, two buttons | Title, the folder sentence, the failed step as a red alert, doctor's checks in a mono box, the log path in mono, "Reanudar" primary and "Eliminar lo creado" as danger text (both get a spinner and the gerund while busy) |
| Remove from the list | Native message box | Unchanged: it is `dialog.showMessageBox` in the main process, so it cannot be styled without a new IPC round trip. Its Spanish copy moved to voseo |
| Tray | The mark, white | Unchanged; the icon now loads from the panel's `fyso-mark-white.png` instead of a byte-identical copy |

Both themes follow `prefers-color-scheme`, which Electron takes from the system theme: `driver/design.ts` turns off Playwright's own light emulation, sets `nativeTheme.themeSource`, and waits for the page's media query to follow (measured: body `rgb(245, 245, 246)` light, `rgb(14, 14, 18)` dark, in the checkout and in the AppImage). The dark theme is the panel's own (`#0e0e12` page, `#26252d` surfaces, hairline edges instead of shadows), not an inversion. The window's background colour is set from `nativeTheme` so a launch does not flash (inferred: no launch was filmed in dark). Transitions are 220 ms with `cubic-bezier(0.6, 0, 0.2, 1)`; `prefers-reduced-motion` stops animations and transitions. Keyboard focus shows a 2 px ring in `--fy-focus` ([dark-min-focus.png](design/dark-min-focus.png)).

## One source for brand assets and tokens

- Fonts and mark: `app://fyso/assets/` serves `template/framework/panel/src/assets/` in development and in the Playwright driver (both run the checkout). A package carries the same files as `extraResources` (`resources/brand/`), copied by electron-builder from the panel folder at build time. `installer/desktop/assets/` (two copies of the marks) is deleted.
- JetBrains Mono: the same `@fontsource/jetbrains-mono` 5.3.0 pin the panel uses, as a dev dependency; only `jetbrains-mono-latin-400-normal.woff2` ships.
- Tokens: the window's stylesheet holds the panel's `.fy-light` and `.fy-dark` values. `test/main/design.test.ts` fails if any of them differs from the panel's.
- The content security policy gained `font-src 'self'`; everything is still served from `app://fyso`.

## Copy

43 Spanish strings move from tú to voseo with the same meaning ("Creá", "Elegí", "Iniciá sesión", "podés", "tenés", "Pedile", "acá" for "aquí"). Third-person verbs stay ("Fyso vuelve a intentarlo solo"). Buttons keep the infinitive, as in the panel ("Iniciar sesión en Fyso Business"). Thirteen Spanish title keys end with a period, as brand titles do (nine of them change only that). English is as it was. Four keys are new in both languages: `list.empty_title`, `list.empty_help`, `list.summary`, `list.attention`; the empty state has its own title key so the tray's "Todavía no hay entornos" keeps no period. The literals the drivers and tests rely on are kept ("barra superior", "Desconectar", "Conectar con Fyso Business", "departamento").

## Driver hooks

Every id, `data-*` attribute, `article.environment`, `.hint` and `button[data-action]` stays. Each row still has one `[data-state]` and at most one `[data-access]`, and its first three text lines still carry the origin (`driver/switch.ts` reads them). The engine became radio inputs, so `driver/create.ts` and `driver/switch.ts` call `page.check('input[name="engine"][value="claude"]')`. `create.ts` ran with it; `switch.ts` was not run.

## Verification

| Check | Result |
| --- | --- |
| `mise -C installer/desktop run test` | 121 tests pass (120 before, plus the token parity test), type check clean (measured) |
| Screenshots, both themes, 560×480 and 1920 wide (the window manager gives 1919×1043) | `driver/design.ts` under `dbus-run-session`: 23 views at the minimum size and 7 wide, per theme. Asserted: each theme reached through the system theme, no horizontal overflow, the four font faces `loaded`, both marks decoded, one `[data-state]` per row, origin in the first three lines, no console error, failed request or HTTP error (measured) |
| Live local flow, confinement on (`driver/create.ts`, scenarios create and cancel, ports 11200–11239) | All checks passed: create in the window, doctor green, stop, start, panel behind its login, stop, nothing left listening, cancel. [f3-live.json](design/live/f3-live.json) (measured) |
| F2 with the tray on the real GNOME desktop (`driver/live.ts`, `FYSO_LIVE_TRAY=1`, port 11240) | All checks passed, including the tray menu over D-Bus and closing to the tray. [f2-live.json](design/live/f2-live.json), [tray](design/live/f2-tray-topbar.png) (measured) |
| Linux package (`mise run package`) | AppImage and .deb built; `resources/brand/` holds the four woff2 files and both marks. The AppImage, driven by `driver/design.ts` with `FYSO_LIVE_APP` and Chromium's sandbox on, loaded all four fonts and both images with no console error or failed request ([packaged/](design/packaged/)) (measured) |
| `scripts/check-paths.sh` | exit 0 before every commit |
| Contrast | Not measured; the colours are the panel's tokens, which the design system specifies for both themes (inferred) |

The live runs used commit `bda72c9`. The commit after it changes only CSS, locale strings and the screenshot driver; the screenshots, tests and package check were redone on it.

The drivers' own evidence files were restored after these runs; their outputs from this branch are under [design/live/](design/live/).

## Screenshots: live or recorded

The list screenshots (`*-list.png`, `*-list-no-tray-pending.png`, `dark-min-focus.png`) were regenerated on 2026-11-30, when the current environment was removed ([no-current.md](no-current.md)); they no longer show the "Actual" pill described above.

- Live, from real installs: [design/live/](design/live/) (choice, form, running, done, list, cancelled, and F2's window and tray).
- Recorded state, drawn by the real app: every file `design/<theme>-<size>-<view>.png`. `driver/design.ts` launches this checkout against an empty, isolated `FYSO_HOME` and pushes each view over the window's own channels (`fyso:snapshot`, `fyso:create-view`, `fyso:biz-view`, `fyso:view`) from the main process. Nothing in the app was added for this. Fyso Business views (signing in, organization, refused, no access, projects, empty) and the access states come only from these fixtures; the local Biz stack was not started. Paths in them are invented.

| View | Light | Dark |
| --- | --- | --- |
| List, every state | [min](design/light-min-list.png) · [wide](design/light-wide-list.png) | [min](design/dark-min-list.png) · [wide](design/dark-wide-list.png) |
| Empty list | [min](design/light-min-list-empty.png) · [wide](design/light-wide-list-empty.png) | [min](design/dark-min-list-empty.png) · [wide](design/dark-wide-list-empty.png) |
| No tray, install running | [min](design/light-min-list-no-tray-pending.png) | [min](design/dark-min-list-no-tray-pending.png) |
| Registry error, install unfinished | [min](design/light-min-list-registry-error-partial.png) | [min](design/dark-min-list-registry-error-partial.png) |
| Choice | [min](design/light-min-choice.png) · [wide](design/light-wide-choice.png) | [min](design/dark-min-choice.png) · [wide](design/dark-wide-choice.png) |
| Form, development source | [min](design/light-min-form.png) · [wide](design/light-wide-form.png) | [min](design/dark-min-form.png) · [wide](design/dark-wide-form.png) |
| Form, invalid fields | [min](design/light-min-form-invalid.png) | [min](design/dark-min-form-invalid.png) |
| Form, confinement preflight | [min](design/light-min-form-prerequisites.png) | [min](design/dark-min-form-prerequisites.png) |
| Progress | [min](design/light-min-running.png) · [wide](design/light-wide-running.png) | [min](design/dark-min-running.png) · [wide](design/dark-wide-running.png) |
| Progress, Biz, cancelling | [min](design/light-min-running-biz-cancelling.png) | [min](design/dark-min-running-biz-cancelling.png) |
| Done | [min](design/light-min-done.png) | [min](design/dark-min-done.png) |
| Unfinished, resumable | [min](design/light-min-partial-failed.png) · [wide](design/light-wide-partial-failed.png) | [min](design/dark-min-partial-failed.png) · [wide](design/dark-wide-partial-failed.png) |
| Unfinished, removing | [min](design/light-min-partial-removing.png) | [min](design/dark-min-partial-removing.png) |
| Biz signing in (development) | [min](design/light-min-biz-signing-in.png) | [min](design/dark-min-biz-signing-in.png) |
| Biz listing | [min](design/light-min-biz-listing.png) | [min](design/dark-min-biz-listing.png) |
| Biz organization, member | [min](design/light-min-biz-organization.png) · [wide](design/light-wide-biz-organization.png) | [min](design/dark-min-biz-organization.png) · [wide](design/dark-wide-biz-organization.png) |
| Biz organization, admin | [min](design/light-min-biz-organization-admin.png) | [min](design/dark-min-biz-organization-admin.png) |
| Biz chosen, form | [min](design/light-min-biz-chosen-form.png) | [min](design/dark-min-biz-chosen-form.png) |
| Biz no access | [min](design/light-min-biz-no-access.png) | [min](design/dark-min-biz-no-access.png) |
| Biz refused | [min](design/light-min-biz-refused.png) | [min](design/dark-min-biz-refused.png) |
| Biz unreachable | [min](design/light-min-biz-failed.png) | [min](design/dark-min-biz-failed.png) |
| Biz projects (legacy) | [min](design/light-min-biz-projects.png) | [min](design/dark-min-biz-projects.png) |
| Biz empty (legacy) | [min](design/light-min-biz-empty.png) | [min](design/dark-min-biz-empty.png) |

## Not matched to the system

- The remove confirmations ("Quitar de la lista", "Eliminar lo creado") are native message boxes, not the design system's dialog.
- The tray menu is native.
- The Fyso Business callback page in the browser keeps its one-line inline style.
- At the minimum width a row's five actions wrap to two lines.
- Fixture views run one after another, so the name field keeps the last Biz organization's name ("Clínica Norte" in the dark form screenshots), as the real form would.
- The top bar's counts in the "Nuevo entorno" screenshots come from the list fixture.
- The repository has no screenshot of the panel with its current fonts; the comparison was against the panel's stylesheet and an older screenshot ([setup-desktop.png](../composio-setup/setup-desktop.png)).
