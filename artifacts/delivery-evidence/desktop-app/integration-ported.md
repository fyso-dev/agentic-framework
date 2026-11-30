# The desktop app with fyso-ext-biz, by organization: live integration (2026-11-30, Ubuntu 24.04, Linux 7.0)

The desktop app (bringing a Fyso Business environment by organization) and an fyso-ext-biz build with the pieces the app needs (`GET /access` on its panel socket, the socket removed on stop, the sign-in route of [panel-signin-403.md](panel-signin-403.md)) were built and tested apart. This run drives them together against a local Fyso Business, through the app's Playwright drivers, confinement on. Labels: measured = read from a run; inferred = reasoned from code. `<run>` is a run folder in the disposable workspace, `<repo>` this checkout, `<ext-checkout>` the fyso-ext-biz checkout. No token, password or Biz secret was printed or written.

Raw results:

| Run | File |
|---|---|
| Admin brings, panel sign-in (unpackaged) | [confined/integ-live.json](confined/integ-live.json) |
| Admin brings, panel sign-in (AppImage) | [packaged/confined/integ-live.json](packaged/confined/integ-live.json) |
| Member: switching, restart, access states (unpackaged) | [integ-switch-live.json](integ-switch-live.json) |
| The same (AppImage, with the copy fix) | [packaged/integ-switch-live.json](packaged/integ-switch-live.json) |

## Setup

| Piece | What ran |
|---|---|
| Fyso Business | a local Fyso Business stack on `localhost:8787`, not modified, with one test organization and two departments |
| Extension | a clean fyso-ext-biz checkout (both drivers refuse a dirty one), through `FYSO_EXT_BIZ_SOURCE`. Every run read the installed commit back from `.copier-answers.ext-biz.yml` |
| People | an admin of the organization brings in the `biz.ts` runs; a department member who is not admin brings in the `switch.ts` runs, so that it has departments to lose |
| Isolation | fresh `FYSO_HOME` and `XDG_STATE_HOME` per run under `<run>/app` (the app puts Chromium's user data, and so its single-instance lock, under `FYSO_HOME`); port blocks 11000-11179; no `/tmp/fyso-*-11xxx.sock` before or after. Chromium OS sandbox off for the unpackaged runs (`chrome-sandbox` not root-owned), on for the AppImage. The `switch.ts` person's browser is a separate Chrome with a fresh profile in `<run>` |
| Biz changes | a throwaway control script outside the repo: remove the member's departments and restore them; stop and start Biz |

## Results (measured)

| # | Check | Result |
|---|---|---|
| 1 | Admin brings the organization (unpackaged) | Sign-in to the organization screen 31.7 s: "Tu entorno de Local Org", "Administras Local Org…", both departments "Rol: Líder", "Traer el entorno de Local Org". Created in 90.6 s (install 58.7 s). One `ext:add … -d biz_access_organization=local-org`, exit 0. Answers: `biz_access_organization: local-org`, `biz_access_project` empty. Registry origin `{organization: "local-org", organizationName: "Local Org", projectId: null}`. Listed "En marcha · Fyso Business · Local Org", access line "Con acceso en Fyso Business." 5 ms after render, `GET /access` `{"access":"connected"}`. Doctor exit 0 with "Fyso Biz MCP: authenticated and context available" and "✓ OMB and Dagu confined". Teams: both departments managed, their bots in OpenMausBot; the extension's own `team-sync` reads both `renamed`, none `pending_apply`, and `biz-teams.json` holds no `pending`. Stop 0.27 s, start from the app 24.3 s |
| 2 | Panel sign-in, restart, reload | `biz.ts`: local panel login, "Continuar con Fyso Biz", Biz consent, back on the panel, `/api/ext/biz/profile/status` 200 `{"connected":true}`, `/config/project.json` 200. `switch.ts` (member): after the same sign-in in the person's Chrome, the environment stopped from the window (0.27 s), the panel socket `/tmp/fyso-ext-biz-<port>.sock` was gone, started from the window (20.1 s), and the panel reloaded in the same Chrome: landed on the panel, no "Continuar con Fyso Biz", `/config/project.json` (behind the policy's live `app:panel` check) 200. Also after quitting and relaunching the app, both panels opened without a sign-in prompt |
| 3a | Connected | Access line "Con acceso en Fyso Business." (status, not alert); the tray entry "F5 Biz · En marcha", nothing more |
| 3b | Biz unreachable | Biz stopped: `unreachable` 2-3 ms after the switch rendered, "No se pudo comprobar el acceso: Fyso Business no responde. No quiere decir que lo hayas perdido; …", the tray entry without "Sin acceso", the environment `running`; the extension answered `unreachable`, `connection_failed` ([integ-switch-unreachable.png](packaged/integ-switch-unreachable.png)). Biz started: `connected` 256 ms after the next switch |
| 3c | The member loses their departments | `no_access` from the extension; the window "Sin acceso: …", the tray "F5 Biz · En marcha · Sin acceso". The first run showed the old copy, "(te quitaron los departamentos o el nivel)"; fixed (below). The AppImage run shows "Sin acceso: Fyso Business ya no te da acceso a este entorno porque ya no tienes departamentos en tu organización. Pide a quien la administra que te asigne uno." ([integ-switch-no-access.png](packaged/integ-switch-no-access.png)). Departments restored: `connected` 256 ms after the next switch |
| 4 | Connection revoked | The refresh token revoked at Biz's revocation endpoint (RFC 7009, 200), the access token made due: `revoked`, "Sin acceso: Fyso Business ya no acepta la conexión de este entorno, … (Fyso Biz → Desconectar, y luego Conectar con Fyso Business) …" ([integ-switch-revoked.png](packaged/integ-switch-revoked.png)). The panel's Fyso Biz page then shows "Conectado", "Desconectar" and "Fyso Business no permitió el acceso. Volvé a conectar." ([integ-switch-revoked-panel.png](packaged/integ-switch-revoked-panel.png)). Doing what the copy says, as the member: Desconectar → the page offers "Conectar con Fyso Business" ([integ-switch-revoked-disconnected.png](packaged/integ-switch-revoked-disconnected.png)) → Biz consent (no password, live Biz session) → back on the panel → the app shows `connected` 259 ms after the next switch. The copy was right; it was not changed |
| 5 | Switching beside a local environment | Ten switches from the window: median 50 ms (unpackaged) and 55 ms (AppImage), max 60 ms. One through the tray's D-Bus menu (`GetLayout`, `Event clicked`): the radio and the registry moved. Both stayed `running`. Quit: 7 and 8 listeners kept; relaunch listed both with origin and the same current in 492 ms, access `connected`. Removing the stopped local one from the list kept its folder, and a further relaunch did not bring it back |
| 6 | AppImage, item 1 | Built with `mise -C installer/desktop run package`, sandbox on: the same admin screen, created in 87.6 s (install 56.4 s), organization only, listed "Fyso Business · Local Org", access `connected`, doctor exit 0 and confined, teams `renamed` and none pending, stop 0.27 s, start 25.9 s, panel sign-in 200s. The first AppImage attempt failed 15 s in: the driver's own browser window closed during the Biz web login (`page.evaluate: Target page … closed`), before the app did anything; nothing was registered. The retry passed. One failure in two attempts; not explained. The stack points at the driver's own window, so not the app (inferred) |

