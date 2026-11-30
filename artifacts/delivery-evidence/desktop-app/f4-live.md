# F4 first run, local or Fyso Business: live checks (2026-11-29, Ubuntu 24.04, Linux 7.0)

Driver: `installer/desktop/driver/biz.ts` (Playwright 1.65.1 Electron support, Electron 45.4.1, unpackaged), run with `mise -C installer/desktop run live:biz` (to reproduce these unconfined runs today, add `FYSO_LIVE_CONFINE=off`; see [f4-confined.md](f4-confined.md)). Raw results: [f4-live.json](f4-live.json), from the final run (run 8) of all five scenarios. Labels: measured = read from the run; inferred = reasoned from code or logs.

Paths: `<repo>` is the framework checkout, `<ext-checkout>` the fyso-ext-biz checkout, `<spike-workspace>` the disposable workspace, `<run>` the run's folder, `<fyso-home>` its `FYSO_HOME`. Passwords and tokens never reached the evidence: the panel password lived only in the driver's memory, Biz passwords came in through environment variables and are scrubbed, and token values were compared only by a 12-character SHA-256 prefix.

## Setup

| Piece | What ran |
|---|---|
| Fyso Business | A local Fyso Business stack, not modified, on `localhost:3000` |
| Seed | One organization (`test-org`), one project (`Spike desktop`) with one team (`Soporte Desktop`). Person A holds a level with `workflow:hello:run` and `action:wiki:read`; person B holds a level with `app:panel` only. |
| fyso-ext-biz | `<ext-checkout>`, a local checkout carrying two fixes for a fresh environment not yet in the published tag, passed to the app as `FYSO_EXT_BIZ_SOURCE` |
| Framework | `FYSO_SOURCE=<repo>`, `FYSO_REF=<the commit under test>` |
| App state | One fresh `FYSO_HOME`, `XDG_STATE_HOME` and project folder per run under `<spike-workspace>/f4/`. Port blocks 9600 (first), 9620 (second), 9640 (cancel) |

**Development only:** `FYSO_DESKTOP_SKIP_PREFLIGHT=1`, and the driver wrote `FYSO_CONFINE = "off"` into each new project's `mise.local.toml` right after generation (F3's mechanism; this host lacks `socat` and restricts user namespaces). `FYSO_BIZ_URL=http://localhost:3000`, `FYSO_BIZ_SIGN_IN_TIMEOUT_MS=120000`. The app never turns confinement off.

**The browser.** In production the app calls `shell.openExternal` with Biz's authorization URL. The driver replaced that function inside the main process with a recorder, then opened the recorded URL in a browser window of its own (a separate persistent partition, kept for the whole run). There it signed in through the Biz login page (the driver posts the password the way the page does, standing in for typing it) and clicked "Autorizar". This proves that the app builds the right URL, hands it over, and receives the callback on its own listener. It does not prove that a desktop's default browser opens.

## Results (measured)

