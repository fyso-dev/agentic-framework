# F3 create a local environment, confinement on: live checks (2026-11-29, Ubuntu 24.04, Linux 7.0)

Branch `feat/desktop-app-confined`. Driver: `installer/desktop/driver/create.ts`, run with `mise -C installer/desktop run live:create` and nothing else: `FYSO_LIVE_CONFINE` defaults to `on`, so the app runs its preflight and the new project keeps the framework's default confinement (`FYSO_CONFINE=strict`, D93). Raw results: [confined/f3-live.json](confined/f3-live.json) (create and cancel, app and template at `356d114`; the only uncommitted tracked changes were evidence files). Screenshots: [confined/](confined/). Labels: measured = read from the run; inferred = reasoned from code or logs.

Paths: `<repo>` is the framework checkout, `<spike-workspace>` the disposable workspace, `<run>` the run's folder inside it, `<fyso-home>` that scenario's `FYSO_HOME`.

## The host

The owner installed `bubblewrap` and `socat` and set `kernel.apparmor_restrict_unprivileged_userns=0`. `bwrap --unshare-user --ro-bind / / true` exits 0 (measured). Before that, every live check of the app ran with the dev-only bypass described in [f3-live.md](f3-live.md).

## Isolation

- Each scenario got its own `FYSO_HOME`, `XDG_STATE_HOME` and parent folder under `<run>/<scenario>/`. Final run: port blocks 10060 (create) and 10080 (cancel); the driver refuses a block with a listener. Earlier runs used 9700–9760, 9940–9960 and 9980 (the unconfined baseline below).
- Framework source: `FYSO_SOURCE=<repo>`, `FYSO_REF` = the checkout's HEAD.
- `FYSO_DESKTOP_SKIP_PREFLIGHT` was unset, the driver wrote no `mise.local.toml`, and the app's output has no "preflight is off" warning (measured, `confinement.preflightSkippedByApp: false`, `miseLocalToml: false`).

## Defects found and fixed

**1. Doctor failed on every Linux project (`b7f3621`).** The first run (9700) ended in "No se pudo terminar de crear": doctor said `✗ the confinement does not hold: can read <run>/create/projects`. `up` had succeeded with Dagu and OpenMausBot confined. `confine.cjs selftest` probed every denied folder except the home folder, including the project's parent. On Linux, bubblewrap rebuilds a denied folder that holds an allowed one as an empty folder around it, so `ls <parent>` succeeds and lists only the project. Inside the sandbox, `ls -la ..` showed one entry, `f3-live`, on a 60-byte tmpfs, and a sibling folder with a file in it did not exist for the confined shell (measured). Nothing outside the project was readable; the probe was wrong. The selftest now skips a denied folder that holds an allowed path (the home folder, the parent) and still probes each sibling and the shared keys. Regression test in `tests/confine.test.cjs`. On the failed project the old selftest exits 1 and the fixed one passes with 2 outside paths (the shared key and the sibling); with `--allow-read <sibling>` the fixed one fails with `can read <run>/create/projects/sibling` (measured).

**2. A confined restart could fail for four minutes (`356d114`).** Every `mise run down` of a confined project left OpenMausBot's data-folder lease (`.data/omb/openmausbot-server.lease`) behind, 3 of 3 times. The next `up` then failed in 3 of 8 attempts: `error: the stack did not become ready in 4 minutes`, OpenMausBot logging `DataDirLeaseError: This OpenMausBot data directory is already owned by a process on another machine` (measured). The lease records the PID namespace (`"pid":10,"ns":"4026532646"`); OpenMausBot's `sameMachine()` treats a record from another PID namespace on the same boot as another machine (read in its `dist-server/index.js`), and every confined start is a new namespace. The lease stayed because nothing inside got a SIGTERM. The chain is `confine.cjs → sh -c bwrap → bwrap --die-with-parent → bwrap (pid 1) → openmausbot` (measured from `/proc`). process-compose signalled the whole group and `confine.cjs` signalled the shell, so bubblewrap died first and SIGKILLed the sandbox. A SIGTERM sent by hand to the OpenMausBot process inside removed the lease (measured). Fix: process-compose signals only `confine.cjs` for `dagu` and `omb` (`shutdown.parent_only`), and `confine.cjs` sends the signal to the command bubblewrap runs (`sandboxedCommands`, regression test in `tests/confine.test.cjs`). After the fix, five down/up cycles: every down left no lease, took about 180 ms and left no process; every up was ready in 8–9 s (measured). The same project then ran twice with `FYSO_CONFINE=off` and back with `strict`, each up green; before the fix that switch had failed with the same lease error.

A `fyso-setup-check` run that failed with exit 5 and no output at the app's start in an earlier run fits defect 2: `openmausbot models` exits 5 when OpenMausBot is not answering (measured). Inferred, not reproduced after the fix.

## Results (measured, final run)

