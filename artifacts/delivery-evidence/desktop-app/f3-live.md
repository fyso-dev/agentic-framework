# F3 create a local environment: live checks (2026-11-29, Ubuntu 24.04, Linux 7.0)

Branch `feat/desktop-app-f3-create`. Driver: `installer/desktop/driver/create.ts` (Playwright 1.65.1 Electron support, Electron 45.4.1, unpackaged), run with `mise -C installer/desktop run live:create` (to reproduce these unconfined runs today, add `FYSO_LIVE_CONFINE=off`; see [f3-confined.md](f3-confined.md)). Raw results: [f3-live.json](f3-live.json) (confinement, create, cancel, failure; app at commit `75696d6`, no uncommitted tracked change) and [f3-perf.json](f3-perf.json) (app at `f96c1ed`; later commits changed error paths and CSS only). Labels: measured = read from the run; inferred = reasoned from code or logs.

Paths: `<repo>` is the framework checkout, `<spike-workspace>` the disposable workspace, `<run>` the run's folder inside it, `<fyso-home>` that scenario's `FYSO_HOME`. Screenshots mask every element that shows a machine path.

## Isolation

- Each scenario got its own `FYSO_HOME` (the app's registry, pending record, create logs and Chromium profile), its own `XDG_STATE_HOME` (install.py's `projects.txt`, lock and Dagu home, and mise's trust store) and its own parent folder, all under `<run>/<scenario>/`.
- Port blocks: 9500 (confinement, nothing created), 9520 (create), 9540 (cancel), 9560 (failure), 9000–9100 (perf). The driver refuses to start if any of them has a listener. The spike projects' 8400–8499 were not used.
- Framework source: `FYSO_SOURCE=<repo>`, `FYSO_REF=75696d6e` (`v0.1.13-21-g75696d6`). The generated project's `.copier-answers.yml` reads `_commit: v0.1.13-21-g75696d6`, `_src_path: <repo>` (measured).
- The native folder dialog, the removal confirmation and the trash were replaced inside the main process by recorders (`dialog.showOpenDialog`, `dialog.showMessageBox`, `shell.trashItem`), as F2 did for the openers. That proves the click reaches them with the right arguments, not that the native dialogs render or that the desktop trash accepts the folder.
- `~/.config/Fyso` and `~/.local/state/fyso` do not exist after the runs (measured).

**Development only (said in every result file):** this host lacks `socat` and AppArmor restricts unprivileged user namespaces (`bwrap: setting up uid map: Permission denied`). In the create, cancel, failure and perf runs the app ran with `FYSO_DESKTOP_SKIP_PREFLIGHT=1`. In create, cancel and perf the driver also wrote `[env] FYSO_CONFINE = "off"` into the new project's `mise.local.toml` as soon as Copier had generated it, the F0 prototype's mechanism. The app itself never turns confinement off. Doctor warned `! OMB and Dagu are not confined (FYSO_CONFINE=off)`.

## Results (measured)

| Box | Result | How |
|---|---|---|
| Confinement failure shows a clear message | 76 ms after "Crear entorno": "No se puede crear el entorno: a esta computadora le falta lo que Fyso usa para aislar a los agentes de cada entorno. No se creó nada.", then "Falta socat.", the user-namespace line, and the fix (`sudo apt install bubblewrap socat python3`; on Ubuntu 24.04+ `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). No project folder, no `state/fyso/installer`, no create log. [f3-confinement.png](f3-confinement.png) | Real preflight, no bypass: PATH lookup plus `bwrap --unshare-user --ro-bind / / true` |
| Create from the form | "F3 Live", port 9520, Claude Code: done in **21.4 s** from the click. Stages: preparing 0.05 s, project and tools 0.3 s, access 4.5 s, services 6.5 s, checking 20.1 s. [f3-form.png](f3-form.png), [f3-running.png](f3-running.png), [f3-done.png](f3-done.png) | The window's stage list (`#create-stages li.now`), polled every 250 ms |
| Listed and current | `environments.json` holds one local environment, folder `<run>/create/projects/f3-live`, port 9520, `current` set; the list shows it `running`. No pending record. [f3-list.png](f3-list.png) | Registry read back; DOM row |
| `mise run doctor` green in the new project | exit 0 in 1.6 s, "All checks passed." | Run by the driver with the run's `XDG_STATE_HOME` |
| Stop, start, sign in, stop from the app | stop 0.26 s; start `starting` → `running` 8.4 s; panel anonymous **302**, `POST /api/user/login` 200, signed in **200** `<title>Fyso</title>`; stop 0.26 s, no listener in 9520–9539, socket gone | Window buttons; HTTP through the project's gateway with the form's password |
| Password never in argv, logs or stored state | in no process's `/proc/<pid>/cmdline` across 86 samples during the install; `grep -rF` found it in no file under the run's `FYSO_HOME`, its `XDG_STATE_HOME` or the project folder; not in the app's stdout or stderr; scrubbed from the evidence | Driver checks; the password lived only in the driver's memory and the form field |
| Cancel mid-install | cancelled 8.2 s in, during the workflow's `start` step, with 9541, 9546 and 9549 already listening. 2.3 s later the window showed "Cancelaste la creación de F3 Cancel" with only "Eliminar lo creado" (no resume: the workflow was cut). [f3-cancelled.png](f3-cancelled.png) | Clicked "Cancelar", which closes install.py's stdin |
| What the cancel left | **Registry:** no environment. **install.py's `projects.txt`:** no line (cancelled before it registers). **Pending record** `pending-create.json`: outcome `cancelled`, phase `workflow`, folder, slug, port, log path; no password. **Running:** nothing; no listener in 9540–9559, no socket (the app ran `mise run down`). **On disk:** the generated project `<run>/cancel/projects/f3-cancel` with `.git`, `.data`, secrets and `mise.local.toml` | Registry, files, `ss -ltn` |
| Next launch | still no environment; the list shows "La creación de F3 Cancel quedó sin terminar. [Ver]", which opens the same choice. "Eliminar lo creado" asked "¿Eliminar lo que se creó de F3 Cancel?", sent the folder to the recorded trash and deleted the pending record; the form came back. [f3-cancelled-next-launch.png](f3-cancelled-next-launch.png) | Relaunched with the same `FYSO_HOME` |
| A real failure | without the confinement override, the workflow's `up` stopped at `confine: sandbox prerequisites missing: socat not installed` (in the create log). 8.7 s in, the window showed "No se pudo terminar de crear F3 Failure", "Paso con error: start." (read from Dagu's summary) and only "Eliminar lo creado". Nothing registered, nothing listening; removal cleared the record. [f3-failed.png](f3-failed.png) | Preflight bypassed, no `mise.local.toml` |
| Perf: app against install.py alone | app 21.26, 21.23, 21.23 s (median 21.23); install.py 21.01, 20.81, 20.82 s (median 20.82); ratio **1.020**, budget 1.10 | See below |

The F2 driver (`mise run live`) was rerun after its helpers moved, twice: without and with the tray (`FYSO_LIVE_TRAY=1`, on the real GNOME desktop). Every check passed, including the tray's "Nuevo entorno…", which now opens the create form with the list hidden. Launch to rendered list: 509, 496, 500 ms, then 459 ms (F2: 479–492 ms). Its evidence files were restored afterwards so they keep the F2 run.

## Perf: what was measured

The Qt wizard cannot run here: there is no Qt Installer Framework build (`installer/qt/.data` is absent) and it needs a display. So the comparison is against `install.py --watch-stdin` spawned directly with the same request line (`requestLine()`, events on, same source, ref, engine and confinement override), which is what the app adds orchestration to. Each side ran three times, interleaved (app, direct, direct, app, app, direct), each with a fresh `XDG_STATE_HOME`, project folder and port block, with the tools already in the mise cache. The app time runs from the click on "Crear entorno" to the done view; the direct time from spawn to exit. Both include the workflow's `up` and doctor.

The 0.4 s difference fits what the app adds (inferred): the driver polls the window every 250 ms, the first create reads the login shell's PATH, and the app writes the registry before showing done. The spread on each side is 0.25 s or less. The preflight was bypassed in these runs; on a host that passes it, it adds one `bwrap` start (the refusing probe here answered in 76 ms including the window's round trip). Cold-cache creates were not measured.

## Not verified

- Resume live. The only resumable state is a failure or cancel after the workflow, in doctor, which lasts about 1.5 s here and did not fail. Unit tests cover the decision and the `up` then `doctor` path with a stand-in install.py.
- An install interrupted by the app dying, and quitting the app mid-install with services up (seen once, by accident, during `prepare`). Unit-tested only.
- The native folder dialog, confirmation box and desktop trash (recorded, see Isolation).
- A host with the confinement prerequisites: the preflight's passing branch ran only in unit tests with stand-in tools.
- English copy live (the runs used `FYSO_LANG=es`; the locale key test covers `en`).
- The Qt wizard and the Windows adapter with the changed install.py: only their unit tests ran (`tests/test_qt_installer.py`, `tests/test_windows_installer.py`, 18 tests, 3 skipped as before). No live install ran with events off after the change. The macOS app does not call install.py.

## End state

Every stack the driver started was stopped (`leftRunning: []` in both result files). After the runs no listener remained outside the host's own ports, no `/tmp/fyso-*.sock` existed, and `docker ps` was empty. The run folders under `<spike-workspace>/f3-*` were kept with their stopped projects; removed projects are in each run's `trash/`.