| Box | Result | How |
|---|---|---|
| Empty registry opens on the choice | The window opened on "Nuevo entorno" with "Crear un entorno local" and "Traer mi entorno de Fyso Business". [f4-choice.png](f4-choice.png) | First launch, empty `FYSO_HOME` |
| Cancel at sign-in leaves nothing | Fyso Business chosen, URL handed over, person cancels in the app: back on the choice, registry empty, no pending record, flow `idle` | DOM, registry and pending file read back |
| Sign-in | URL handed to the browser **122 ms** after the click. Request: `scope=mcp`, `code_challenge_method=S256`, `redirect_uri=http://127.0.0.1:<port>/callback`, `state` present. Biz asked for the password (no session yet), then consent. The waiting screen: [f4-signing-in.png](f4-signing-in.png) | Recorded URL |
| Projects listed with the organization | "Proyectos de test-org" with "Spike desktop · Nivel: Operador · Equipos: Soporte Desktop". From the click to the list took **30.9 s**, nearly all of it the driver's scripted Biz login and page-load waits | DOM |
| Pick, form, create | The form showed "Proyecto Spike desktop de test-org" with the name prefilled. Done **52.7 s** after "Crear entorno": install.py stages to 20.2 s, then **"Conectando con Fyso Business: equipos y personas"** from 21.5 s; the extension step took 31.1 s. [f4-connecting.png](f4-connecting.png) shows that view (captured in an earlier run's cancel scenario) | The window's stage list |
| Registered with the Biz origin | `origin: {kind: "biz", bizUrl: "http://localhost:3000", organization: "test-org", account: null, projectId: "00000000-…", projectName: "Spike desktop"}`, current. Listed as "En marcha · Fyso Business · Puertos 9600–9619". [f4-list.png](f4-list.png) | `environments.json`; DOM row |
| Extension bound, from the local checkout | `.copier-answers.ext-biz.yml`: `_commit: v0.5.2-2-g5805b00`, `_src_path: .data/src/fyso-ext-biz`, `biz_url`, `biz_access_organization: test-org`, `biz_access_project: 00000000-…`. The commit is the checkout's HEAD, which carries the two extension fixes, not the published tag | Answers file |
| **First setup on the first run** | **Yes.** The app ran `mise run ext:add …` once (its connection hook runs inside it) and it exited 0. No second run, no `connect-extensions.sh` retry. `people-sync.json`: `ok: true, count: 2, created: 2`. `biz-teams.json`: `Soporte Desktop`, `managed: true`, no `pending` flag. Same result in every run that reached the step (runs 2, 4, 5 and 8, plus each run's second environment) | Create log lines; files read back |
| Team managed | `project/bots/managed.json` owner `biz`: department `Soporte Desktop`, bot `Soporte Bot`. OpenMausBot (`--port 9604`): "Soporte Bot — Answers support questions · team Soporte Desktop"; channel "Soporte Desktop · 1 members" | Files; `openmausbot bots`, `channels` |
| People directory | `project/wiki/fyso-people/`: "Persona A", "Persona B" | Files |
| Doctor | `mise run doctor` exit 0 in 2.0 s, "All checks passed.", including "Fyso Biz MCP: authenticated and context available" | Driver |
| Start and stop from the app | stop 0.27 s, no listener in the block; start `starting` → `running` in 18.5 s | Window buttons |
| Allowed and refused by `workflow:hello:run` | Person A (Operador, has it): `POST /api/dagu/dags/hello/start` **200** `{"dagRunId":"…"}`, a real run. Person B (Lector, lacks it): **403**. Control `/config/project.json` 200 for both; profile status `connected: true` for both. `/api/dagu/wiki` (`action:wiki:read`, Operador only) 200 for A and 403 for B, which shows B's panel session really was B's | Each person in their own browser partition: local panel login, "Continuar con Fyso Biz" (it works in Chromium with the extension fix), Biz login, consent, then the calls from the panel page. [f4-panel-sign-in-a.png](f4-panel-sign-in-a.png), [f4-panel-sign-in-b.png](f4-panel-sign-in-b.png) |
| Second environment, same sign-in | Same browser session: Biz went straight to consent (**no password**). List in **1.0 s**, done in 52.5 s. The new environment's client `-bpY…` differs from the first one's `xYv3…` | `oauth.json` client ids |
| The first environment keeps working | Afterwards, twice: the first environment's `expiresAt` forced to 0, then its extension's `doctor.sh` ran. Exit 0, "authenticated and context available", refresh token rotated (hash changed), new token valid 3600 s | Driver |
| Cancel mid-install | Cancelled 3 s into "connecting". The window showed "Cancelaste la creación de F4 Cancel" and "Quedó una carpeta a medio crear… No se puede completar: elimínala y vuelve a crear el entorno", with "Eliminar lo creado" only. Registry unchanged (2 environments), pending record `phase: extension`, `outcome: cancelled`, Biz origin without tokens, no listener in 9640–9659. "Eliminar lo creado" sent the folder to the (recorded) trash and cleared the record; nothing was registered. [f4-cancelled.png](f4-cancelled.png). In run 5, before the resume rule was tightened, the same cancel offered "Reanudar" because Copier had already written the extension's answers. That rule was wrong: the answers exist before ext.sh activates the extension. A cancelled extension step is now remove-only | Registry, pending file, `ss -ltn` |
| Tray "Nuevo entorno…" opens the choice | The F2 driver with the tray on the real GNOME desktop (`FYSO_LIVE_TRAY=1 mise run live`): every check passed, and the tray item clicked over D-Bus opened the choice. [f4-tray-new.png](f4-tray-new.png). Two expectations in that driver were updated for F4: the preload's method list, and the choice instead of the form. Its own evidence files were restored afterwards | `driver/live.ts` |
| Local path unchanged | The F3 driver's create scenario, now through "Crear un entorno local": done in 21.7 s (F3: 21.4 s), local origin, doctor 0, panel 302 then 200 `<title>Fyso</title>`. Its evidence files were restored afterwards, so they keep the F3 run | `mise run live:create` with `FYSO_LIVE_SCENARIOS=create`, port 9900 |

Earlier runs of the same driver, kept for the record. Run 2 (cancel at sign-in, bring) passed with the same timings. Runs 3, 6 and 7 failed before any install: install.py refused the block as "reserved or in use". The cause, found on the third occurrence: `mise run down` of a Biz environment leaves `/tmp/fyso-ext-biz-<port>.sock` behind (F0 noted it), and install.py's `free_block` refuses any block with a `fyso-*-<port>.sock` file. Removing the stale, non-listening files from these runs freed the blocks. Run 4 passed the four Biz scenarios; its cancel scenario failed in the driver, which did not leave the previous "done" view first. Run 5 passed everything.

**Left on the machine by run 5:** the driver did not yet record `shell.trashItem`, so run 5's cancel removal sent `<run>/app/projects/f4-cancel` (with its now-revoked local-Biz grant file) to the desktop Trash (`gio trash --list` shows it). Later runs record the call instead.

## Not proven here

- Production `https://fyso.biz` and the published catalog install (`ext.sh apply add biz`). The published tag lacks the two extension fixes, so only the checkout path ran. The catalog arguments are unit-tested.
- A desktop's real default browser, Google sign-in, and a declined authorization or a person without departments, live. A sign-in that never returns to the app ends at its timeout (5 minutes; the copy says what to do). The unit tests cover an error callback.
- Resuming a Biz partial install (an extension step that failed on its own), a listing error, no projects, the timeout, and what the window shows after install.py refuses a Biz create. All are unit-tested.
- Revocation from the window's paths (cancel, removal, quit). `revoke()` itself was measured in a thin check of the modules: revoke answered 200 and the same token's listing was then refused.
- macOS and Windows.
