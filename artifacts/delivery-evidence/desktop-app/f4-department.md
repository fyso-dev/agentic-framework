# Bringing a Fyso Business environment by organization and department: live checks (2026-11-30, Ubuntu 24.04, Linux 7.0)

Driver: `installer/desktop/driver/biz.ts` (`mise -C installer/desktop run live:biz`), confinement on (the driver's default). Labels: measured = read from a run; inferred = reasoned from code. `<run>` is a run folder in the disposable workspace, `<repo>` this checkout, `<ext-checkout>` the fyso-ext-biz checkout. No token, password or Biz secret was printed or written; the driver's scrubber replaces each person's password.

Raw results: [confined/f4-department-live.json](confined/f4-department-live.json) (all scenarios), [confined/f4-department-second-live.json](confined/f4-department-second-live.json) (bring and the second import), [packaged/confined/f4-department-live.json](packaged/confined/f4-department-live.json) (the AppImage).

## Why

Fyso Business grants access by department and no longer creates framework projects. An app that listed projects signed in and then said "No tienes proyectos en <org>". The macOS app already reads departments; this step does the same in the Electron app.

## Setup

| Piece | What ran |
|---|---|
| Fyso Business | a local Fyso Business stack on `localhost:8787`, not modified, with one test organization (`local-org`, "Local Org") and two departments |
| People | an admin of the organization; a department member who is not admin; a person with no department; a person who signs in but whose grant Biz refuses |
| Extension | fyso-ext-biz `main` (`v0.8.5-1`), clean checkout, through `FYSO_EXT_BIZ_SOURCE` |
| Isolation | fresh `FYSO_HOME` and `XDG_STATE_HOME` per run under `<run>/app`; port blocks 10800-10959; Chromium OS sandbox off for the unpackaged runs (`chrome-sandbox` not root-owned), on for the AppImage |

## What the app reads (measured)

After sign-in the app calls `tools/list`, then `departamentos_framework` (the organization slug, the departments and the role in each) and `contexto` without a department (the organization's display name, and words that tell an admin apart). The app reads admin from `contexto`'s `info` prefix. If those words change, the screen still lists the departments with their roles but drops the "Administras" line (unit-tested).

## Results (measured)

| Case | Result |
|---|---|
| Admin | Sign-in to the organization screen in 31.0 s, mostly the scripted password login. The screen showed "Tu entorno de Local Org", "Administras Local Org en Fyso Business: tienes acceso completo a todos sus departamentos.", both departments with "Rol: Líder", the session line "(local-org) … cambia de organización en Fyso Business e inicia sesión de nuevo", and "Traer el entorno de Local Org" ([f4-department-admin.png](confined/f4-department-admin.png)). Form prefilled "Local Org", banner "Organización Local Org". Created in 90.2 s total, install 59.0 s. One `ext:add … -d biz_url=… -d biz_access_organization=local-org` that exited 0. The answers file reads `biz_access_organization: local-org` and `biz_access_project` empty. Registry origin `{organization: "local-org", organizationName: "Local Org", projectId: null, projectName: null}`. Listed as "En marcha · Fyso Business · Local Org" ([f4-department-list.png](confined/f4-department-list.png)). Doctor exit 0 with "Fyso Biz MCP: authenticated and context available" and "✓ OMB and Dagu confined". Stop 0.28 s, start from the app 19.2 s |
| Department member | "Tu acceso viene de tus departamentos y de tu rol en cada uno:", one department with "Rol: Miembro", and the note "Ya tienes «F4 Biz» de esta organización en esta computadora…" ([f4-department-departments.png](confined/f4-department-departments.png)). Created in 88.4 s, organization only, running |
| No department | The person cannot authorize the app in Fyso Business, so the browser never comes back. The app stays on "Continúa en tu navegador", whose text says what that means and to cancel ([app](confined/f4-department-no-departments.png)). Cancelled: nothing registered, nothing pending |
| Refused grant | No-access screen 30.7 s after sign-in: "Todavía no tienes acceso en Fyso Business", whom to ask, and Biz's own words after "Fyso Business dijo:", with "Iniciar sesión de nuevo" and "Cancelar" and no create action ([f4-department-no-access.png](confined/f4-department-no-access.png)). Nothing registered; the grant is revoked (unit-tested) |
| Same organization twice | The screen says it is already here ([f4-department-second-again.png](confined/f4-department-second-again.png)); bringing it anyway creates a second environment bound to the same organization, consent only (live Biz session), with a distinct OAuth client. Afterwards the first environment's extension refreshed twice with rotation, doctor exit 0 each time. The Swift app does not stop this either |
| Cancel at sign-in | Back on the choice, registry empty, nothing pending |
| "Nuevo entorno…" while on the choice | Hidden (all screenshots of the new-environment view) |
| `GET /access` on plain main | The extension's socket answers no 200 for `/access` (`askSocket` → `no-answer`). The app maps that to `unknown`, and the row shows no access line within 3 ms of rendering: no error, no "Comprobando…" left behind |
| Panel "Continuar con Fyso Biz" on plain main | Works in the driver's Chromium window: local panel login, the button, Biz consent, back to the panel, `/api/ext/biz/profile/status` 200 `{"connected":true}`, `/config/project.json` 200 ([f4-department-panel-sign-in-a.png](confined/f4-department-panel-sign-in-a.png)). The `demo` DAG start answered 404 because this framework has no such DAG; not an access answer |
| Teams and people on plain main, organization only | Teams: the departments' published teams arrived and are managed by the extension (`biz-teams.json` with two departments, their bots in OpenMausBot). People: no sync ran (`people-sync.json` absent, people directory empty). `biz_people_project` defaults to the project, which is empty under access by department |
| Packaged AppImage (admin) | Built with `mise -C installer/desktop run package`, driven with `FYSO_LIVE_APP`, Chromium sandbox on: the same admin screen, created in 90.9 s, organization only, listed "Fyso Business · Local Org", doctor exit 0, start 20.3 s, no access line |

Unit: `mise -C installer/desktop run test` passes 119 tests and the type check.

## Registry

Version 2. `projectId` may be null and `organizationName` is new; both are absent or null in older files. Version 1 files still read, and the next write is version 2. An older app that meets a version 2 file refuses it as "newer, update the app", not "corrupt", and leaves it untouched (F1's rule). The new app reads both versions. The reconcile from legacy registries now counts an answers file with an organization but no project as Fyso Business.

## Not proven here

- Production fyso.biz, its published extension catalog, Google sign-in, a desktop's default browser.
- A person in several organizations. The app shows the organization of the Biz web session and says how to switch. Switching was not run.
- `contexto` failing for an admin live, so that "Administras" is missing (unit-tested only).
- The legacy project path against a Biz without `departamentos_framework` (unit-tested with the fake Biz; no such Biz was run).
- The panel sign-in in Google Chrome itself, rather than Electron's Chromium.
- macOS and Windows.
- People in the environment under access by department: plain main syncs none (see above). Whether that is intended is the extension's call.

## Left on the machine

The run folders under the disposable workspace, each with stopped environments. Every environment was brought down. The `/tmp/fyso-ext-biz-<port>.sock` files that `mise run down` leaves (F4's known issue) were removed.
