# F5 switching and persistence across both origins: live checks (2026-11-29, Ubuntu 24.04, Linux 7.0)

Driver: `installer/desktop/driver/switch.ts`, run with `mise -C installer/desktop run live:switch` and `FYSO_LIVE_CONFINE` at its default `on`. Raw results: [f5-live.json](f5-live.json), from the fourth run (all eleven checks passed). Labels: measured = read from the run; inferred = reasoned from code or logs. `<run>` is the run folder in the disposable workspace, `<repo>` this checkout, `<ext-checkout>` the fyso-ext-biz checkout. No token, password or Biz secret was printed or written.

At the time of this run the app still had a "current" environment and a switch action; both were removed on 2026-11-30 ([no-current.md](no-current.md)). The environment was still bound to a project (legacy path); access by department replaced that on 2026-11-30 ([f4-department.md](f4-department.md), [integration-ported.md](integration-ported.md)).

## Setup

| Piece | What ran |
|---|---|
| Fyso Business | a local Fyso Business stack on `localhost:8787`, not modified |
| Biz data | one project with a level that has `app:panel`, `workflow:hello:run` and `action:wiki:read`, assigned to the person who brings the environment, and one team |
| Extension | a local fyso-ext-biz checkout (clean, checked by the driver) with the `GET /access` route this step needs |
| App and template | this checkout, unpackaged. The generated projects' answers files carried the app's commit and the extension's; Chromium OS sandbox off (`chrome-sandbox` not root-owned) |
| Isolation | fresh `FYSO_HOME`, `XDG_STATE_HOME` and projects under `<run>`; port blocks 10440 (local) and 10460 (Biz). The person's browser is a separate Chrome with a fresh profile in `<run>`, so it keeps running with its cookies while the app quits, as a system browser does. The app's `shell.openExternal` is recorded and the driver opens each URL in that Chrome |
| Biz changes during the run | `FYSO_LIVE_BIZ_CONTROL`, a throwaway script outside the repo: remove and restore the person's access, stop and start Biz |

Earlier runs: the first had driver bugs (a disabled button clicked, a row text slice); the third could not create on block 10400 because install.py refused it while the previous run's connections were in `TIME_WAIT` (F4's known case), so the fourth moved to 10440.

## Results (measured, fourth run)

| Box | Result |
|---|---|
| Create one of each | local through the first-run choice in 18.6 s; Fyso Business (sign-in with password in the person's Chrome, consent, project, create) in 80.6 s; the Biz one current, origins `local` and `biz`, both running, Biz access `checking` then `connected` in 257 ms ([f5-list.png](f5-list.png)) |
| First use of each panel | local: panel login. Biz: panel login, then "Continuar con Fyso Biz" and Biz consent (no password: the Biz web session from the import was live) |
| Quit keeps environments | after quitting the app, 7 listeners in the local block and 8 in the Biz block |
| Relaunch | list rendered 542 ms after launch; same order, F5 Biz still current, both `running`, origins shown (`Local`, `Fyso Business`), access `connected` ([f5-relaunch.png](f5-relaunch.png)) |
| Switch, window | ten switches, click to the row marked current and `current` in the registry: median **50 ms**, max 60 ms. Both stayed `running` |
| Switch baseline | the app before this step (no access check), same environments, same ten switches: median 49 ms, max 57 ms |
| Switch, tray | D-Bus `com.canonical.dbusmenu` `GetLayout` and `Event` (the GNOME extension's calls, as in F2): clicking F5 Local made it current in the registry and the window, and the menu's radio moved |
| Open each panel after the relaunch | the app handed `http://panel.f5-local-10440.localhost:10440` and `http://panel.f5-biz-10460.localhost:10460` to the opener. In the person's Chrome both landed on the panel's own page (title "Puesta a punto · …", the panel origin, no "Continuar con Fyso Biz" button): no sign-in prompt |
| Start and stop independent | stopping F5 Local from the window took 0.27 s and freed its block; F5 Biz stayed `running` with 8 listeners |
| Access removed in Biz | switching to F5 Biz showed `no-access` 256 ms later: "Sin acceso: Fyso Business ya no te da acceso a este proyecto (…). Pide a un admin de tu organización que te lo devuelva." The tray entry read "F5 Biz · En marcha · Sin acceso". The extension answered `{"access":"no_access"}` ([f5-no-access.png](f5-no-access.png)). Access restored: `connected` again 257 ms after the next switch |
| Biz unreachable | with Biz stopped: `unreachable`, "No se pudo comprobar el acceso: Fyso Business no responde. No quiere decir que lo hayas perdido; …", the tray entry without "Sin acceso", the environment still `running`. The extension answered `unreachable` with `connection_failed` ([f5-unreachable.png](f5-unreachable.png)). Biz back: `connected` |
| Connection revoked | the environment's refresh token revoked at Biz's revocation endpoint (RFC 7009, 200), its access token made due: `revoked`, "Sin acceso: Fyso Business ya no acepta la conexión de este entorno, …" ([f5-revoked.png](f5-revoked.png)). The remedy the copy names was tried later, in [integration-ported.md](integration-ported.md) |
| Remove from list | refused while running (button disabled on F5 Biz). On the stopped F5 Local the confirmation read "¿Quitar «F5 Local» de la lista? \| Fyso deja de mostrarlo aquí. La carpeta <run>/app/projects/f5-local y todo su contenido quedan intactos."; the row went away, the folder stayed, `dismissed` held it, and after another relaunch the list was still only F5 Biz |
| Leftovers | after the driver's `mise run down` of both: no listener in either block, no `/tmp/fyso-*-10440.sock` or `-10460.sock` |

## What the environment's connection sees (measured, before building the access line)

The same grant type the environment holds (`mcp`) was asked for the person's access after each change:

| Change in Biz | What the environment's grant sees |
|---|---|
| none | access listed |
| access removed | nothing listed, refresh still works. Restored: listed again |
| grant revoked (RFC 7009) | refresh `400 invalid_grant` |
| Biz stopped | connection refused (`connection_failed`) |

So the extension can tell lost access, a revoked connection and an outage apart, and the app shows them differently.

## Not proven here

- The panel after the server's 8-hour panel session ends: the panel is expected to ask "Continuar con Fyso Biz" once more, then work (inferred, not run). The local panel login (Tinyauth) has its own session lifetime, not looked up here: if it ended too, the panel login page comes first.
- Account deactivation in Fyso Business, live.
- A missing project folder, live (unit-tested).
- The packaged app, a real desktop's default browser, English copy live, production fyso.biz.
