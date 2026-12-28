# Desktop app plan: one Electron app, local or Fyso Business environments

Status: F1 (registry), F2 (app shell), F3 (create a local environment), F4 (first run: local or Fyso Business), F5 (switching and persistence) are built and verified on Linux. F6: packages for Linux, macOS (arm64 and Intel) and Windows are built, installed and opened in CI on each system, and a local environment is created from the installed app on macOS and, inside WSL2, on Windows in CI; no person has run them on a Mac or PC. Updates (F6c) and retiring the older installers (F7) have not started. The decision is [ADR 0005](adr/0005-desktop-app-electron.md) (D98, proposed).

## Goal

One downloadable desktop app for Linux, macOS and Windows. On first run the person chooses between **creating a local environment** and **bringing an environment from Fyso Business**. The second path signs in to Fyso Business and brings the organization's teams, people and permissions through `fyso-ext-biz`. Every environment stays available on later launches, and the person can move between them.

Delivery level: testable beta on Linux; a preview on macOS and Windows, proven on CI runners only (F6a).

## Constraints

- Nothing in this plan changes the framework's released versions until the work is reviewed and merged. No tag, release or catalog change comes with it.
- Live checks run the code under test and never touch the person's real state. `install.py` reads `source` and `ref` from its JSON request (default `gh:fyso-dev/agentic-framework` at `main`) and its registry from `XDG_STATE_HOME`. Every check passes the local checkout and revision in the request, sets an isolated `XDG_STATE_HOME`, and reads back in the generated project the framework and extension commits it really got.
- The existing Swift app, Qt wizard and their registries keep working untouched until F7.
- Framework rules apply: pinned versions, no machine-specific paths, i18n for UI copy (`es` default, `en`), isolation (own ports and data dirs, never the user's own Dagu or OpenMausBot).

## What exists and is reused

| Need | Existing piece | Reuse |
|---|---|---|
| Create a local environment | Shared Dagu install workflow (`installer/make-dag.py`) driven by `installer/qt/runtime/install.py`, which takes a JSON request on stdin | Spawn it from Electron as is |
| Sign in to Fyso Business from a native app | `installer/macos/app/Fyso.swift`: dynamic client registration, PKCE S256, loopback callback | Port the flow, same endpoints |
| Read the person's Biz access | Biz MCP tool `departamentos_framework` (organization, departments, role in each); `proyectos_framework` only on a Biz without it (legacy) | Same calls as the macOS app |
| Materialise a Biz environment locally | `fyso-ext-biz` installed with `biz_access_organization` (plus `biz_access_project` only on the legacy path); it pulls the departments' teams and checks capabilities live | Same install step |
| Start, stop, open an environment | `mise run up` / `down`, panel URL | Same commands |

New code: the Electron shell, the first-run choice, one environment registry, and moving between environments of both origins.

## Data shape

One registry file for every OS, replacing `projects.tsv` (macOS) and `projects.txt` (Linux):

```ts
type Environment = {
  id: string;            // stable, generated once
  name: string;
  folder: string;        // canonical project folder
  distribution?: string; // Windows only: the WSL2 distribution that holds the folder
  port: number;          // base of the 20-port block
  origin:
    | { kind: "local" }
    | { kind: "biz"; bizUrl: string; organization: string; organizationName: string | null; account: string | null; projectId: string | null; projectName: string | null };
};
type Registry = { version: 2; current: string | null; environments: Environment[]; dismissed: string[] };
```

Run state (running, stopped) is read from the environment, never stored. A Biz environment is bound to its organization; `projectId` is set only on the legacy project path and is `null` otherwise. `organizationName` is Biz's display name when it gave one. Version 1 files, whose project is always set, still read; an app that knows only version 1 refuses a version 2 file as newer instead of calling it corrupt. `account` is `null`: the app's grant does not tell it the signed-in account. `projectName` is `null` for a project bound before F4. `dismissed` lists the folders the person removed, so the reconcile from the legacy registries, which are never edited, does not bring them back. `current` stays in the file so it reads both ways with the macOS app and the framework's tools, but the desktop app neither shows nor sets it: it keeps the value it finds, clears it only when that environment is removed, and the reconcile still imports the macOS selection. Implemented in F1: `installer/desktop/src/registry/`.

Two credentials of a Biz environment must not be confused:

| Credential | Holder | Scope | Today |
|---|---|---|---|
| Environment connection | `.data/ext/biz/oauth.json` in the project, written by the app once, then owned by the extension | `mcp` | refreshes itself |
| Person's panel session | `fyso-ext-biz` | per person, through "Continuar con Fyso Biz" | ends with the server's panel session, 8 hours today |

The app keeps no Biz credential of its own between launches. A Biz environment's panel asks for two things: the local panel user and password, then "Continuar con Fyso Biz".

## Steps

```
F0 ─ F1 ─ F2 ─ F3 ─ F4 ─ F5 ─ F6 ─ F7
                     │
                     └─ needs from fyso-ext-biz: the access answer (F5) and the sign-in route (below)
```

`F*` are steps in this repository. Server-side work on Fyso Business is tracked in that product's own repository. Changes to `fyso-ext-biz` appear here only as what the app needs from the extension.

### F0. Prototype and decision record

A throwaway Electron shell ran one whole path end to end, and the decision was recorded in [ADR 0005](adr/0005-desktop-app-electron.md) (D98). The spike is not kept.

- **Local create works through the unchanged `install.py`.** Electron created a working environment over stdin (`--watch-stdin`) from the local commit, isolated, in 28.5 s with tools cached; doctor green. On stock Ubuntu 24.04 it passed only with confinement off: `socat` is missing and AppArmor blocks unprivileged user namespaces, both of which need root. Evidence: [f0-live1.md](../artifacts/delivery-evidence/desktop-app/f0-live1.md).
- **Cancel left services running** on their ports and an unregistered project folder.
- **Bringing an environment from Fyso Business works end to end** against a local Fyso Business: sign-in, listing, create, `fyso-ext-biz` installed from a local checkout, the team applied to OpenMausBot, people synced, doctor green, the policy allowing and denying as configured.
- **One registered OAuth client per environment** keeps each environment's connection independent: each renews and is revoked on its own. A second authorization with a live Biz web session costs one consent click and no password.
- Changes that followed for the later steps: a preflight for `socat`, `bwrap` and user namespaces; a machine-readable result and per-step progress from `install.py`; cleanup on cancel or failure (F3). Revoking the freshly registered client when the person cancels; telling a listing error, an empty listing and a cancel apart (F4). Fixes in `fyso-ext-biz` and in Bot Architect so the first setup completes in one run (F4, and the [Layer 5](README.md#layer-5--findings-and-log) entry of 2026-11-27).

### F1. Registry

Status: built and verified on Linux. `mise -C installer/desktop run test` (the unit tests and the type check; a fresh checkout needs `mise trust installer/desktop` first). Live: against a Qt-style state, the reconcile listed a local project and a Biz-bound one (organization and project id from its `.copier-answers.ext-biz.yml`); a second run added nothing and left the registry byte-identical; the legacy files kept their checksums. The macOS formats (`projects.tsv`, `current`) are tested on Linux with fixtures and never ran on a Mac. On Windows only the data folder (`%APPDATA%\Fyso`) is unit-tested; `distribution` is parsed but nothing produces it yet.

- [x] Files: `installer/desktop/src/registry/**`, tests.
- [x] Change: the `Registry` type above, atomic read and write, and a reconcile on every launch that adds entries found in `projects.tsv` / `projects.txt` (read only; the old files are not modified). It runs every launch because `install.py` and the Swift app keep writing those files until F7.
- [x] Also migrated: the macOS current selection and each environment's Biz link. Paths are canonicalised so one project never appears twice. The port blocks of stopped environments stay reserved.
- [x] Verify (unit): round trip, import of both legacy formats, a corrupt file is refused without data loss, the same folder reached by two paths is one entry.
- [x] Perf: n/a: one small file read per launch.

### F2. App shell: list, start, stop, open

Status: built and verified live on Linux (Ubuntu 24.04 GNOME, X11, `ubuntu-appindicators`). Evidence: [f2-live.md](../artifacts/delivery-evidence/desktop-app/f2-live.md). Open it from the checkout with `mise -C installer/desktop run app`. Set `FYSO_HOME` and `XDG_STATE_HOME` to keep it away from the real registry and the legacy ones that it reconciles.

- The state comes from each stack's process-compose socket (`/tmp/fyso-<slug>-<port>.sock`, `GET /processes`), the same signal as the Swift app. Only the app's own `mise run up|down` in flight, and its failure, live in memory.
- TypeScript: Electron 45's Node strips types for the main process. A sandboxed preload is not loaded by Node's loader: a `.ts` preload exposed nothing. So the preload (`.cjs`) and the page are plain JS checked by `tsc` (`checkJs`), and there is no build step.

- [x] Change: a window and a tray icon that list environments with their state and offer start, stop, open panel, open folder. A "make current" action and its mark were removed on 2026-11-30: no action depended on them ([evidence](../artifacts/delivery-evidence/desktop-app/no-current.md)).
- [x] The tray icon is a first-class surface. Its menu lists every environment with its state, in registry order, each with its own submenu: open panel, start or stop, open folder, with the window's rules ([evidence](../artifacts/delivery-evidence/desktop-app/tray-submenus.md)). The menu also has "New environment". Closing the window keeps the app in the tray. Without a StatusNotifierItem host on the session bus, the app stays window-only, says so, and quits when the window closes. Verified on a simulated desktop without a tray (private session bus); a real stock GNOME without the extension is unverified.
- [x] Verify (live, tray): the icon showed in the top bar; the menu was read and clicked over D-Bus (`com.canonical.dbusmenu` `GetLayout`/`Event`), the calls the GNOME extension makes. That proves the native menu path, not the Shell's drawing or pointer handling.
- [x] Verify (live): a stopped environment started (`starting` then `running`, 8.6 s); its panel answered `302` without a login and `200` with `<title>Fyso</title>` after signing in; it stopped in 0.27 s with its port block free and its socket gone.
- [x] Perf: from launch to a rendered list, 479, 480 and 492 ms with every environment stopped (budget 3 s).

### F3. Create a local environment

Status: built and verified live on Linux, unpackaged, first with a development-only confinement bypass, then with confinement on and nothing skipped once the host had the prerequisites. Evidence: [f3-live.md](../artifacts/delivery-evidence/desktop-app/f3-live.md), [f3-confined.md](../artifacts/delivery-evidence/desktop-app/f3-confined.md). Stage the installer files with `mise -C installer/desktop run stage-installer` (the `app` and `live` tasks do it).

- **Contract with install.py.** The app sends the Qt wizard's request on stdin (`name`, `folder`, `engine`, `admin`, `password`, optional `port`, `lang`, `source`, `ref`, `excluded_ports`) plus `"events": true`, and keeps stdin open (`--watch-stdin`). With `events`, install.py prints `{"fyso": "target" | "phase" | "result"}` lines (folder, slug, port and panel URL before anything is created; phases `prepare`, `workflow`, `registered`, `doctor`; outcome `done`, `failed` or `cancelled` with the phase and install.py's localized message) and runs Dagu without `-q` and with `DAGU_LOG_FORMAT=json`, so its own `Step started` lines are the progress. Without `events` its output is unchanged.
- **Source.** The published repo at `main` by default. `FYSO_SOURCE` and `FYSO_REF`, the Qt wizard's own overrides, point it elsewhere for checks; the form then shows "Fuente de desarrollo".
- **Partial installs.** Only a finished install is registered. A cancelled or failed one whose folder exists is stopped (`mise run down`, checked twice because process-compose starts detached) and kept as `pending-create.json` in the app's data folder, never with the password. The window offers to resume (`up` then `doctor`, only once the workflow finished) or to move the folder to the trash. One install at a time.
- **Preflight.** On Linux the app refuses to start a create without `python3`, `git`, `bwrap`, `socat` or user namespaces (probed with `bwrap --unshare-user`), and says what to install. `FYSO_DESKTOP_SKIP_PREFLIGHT=1` skips it for development (unpackaged runs only); nothing in the app turns confinement off.

- [x] Change: the create form (name, folder, engine, panel user and password, optional port) drives `install.py` over stdin, shows its progress and errors, and registers the result.
- [x] Verify (unit): request building; the password never appears in argv or logs (asserted on what a stand-in install.py actually received and on the create log); event parsing; the partial-install decision; reconcile skipping an unfinished folder. install.py's opt-in: `tests/test_qt_installer.py`.
- [x] Verify (live): created from the form in 21.4 s, listed, doctor green, stopped and started from the app, panel 302 then 200, stopped. The password was in no process's argv and in no file of the run. Cancel during `up` left nothing registered and nothing running; the generated folder was offered for removal on the next launch and went to the trash.
- [x] Perf: the app against `install.py` run directly with the same request: medians 21.23 s and 20.82 s over three interleaved runs each, 2.0% slower (budget 10%). Warm tool cache only.
- [x] Verify (live, confinement on): two framework defects surfaced and were fixed in `confine.cjs`, both with regression tests in `tests/confine.test.cjs`: the selftest probed the project's parent, which bubblewrap shows as an empty folder; every confined stop SIGKILLed OpenMausBot inside the sandbox, leaving a lease that made restarts fail. Then: created in 18.6 s, doctor green with `✓ OMB and Dagu confined`, start from the app 8.9 s, stopped with the block free and no lease left.
- Not verified: resume, a doctor failure and quitting mid-install with services up, live (unit-tested); English copy live; the Qt wizard and Windows adapter beyond their unit tests.
- Not done, on purpose: a confinement switch in the request. Turning confinement off needs a template change; the preflight message names the system fix instead.

### F4. First run: choose local or Fyso Business

Status: built and verified live on Linux against a local Fyso Business, unpackaged and from the AppImage, with confinement on. Evidence: [f4-live.md](../artifacts/delivery-evidence/desktop-app/f4-live.md) (first build, legacy project path), [f4-confined.md](../artifacts/delivery-evidence/desktop-app/f4-confined.md), [f4-department.md](../artifacts/delivery-evidence/desktop-app/f4-department.md) (by organization and department), [integration-ported.md](../artifacts/delivery-evidence/desktop-app/integration-ported.md).

- **Sign-in and clients.** Each environment brought registers a new public client (dynamic registration, PKCE S256, `http://127.0.0.1/callback` registered without a port, a one-shot listener on 127.0.0.1 at an ephemeral port that checks `state` and closes). The grant it gets, scope `mcp`, reads the person's access once, then is written to the new project as `.data/ext/biz/oauth.json` (the extension's own format, 600 in a 700 folder) before the extension installs. The app keeps nothing between launches. Any way out that never hands the grant to a project revokes it with RFC 7009: cancel, no access, leaving after a listing error (a retry keeps it), a failed or cancelled install, removing a partial one, and quitting (bounded to 3 s).
- **Biz origin.** `https://fyso.biz`, or `FYSO_BIZ_URL` for development (the Swift app's and the extension's variable). It is refused unless it is HTTPS, or HTTP on `localhost`/`127.0.0.1`: fyso-ext-biz's own `biz_url` rule.
- **Extension source.** Production: the catalog id through the panel's install path, `framework/scripts/ext.sh apply add biz -- -d biz_access_organization=…` (plus `biz_url` off production), one commit. Development: `FYSO_EXT_BIZ_SOURCE=<checkout>` is linked to `<project>/.data/src/fyso-ext-biz` (a relative `_src_path` keeps check-paths green) and installed with `mise run ext:add .data/src/fyso-ext-biz -- --defaults --vcs-ref HEAD -d …`. That path does not commit.
- **Install path.** The same `install.py` run and progress view as F3, plus one stage, "connecting", that hands over the grant and runs the extension install. Its connection hook pulls the teams and people. Cancel stops that step's process group. A Biz partial install keeps its origin (no token). It resumes only when the extension step failed on its own, in the same base environment. If the extension is installed (its `ext: add` commit is in the project, the same check `ext.cjs` uses), resume runs `up`, the connection hooks and `doctor`. If the install is incomplete (an answers file alone does not count, for example after a locked Git index), the window says the base environment exists but its Fyso Business setup did not finish, and resume first runs `apply add` again there. No second environment is registered. A cancelled or interrupted step is remove-only, because Copier writes the answers before `ext.sh` activates the extension.
- **By organization and department.** Access in Fyso Business is by department ([biz-access-delivery.md](biz-access-delivery.md)). After sign-in the app calls `tools/list`, then `departamentos_framework` and `contexto`. It shows the organization (Biz's display name, or its slug), the departments with the role in each, or that the person administers it (read from `contexto`'s answer; if that text changes, the screen still lists the departments and drops the admin line), plus how to bring another organization. One action brings it, and the extension is installed with `biz_access_organization` only. The project list remains only for a Biz that does not offer the departments tool.
- **Outcomes**, each with its own message: Biz unreachable, a refusal (Biz's own words are shown, and a refusal for lack of departments gets a no-access screen with no create action), a tool error, no access, and a sign-in that never returns to the app (timeout, reopen the browser, retry; the copy covers a closed tab or a declined authorization). A person with no department cannot authorize the app in Fyso Business; the signing-in screen says what that means. The same organization can be brought twice: the screen says it is already here, and each environment has its own client.

- [x] Files: `installer/desktop/src/biz/**`, the creator, window, preload and locales, `installer/desktop/driver/biz.ts`.
- [x] Change: with an empty registry the app opens on the choice. The Biz path signs in (PKCE, loopback), reads the person's organization and departments, and creates the environment with `fyso-ext-biz` bound to the organization. "Nuevo entorno…" (window and tray) opens the same choice.
- [x] Verify (unit): PKCE; the callback (state mismatch, error callback, a second callback finds no listener, other paths ignored, timeout); department and project parsing, including empty answers and errors never read as empty; refusal of a non-HTTPS origin except localhost; the install request for a Biz environment (catalog and checkout); the grant file's mode and format; the flow revoking every unused grant; the creator registering the Biz origin, releasing the grant before hand-off, cancel during the extension step, and resume only with the extension installed.
- [x] Verify (live): an admin and a department member each brought the organization: created in about 90 s, one `ext:add` that exited 0, the answers file bound to the organization only, listed as "Fyso Business · <organization>", doctor green and confined, the departments' teams managed by the extension. A refused grant showed Biz's words and created nothing. Cancel at sign-in and cancel mid-install left nothing registered and nothing running.
- [x] Verify (live): a second environment from the same browser session (consent only, no password) uses a distinct client; afterwards the first environment's extension refreshed twice, with rotation, and stayed connected.
- [x] Verify (live, first build, legacy project path): the team managed, the people directory filled, and the policy enforced per person: a person whose level has `workflow:hello:run` started `hello` (200), a person without it got 403.
- [x] Perf: n/a: dominated by the install measured in F3. Create with confinement on: 48.9 s on the legacy path, about 90 s by organization; start from the app 18.8 to 25.9 s.
- Not verified: production fyso.biz and the published catalog install; a desktop's default browser; Google sign-in; a person in several organizations switching; resuming a Biz partial, a listing error and the timeout live (unit-tested); macOS and Windows.
- Known: a create that install.py refuses before creating anything (for example a port block still in `TIME_WAIT`) has already revoked the grant; the window goes back to the Fyso Business sign-in step with install.py's message.
- Fixed in the framework (2026-11-29): a failed extension connection hook (Biz refusing the environment's grant, or unreachable) made `mise run up` exit 1 with the services up, so the app showed a failed start. `up.sh` now warns and exits 0; creation still checks the hook. Evidence: [biz-start.md](../artifacts/delivery-evidence/desktop-app/biz-start.md).
- Needs from fyso-ext-biz: that `mise run down` removes the extension's panel socket. A leftover `/tmp/fyso-ext-biz-<port>.sock` made install.py refuse that port block as "in use". Measured gone with the extension build used in the integration runs; not yet in a published extension.

### F5. Switching and persistence across both origins

Status: built and verified live on Linux against a local Fyso Business, unpackaged and from the AppImage, confinement on. Evidence: [f5-live.md](../artifacts/delivery-evidence/desktop-app/f5-live.md), [integration-ported.md](../artifacts/delivery-evidence/desktop-app/integration-ported.md). Run with `mise -C installer/desktop run live:switch`.

- **No current environment.** Environments have their own port blocks and run side by side, and each has its own actions in its row and its tray submenu, so moving between them is opening another one's panel. The list keeps registry order; a new or brought environment is added last. Quitting the app stops only its polling: environments keep running and the next launch reads their real state.
- **Persistence.** A folder that was deleted or moved shows as "Carpeta no encontrada" and stays until the person removes it. An environment removed outside the app comes back from the legacy registries only if the person never removed it in the app (`dismissed`). A registry from a newer app is refused without being overwritten; the single-instance lock serialises launches. Launch reads no Biz state: access is asked after the list renders.
- **Remove from the list.** One action, refused while anything of the environment runs, behind a native confirmation that says the folder stays. It writes `dismissed`; nothing in the app deletes the folder or re-adds a dismissed one.
- **Access of a Biz environment.** The only credential that can be checked without the person's browser is the environment's own connection: a panel session is sealed under the person's cookie. The app asks the extension, `GET /access` on its panel socket (D79), which answers by asking Biz with that connection. The app asks for running Biz environments only, in the background, at most once a minute; it holds no Biz token and never calls Biz. Mapping: `connected`; `no-access` (no departments left; an admin must assign one); `revoked` (the connection was refused: revoked, or the account deactivated); `unreachable` (anything else, said not to be a loss); `not-connected`; a stopped environment shows nothing. Against an extension without that route the app shows no access line and no error.
- **Panel sign-in.** The app opens the panel in the system browser, so the session is the browser's. The app promises nothing about its length in its copy. The Biz panel session lasts as long as the server's panel session, 8 hours today; then the panel asks "Continuar con Fyso Biz" once more (inferred, not run).

- [x] Files: `installer/desktop/src/**`, `installer/desktop/driver/switch.ts`.
- [x] Change: local and Biz environments in one list with their origin, the browser's own panel session reused, and a clear state when Biz access was lost.
- [x] Verify (live): one local and one Biz environment created; the app quit (both kept running) and relaunched: both listed with origin, both running. Each panel opened after the relaunch with no sign-in prompt, the browser having signed in once before. The Biz panel session survived a stop and start from the app. Stopping one left the other running. A member losing their departments showed "Sin acceso" with what to do, in the window and the tray; with Biz stopped it showed "no responde", not "Sin acceso"; restored, both cleared. A revoked connection showed its own copy, and its remedy (Fyso Biz → Desconectar, then Conectar con Fyso Business) brought `connected` back.
- [x] Unit: list merge (both origins, order), the access mapping (outage versus loss, the extension's closed answers over a real socket, background asking and its cache), the missing folder, removal with `dismissed` and the reconcile, removal refused while running.
- [x] Perf: launch to the rendered list with two running environments: 492 to 542 ms. A switch from the window, measured while switching existed: median 50 ms, max 60 ms over ten (budget 1 s).
- Not run: the panel after the server's 8-hour panel session ends.

### F5a. Notifications (D126)

Status: built and verified live on Linux against a stand-in environment and a stand-in desktop (`mise -C installer/desktop run live:notifications`); not run on macOS, Windows or WSL, nor against a real Fyso Business. [How it works](../installer/desktop/README.md#notifications).

- [x] Files: `installer/desktop/src/notices/**`, `src/main/notifications.ts`, `driver/notifications.ts`.
- [x] Unit: every rule on the reducer without Electron, the extension's answer read as untrusted input, the texts in both languages, the poller.
- [x] Verify (live): a notification reached the desktop over D-Bus; its click brought the hidden window forward and opened the signed-in panel on its thread, with a second one moving the open page without loading it; a quiet replacement, closing on read, the icon's number, the tray checkbox, and a click after the environment stopped.
- Not covered: a desktop without a tray has no checkbox (the system's own notification settings remain); Windows has no number on the icon.

### F6. Packaging and updates

Status: the Linux packages are built and proven against the packaged AppImage on Ubuntu 24.04, and the .deb is installed and opened in CI. macOS and Windows (F6a) are built, installed and opened in CI; see the design below. Updates (F6c) have not started. Evidence: [f6-linux.md](../artifacts/delivery-evidence/desktop-app/f6-linux.md). Build with `mise -C installer/desktop run package`; the output goes to `installer/desktop/.data/dist/`.

- **Packager.** electron-builder 26.18.1 (pinned): one tool builds the AppImage and the .deb, and the .deb gets its chrome-sandbox handling and Ubuntu 24.04 AppArmor profile from electron-builder's own template. Electron Forge has no AppImage maker. Electron is reused from `node_modules`.
- **No compile step.** The package ships the same TypeScript sources inside `app.asar`, and Electron's Node strips the types there as in dev.
- **Installer payload.** install.py, its locales, `fyso-install.yaml` and `mise-bootstrap.sh` ship as plain files in `resources/installer`, found through `process.resourcesPath`; python3 cannot read inside an asar. The framework template is fetched from `FYSO_SOURCE`/`FYSO_REF`, by default `gh:fyso-dev/agentic-framework` at `main`. Published `main` does not have this work's confinement fixes yet, so a person creating a confined environment from the package today would hit the doctor selftest failure and the restart lease failure that F3 fixed (inferred).
- **Chromium sandbox.** It is on in the package. The AppImage launcher adds `--no-sandbox` by itself where `unshare -Ur` fails (stock Ubuntu 24.04), so a packaged app refuses `--no-sandbox` and shows a message that names the .deb or the sysctl. Everything the app starts drops the AppImage mount from its environment.
- **Clean account.** The preflight asks for git, which the Ubuntu 24.04 desktop manifest lacks. A start without mise says so. On an account with no coding engine installed and signed in, every local create ends as a partial install at doctor; the window lists doctor's failed checks.

- [x] Files: `installer/desktop/electron-builder.yml`, `build/icon.png`, the `package` task, `.github/workflows/desktop.yml` (manual runs and the release workflow for all supported systems) and `desktop-release.yml` (on `main`: the rolling `desktop-latest` release).
- [x] Change: Linux AppImage and .deb, macOS `.dmg` and `.zip` per architecture (ad hoc signed), Windows per-user NSIS installer (the environment runs inside WSL2; `windows.ps1 -Mode Check` checks it).
- [x] Verify (live, packaged AppImage): a confined create with doctor green, start, panel, stop; the tray over D-Bus; a second launch focusing the first; sandboxed renderers. On a fresh account: the first-run choice, the mise-missing message, and a cold create that bootstrapped mise and every tool, then stopped at doctor because no engine was signed in. The Biz flows (F4, F5) also ran from the AppImage.
- [ ] Not done: a person's Mac or PC opening a downloaded copy (Gatekeeper, SmartScreen), the panel in a Windows browser, the release publication itself (runs first on merge).
- [x] Perf baseline, AppImage: 113 MiB download, 1.19 s median from launch to the rendered list (warm cache); the unpacked tree takes 0.58 s, the difference is the squashfs mount. .deb: 97 MiB download, 274 MiB installed.

#### F6a design: macOS and Windows

Each system-dependent concern has one module with a per-system branch and unit tests that run on every system. GitHub Actions is the bench (`.github/workflows/desktop.yml`): no Mac or Windows machine was used.

- **Shell** (`src/main/platform.ts`, one table). macOS: a menu bar item with a template image and no title, the standard application menu (copy, paste, Hide, Quit), the Dock icon brings the window back, closing the window keeps the app. Windows: the coloured mark in the notification area. Linux only: the AppImage launcher entry and the refusal to run without Chromium's sandbox.
- **macOS create.** The Swift app runs `fyso-installer.sh`, a swiftDialog front end over the same Dagu workflow (`fyso-install.yaml`) and the same parameters as `install.py`. The app runs `install.py` on macOS too: it uses only POSIX calls and the tools a Mac has (git, curl, bash, lsof, rsync). Differences from the Swift app: the registry `install.py` keeps is `~/.local/state/fyso/projects.txt` (the reconcile already reads it on every system), and no prebuilt Tinyauth is passed, so the first create builds it from its pinned source (`install-web-auth.sh`), once per Mac.
- **Preflight** (`src/create/preflight.ts`). Linux: bubblewrap, socat, user namespaces. macOS: Apple's Command Line Tools (`xcode-select -p`, as the macOS installer checks), since without them `/usr/bin/git` and `/usr/bin/python3` are stubs; Seatbelt needs nothing (sandbox-runtime checks no macOS dependency). Windows: `windows.ps1 -Mode Check`, the Qt wizard's check, then the Linux checks inside the distribution, where the environment is confined.
- **Windows: the environment lives in WSL2** (`src/environments/wsl.ts`, the one module that crosses the boundary). The registry keeps the Linux folder and `distribution` (`Ubuntu`, the wizard's default). Files are read through `\\wsl.localhost\Ubuntu\…`; "open folder" opens that path. `install.py`, `mise run up|down|doctor` and the Biz connection run as `wsl.exe --distribution Ubuntu [--cd <folder>] --exec …` with no shell in between; the install request, password included, goes on stdin only, as `windows.ps1` sends it, with `wsl: true` and the Windows listening ports. `windows.ps1 -Mode Install` is not used because it takes the request from a file on disk.
- **Windows state.** The process-compose socket is inside the Linux VM, which Windows cannot connect to. Each poll first asks `wsl.exe --list --running`, which starts nothing: a stopped WSL means every environment in it is stopped, without booting it. For a running distribution, one `wsl.exe` call asks all its sockets with curl. A WSL restart clears `/tmp`, so the stacks read as stopped and start again from the app.
- **Panel URL.** Unchanged: `http://panel.<slug>-<port>.localhost:<port>`, reached on Windows through WSL's localhost forwarding.
- **Packages.** macOS: `.dmg` and `.zip` per architecture, each built on its own runner (arm64 on `macos-15`, Intel on `macos-15-intel`) with that runner's Electron. Signed ad hoc without a certificate. Windows: a per-user NSIS installer. No updates.
- **What CI proves, and what it cannot.** Every system runs the unit tests, builds, installs its own package (Linux: the `.deb` with `apt`; Windows: the NSIS installer with `/S`) and opens it with fresh data folders: first-run choice shown, fonts and images loaded, no console errors, tray on (macOS, Windows) or the window-only path (Linux under xvfb), clean quit. The Windows runner (`windows-2025`) runs WSL2: the job installs Ubuntu, sets it up as a person would (a non-root user, the tools) and checks the app's WSL layer and preflight against it; the unit tests also run the layer against a stand-in `wsl.exe` that records the arguments and stdin it got through Windows' command line. CI cannot prove Gatekeeper or SmartScreen on a downloaded copy (runner builds are not quarantined), the panel from a Windows browser, or the release publication before merge.

- [x] F6a, platform operations: start, stop, state, open folder and recovery after a WSL restart, per platform (design above). Proven in CI ([run](https://github.com/fyso-dev/agentic-framework/actions/runs/46469812479)): the WSL layer and the Windows preflight against a real WSL2 distribution, and the poll listing a stopped distribution as stopped without starting it (572 ms; 59 ms while it runs, 142 ms to ask a socket inside); a create from the installed app on macOS (126 s, copied out of the `.dmg`) and on Windows inside WSL2 (130 s), each confined (Seatbelt; bubblewrap inside WSL) and checked by doctor, whose only failures were the engine sign-in; then the list's Start (running after 11 s on macOS, 42 s on Windows), the panel's gateway answering 401 from the host (through WSL's localhost forwarding on Windows) and Stop. Open folder ran in unit tests only.
- [x] F6b, packages for Linux, macOS and Windows.
- [ ] F6c, updates: updating the app keeps every environment and credential. On Linux the registry stays in the app's data folder whatever the package file, but no update path exists.

### F7. Retire the Swift app and the Qt wizard

- [ ] Depends on: F6 accepted on every OS it replaces.
- [ ] Files: `installer/macos/**` and the Qt wizard only (`installer/qt/config`, `meta`, `locales`, `build.py`), docs. `installer/qt/runtime/install.py` and `windows.ps1` first move to `installer/runtime/`, since F3 and F6 depend on them.
- [ ] Change: delete what the Electron app replaces, keep the shared install workflow and its runtime adapters.
- [ ] The `fyso` CLI goes away with the Swift app. CLI parity is excluded from this plan.
- [ ] Verify: `mise run doctor` and the installer tests that remain; F5's scenario still passes from the packaged app.

### D1. The window in the Fyso design system

The window follows the "Fyso Panel" design system like the framework panel: the panel's tokens in light and dark (following the system), its fonts and mark served from `template/framework/panel/src/assets` (a package carries them as `extraResources`), and the panel's component shapes. A test keeps the tokens equal to the panel's. Spanish copy is in voseo. No behaviour changed; the remove confirmations stay native.

- [x] Every view drawn in both themes at 560×480 and 1920 wide (`driver/design.ts`), local create and F2 with the tray rerun live, the AppImage loads its fonts and images. [Evidence](../artifacts/delivery-evidence/desktop-app/design.md)

### What the app needs from fyso-ext-biz

- `GET /access` on the extension's panel socket with a closed answer (`connected`, `no_access`, `revoked`, `unreachable`, `not_connected`), for F5's access line.
- The panel socket removed on `mise run down`, so install.py can reuse the port block.
- A redirect for a person without a panel session to `/extensions/biz/sign-in` when the gateway's access API is version 2 ([evidence](../artifacts/delivery-evidence/desktop-app/panel-signin-403.md)).
- The grant file `.data/ext/biz/oauth.json` in its current format, written before the install. A documented hand-off interface would replace the app writing it directly.

## Driver for live checks

The framework repo has no project verification skill. The app has scripted drivers (Playwright's Electron support) under `installer/desktop/driver/` that launch it against an isolated `FYSO_HOME`, a disposable project folder and its own port block, so no check touches the person's real environments. The Fyso Business drivers (`biz.ts`, `switch.ts`) need a local Fyso Business and take its address, test people and control scripts from environment variables. Every live box above ran through them and keeps its output under `artifacts/delivery-evidence/desktop-app/`.

## Unproven

- macOS and Windows on a person's machine: a downloaded copy through Gatekeeper and SmartScreen, the menu bar and notification-area icons as drawn, the panel in a Windows browser through WSL's localhost forwarding. Signing and notarization need certificates that do not exist.
- Notifications on macOS (an unsigned build is refused by the system: one line in the log), on Windows and through WSL.
- Production fyso.biz and the published extension catalog. Beta acceptance used a local Fyso Business.
- A bot turn through a model under confinement: the confined runs started no model session.
- The `fyso-hub` panel switcher is out of scope; it switches between environments on one server, not on a person's machine.

## Assumptions

- "Bring my environment" materialises a local environment from what Biz configures. Attaching to an environment that runs on another machine is excluded.
- Linux first.
- Fyso Business grants access by department: an environment is bound to the organization of the person's Biz web session. The project binding (`biz_access_project`, `proyectos_framework`) is legacy, kept only for a Biz without `departamentos_framework`.
- The app lives in this repository under `installer/desktop/`.