| Box | Result | How |
|---|---|---|
| Preflight passes with nothing skipped | the create went straight to "preparing" 73 ms after the click: no prerequisites message | Real preflight: PATH lookup plus `bwrap --unshare-user` |
| Create from the form | "F3 Live", port 10060: done in **18.6 s**. Stages: preparing 0.07 s, generating 0.3 s, configuring 4.5 s, starting 6.8 s, checking 16.5 s. [running](confined/f3-running.png), [done](confined/f3-done.png) | The window's stage list |
| Listed and current | one local environment, port 10060, current, `running`. [list](confined/f3-list.png) | Registry read back; DOM row |
| `mise run doctor` green | exit 0 in 2.1 s, "All checks passed.", no warning. Its confinement line: `✓ OMB and Dagu confined to <run>/create/projects/f3-live (1 outside paths, Unix sockets, project key)` | Driver |
| Confinement really on | `FYSO_CONFINE` in the project's mise environment: `strict`. Dagu (:10061) and OpenMausBot (:10064) listen from processes with a `bwrap` ancestor, in another user namespace than the driver, with `FYSO_CONFINED=f3-live`. Caddy (:10060) has none of these, as designed. Same after the start from the app. No `EACCES`, `EPERM` or "Permission denied" in `.data/logs` | `ss -ltnp`, then `/proc/<pid>/stat`, `ns/user` and `environ` |
| Stop, start, sign in, stop from the app | stop 0.27 s; start `starting` → `running` **8.9 s**; panel anonymous **302**, login 200, signed in **200** `<title>Fyso</title>`; stop 0.27 s, no listener in 10060–10079, socket gone, no lease left | Window buttons; HTTP through the gateway |
| Password never in argv or stored state | in no process's cmdline across 74 samples; in no file of the run; not in the app's output | Driver checks |
| Cancel mid-install | cancelled during "starting"; partial view 10.8 s after the click; nothing registered; pending record `cancelled`, phase `workflow`; no listener in 10080–10099; removal on the next launch sent the folder to the recorded trash. [cancelled](confined/f3-cancelled.png), [next launch](confined/f3-cancelled-next-launch.png) | Registry, pending file, `ss -ltn` |

## A confined action

- Doctor's selftest is itself a confined run: a shell inside the project's sandbox reads and writes the project, fails to read the shared age key and a sibling, fails to reach an outside Unix socket, opens a Dagu run socket and decrypts `secrets.enc.yaml` with the project key.
- The Dagu workflows `up` enqueues ran in the confined Dagu and succeeded on every restart above: `fyso-setup-check` (engine login status, OpenMausBot, extension checks) and `fyso-observability`. Dagu's sandbox saw this project's sockets (`fyso-f3-live-<port>.sock`, `fyso-mcp-<port>.sock`, `fyso-connectors-<port>.sock`, the `@dagu_*` run sockets) in its `/tmp` (`/proc/<dagu>/root/tmp`).

## Timings against unconfined runs

| | Unconfined, F3 (`75696d6`) | Unconfined, same commit (`356d114`) | Confined (`356d114`) |
|---|---|---|---|
| Create | 21.4 s | 21.7 s | 18.6 s |
| Start from the app | 8.4 s | 8.6 s | 8.9 s |
| Doctor | 1.6 s | 1.6 s | 2.1 s |

One run each, warm tool cache. The same-commit unconfined run is `FYSO_LIVE_CONFINE=off FYSO_LIVE_SCENARIOS=create` (port 9980); it passed, with doctor's `! OMB and Dagu are not confined` warning, so the documented dev path still works. Its result files were not kept in the repo. Inferred: confinement adds no measurable time to create or start at this sample size. Unconfined, the "checking" stage started at 20.1 s against 16.5 s confined, a difference not explained here. Doctor's extra 0.5 s is its selftest, which an unconfined doctor skips.

## Driver change

`FYSO_LIVE_CONFINE` (`installer/desktop/driver/helpers.ts`): `on`, the default, runs the app and the projects as a person gets them, writes evidence under `confined/` and asserts the confinement proof above (`confinementProof`). `off` keeps the earlier development bypass for a host without the prerequisites. With `on`, the default scenarios are `create,cancel`: the `confinement` and `failure` scenarios need a host without the prerequisites. Two driver waits were fixed. The F3 cancel waited for a form that F4's choice now hides when the registry is empty (it timed out in the first confined run). The F4 cancel could fire on the previous create's last stage.

## Seen, not changed

Inside the sandbox the home folder is an empty tmpfs with only the toolchain and the engines' credential links bound in. `~/.bashrc`, `~/.ssh` and `~/.config/mise/age.txt` do not exist for a confined shell (measured). One exposure follows the documented design: `toolchain()` makes readable the folder each link on a `PATH` entry in the home folder leads to. On this host a `~/.local/bin` link into a personal project folder made that whole folder readable from inside. It is a property of the host's links, not of the app; recorded in [confinement.md](../../../docs/confinement.md) "Known limits".

## Not verified

- The `confinement` and `failure` scenarios: this host now has the prerequisites, so they cannot run here.
- Bot turns through a model under confinement (no model sessions started).
- Perf with several interleaved runs.
- macOS: both fixes touch shared code. The selftest no longer probes the parent there, where the probe passed. The siblings are still probed one by one, so nothing readable goes unprobed (inferred). The stop-signal change is Linux-only in `confine.cjs`. `parent_only` applies on macOS too: `sandbox-exec` replaces its process, so the signal should still reach OpenMausBot and Dagu (inferred). Not rerun on macOS.
- With `parent_only`, if OpenMausBot or Dagu ignored SIGTERM past process-compose's timeout, its kill reaches only `confine.cjs` and the sandbox could outlive it (inferred; not seen).
- A Unix socket a project's service creates after Dagu or OpenMausBot started is visible inside only if `linuxSockets()` bound it when the sandbox was built (see [f4-confined.md](f4-confined.md)).
