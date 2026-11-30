# F4 bring an environment from Fyso Business, confinement on: live checks (2026-11-29, Ubuntu 24.04, Linux 7.0)

Driver: `installer/desktop/driver/biz.ts`, run with `mise -C installer/desktop run live:biz` and `FYSO_LIVE_CONFINE` at its default `on`: no preflight skip, no `FYSO_CONFINE=off`. Raw results: [confined/f4-live.json](confined/f4-live.json), from the third run (all five scenarios, after both confinement fixes in [f3-confined.md](f3-confined.md)). Labels: measured = read from the run; inferred = reasoned from code or logs. Paths as in [f4-live.md](f4-live.md).

## Setup

Same local Fyso Business and seed as [f4-live.md](f4-live.md), `FYSO_LIVE_WORKFLOW=hello`. fyso-ext-biz from `<ext-checkout>` (`FYSO_EXT_BIZ_SOURCE`), whose HEAD moved during the session. Port blocks 10000 (bring), 10020 (second), 10040 (cancel); earlier runs used 9800–9840 and 9860–9900. Development overrides left: `FYSO_BIZ_URL` and `FYSO_EXT_BIZ_SOURCE` only. Nothing in the Fyso Business stack was changed.

## Results (measured, third run)

| Box | Result |
|---|---|
| Cancel at sign-in | back on the choice, nothing registered or pending |
| Bring | created in 48.9 s (install.py stages to 16.7 s, then "connecting" from 18.7 s); `ext:add` once, exit 0; people `created: 2`; team `Soporte Desktop` managed, its bot in OpenMausBot |
| Doctor | exit 0 in 2.7 s, including "Fyso Biz MCP: authenticated and context available" and `✓ OMB and Dagu confined to <run>/app/projects/f4-biz (1 outside paths, Unix sockets, project key)` |
| Confinement really on | `FYSO_CONFINE=strict`, no `mise.local.toml`, preflight not skipped. Dagu (:10001) and OpenMausBot (:10004) listen from processes with a `bwrap` ancestor, another user namespace and `FYSO_CONFINED`; Caddy does not. No permission errors in `.data/logs` |
| Other projects' sockets hidden | in the second run, stale sockets of earlier blocks (9600, 9800, 9820) existed on the host and were absent from the confined Dagu's and OpenMausBot's `/tmp` |
| Stop and start from the app | stop 0.27 s; start `starting` → `running` **18.8 s** |
| Second environment | consent only, distinct client; the first environment's extension refreshed twice with rotation |
| Allowed and refused | person A started `hello` (200, a run id); person B got 403 on the workflow and on the wiki. A's run executed in the confined Dagu: `hello` finished `succeeded` (the project's Dagu log) |
| Cancel mid-install | cancelled 0.3 s into "connecting" (the stage began at 18.7 s, the cancel at 19.0 s); partial view 4.9 s later: pending `phase: extension`, `cancelled`, remove-only, nothing registered, no listener in 10040–10059; removal sent the folder to the recorded trash |
| Leftovers | no `/tmp/fyso-ext-biz-<port>.sock` was left after this run's stops; the first two runs left one per Biz environment (F4's known nuisance) |

Every Dagu run of the first environment succeeded, none failed: `ext-biz-dispatch` 1, `fyso-bot-architect` 6, `fyso-observability` 5, `fyso-setup-check` 2, `hello` 1 (the project's Dagu logs). No model session was started.

## Timings against the unconfined F4 run

| | Unconfined (F4) | Confined, before the stop fix | Confined, final |
|---|---|---|---|
| Create (click to done) | 52.7 s | 48.9 s | 48.9 s |
| Start from the app | 18.5 s | 37.0 s and 38.0 s | 18.8 s |
| Doctor | 2.0 s | 2.7 s | 2.7 s |

Between the second and third runs only the stop fix changed ([f3-confined.md](f3-confined.md) defect 2). With it, the start from the app went from 38.0 s to 18.8 s. Inferred: the extra 19 s came from OpenMausBot meeting the lease its SIGKILLed predecessor left. On the second run's project, before the fix, a manual `up` took 17.6 s from a quiet stop and 31.6 s right after a `down`, all of the extra time after the gateway was ready.

## Found, not fixed

- **Extension sockets created after the sandbox are invisible inside.** `fyso-ext-biz-<port>.sock` was missing from the confined Dagu's and OpenMausBot's `/tmp` after the create: `linuxSockets()` binds only sockets that exist when the sandbox is built, and the extension installs after `up`. Today only Caddy, the remote MCP server and doctor use that socket, all unconfined, so nothing failed (inferred from a search of the framework and fyso-ext-biz). After a restart, whether a socket that existed at start is still reachable once its service recreates it was not checked. confinement.md promises the extension APIs to confined processes; on Linux that holds only for sockets present at start.

## Not verified

- Production fyso.biz, the published catalog install, macOS and Windows, as in F4.
- A bot turn through a model under confinement.
