# Starting a Fyso Business environment: why `mise run up` exited 1 (2026-11-29, Ubuntu 24.04, Linux 7.0)

The report: on every start of a Biz environment, `mise run up` exited 1. People sync and managed teams failed with `connection_failed`, and `biz:check` returned `remote_error`. The services were up regardless. Labels: measured = read from a run; inferred = reasoned from code or logs.

Paths: `<spike-workspace>` is the disposable workspace and `<run>` a driver run folder. Token values were never printed.

## Root cause

Two things combined.

1. **Fyso Business refused the environment's grant** on every MCP request, `initialize` included, answering a JSON-RPC error inside HTTP 200 (measured against a local Fyso Business). Why that grant was refused is a matter for Fyso Business, not for the framework.
2. **The framework's start made the failed sync fatal** (measured). `up.sh` ran the extension connection hooks under `set -e`. The Biz hook's people sync is non-fatal (`|| true`), but its managed-teams step is not, and that was never a recorded decision. So any refusal or outage at start became `exit 1` with all services up.

The extension then hid the cause: people sync and managed teams turned every code outside their own lists into `connection_failed`, so Biz's `remote_error` read as a network failure.

## Setup

| Piece | What ran |
|---|---|
| Fyso Business | a local Fyso Business stack on `localhost:8787`, not modified |
| Extension | a local fyso-ext-biz checkout, through `FYSO_EXT_BIZ_SOURCE` |
| App | the desktop app's F4 driver, scenario `bring` (create, doctor, stop and start from the window), confinement on, port blocks 10100-10199 |

## Results (measured)

| Case | Before the fix | After the fix |
|---|---|---|
| An environment whose grant Biz refuses | `up` **exit 1** with 8 listeners up, people sync and teams failing, `biz:check` and doctor exit 1 | `up` **exit 0** with Biz's message and a warning; doctor stays red |
| A fresh environment through the app, a person with access | created, extension step exit 0 once, people `ok` (3), team managed, doctor 0, stop 0.26 s, start from the app 18.8 s | the same |
| The same environment: `up`, `biz:check`, restart by hand | `up` 0, people `ok`, team current, `biz:check` `{"ok":true}`, the same after `down` and `up` | the same |
| Biz unreachable at start | `up` **exit 1**, 8 listeners up | `up` **exit 0** in 19.0 s, both syncs `connection_failed`, the warning, doctor exit 1 "Fyso Biz: connection_failed". Biz back: the next `up` syncs, doctor 0 |

Raw driver result of the fixed run: [biz-start-main.json](biz-start-main.json).

## The offline-start decision

`mise run up` no longer fails when an extension's connection hook fails. The hooks sync with an outside service, the stack works without them, and they run again on the next start. Access does not depend on them: the extension's policy asks Biz on every request and answers 503 when Biz cannot answer (the extension's unit tests cover a 503 and a network failure, the session kept and nothing granted). Nothing about access was relaxed.

What a person sees when Biz is down at start:
- The app: the environment starts and shows as running.
- The start log (and a terminal): `Fyso Biz: people sync failed: connection_failed`, `Fyso Biz: managed teams failed: connection_failed`, then `warning: an extension's connection step failed (see above). The services are running; it runs again on the next start. 'mise run doctor' to inspect.`
- `mise run doctor`: red, "Fyso Biz: connection_failed". When Biz refuses rather than being down, the line carries Biz's words.
- The panel: the whole panel host sits behind the extension's policy (`forward_auth` in `authorize.caddy`), and every path, the shell included, needs a live `app:panel` answer from Biz. So while Biz is unreachable the stack and the bots run, but the panel answers 503 and nobody can sign in until Biz answers again. The people directory and the teams from the last good sync stay; `people-sync.json` records the failure and keeps `lastOk`. The decision is unit-tested; what the browser renders was not measured.

Creation keeps its own checks. The app's `ext:add` step and its resume `connect` task still read the hook's exit code, so a first delivery that fails is still a failed create.

## Side findings

- Copier copies a dirty local extension checkout (it makes a temporary commit). So a dev install takes the committed HEAD only when the checkout is clean.
- The extension now keeps Biz's code and message instead of `connection_failed`.

## Not proven here

- The panel's 503 during an outage, live, and what the browser shows.
- Production fyso.biz.

## Known limits, not fixed

- `connect-extensions.sh` stops at the first failing hook, so on a start that now succeeds the hooks of later extensions are skipped until the next start.