After every run: no listener in 11000-11179 and no `/tmp/fyso-*-11xxx.sock`.

## Defects

| Where | What | Fix |
|---|---|---|
| App, `installer/desktop/locales/{es,en}.json` `access.no-access` | Said the person lost "los departamentos o el nivel" / "departments or level" and to have "it" given back. Under access by department there is no level | Names the departments and asks for one; `test/main/i18n.test.ts` keeps both lines honest in both locales (no level or project in the no-access line; the revoked line names the panel's real "Desconectar"/"Disconnect" and "Conectar con Fyso Business"/"Connect to Fyso Business") |
| Drivers | `switch.ts` wrote F5's evidence names and required a project name; neither driver checked the extension's team state or (in `biz.ts`) the checkout's cleanliness | Fixed in the drivers |

None in the extension build used.

## For the extension

- After Biz refuses the agent connection, the Fyso Biz page still shows the "Conectado" pill (it reads the local `oauth.json`) beside "Fyso Business no permitió el acceso. Volvé a conectar." Desconectar then Conectar fixes it, and a member who is not admin may do it.
- Setup's "Volver a autorizar" renews the person's panel sign-in; it does not replace the environment's `mcp` connection that `GET /access` checks (inferred from the extension's code). So it is not the remedy for `revoked`, and the app's copy does not name it.
- The pulled teams read `renamed` in `team-sync`, not `synced`. Not pending: `biz-teams.json` has no `pending` flag. Whether `renamed` is the state a pulled team should settle in is the extension's call.
- People still do not sync under access by department (`people-sync.json` absent, people directory empty), as on plain `main`.
- `mise run down` removes the panel socket (measured: absent after stop, and after the drivers' `down`). F4's known issue of a leftover socket blocking a port block is gone with this build.

## Not proven here

- The panel session after the server's 8-hour limit.
- Production fyso.biz, Google sign-in, a desktop's default browser, macOS and Windows.
- A legacy project-bound environment's no-access copy: it now speaks of departments, which is not the cause for an environment bound to a project (none can be brought from a Biz with departments).
- The English copy live (the drivers run `FYSO_LANG=es`); checked by the unit test only.
