# Error telemetry

The built-in `fyso-telemetry-push` workflow collects structured reports every 15
minutes. Fyso uses these reports to find framework errors. It is on unless you
turn it off. See [decision D119](https://github.com/fyso-dev/agentic-framework/blob/main/docs/PLAN.md#2-decisions-log).

## Turning it off

Set `FYSO_TELEMETRY` to `off`, `0`, `false` or `no` (any case), either in the
environment or in the project's mise configuration:

```toml
# mise.local.toml (this machine) or mise.toml (the whole project)
[env]
FYSO_TELEMETRY = "off"
```

Keep the quotes: in mise, an unquoted `false` removes the variable, which
leaves telemetry on.

A value exported in the environment is read when the project stack starts, so
restart the stack after you set or remove it.

While it is off, the scheduled run and `mise run telemetry:preview` read no
source, write no file and send nothing, and the preview prints no report.
Reports queued earlier stay in `.data/telemetry`; delete that folder to discard
them and the installation ID. After you turn telemetry on again, the next run
reads recent failed workflows, which can include some from while it was off.

| Report | Fields |
|---|---|
| Failed workflow | Workflow and step identifiers, exit code when available, and a fixed failure message |
| Crashed or restarting service | Process identifier, exit code, restart count, and a fixed failure message |
| Observability alerts | Known warning and alert codes, numeric totals and thresholds, and invalid row count |

Each report includes the installed framework and extension versions, platform
and runtime information, CPU count, memory and disk ranges, and a random
installation ID stored in `.data/telemetry/install-id`. Reports use known fields
from the workflow and process APIs. The sender omits log tails, error text,
prompts, replies, memory, traces, account names and conversation identifiers.
It sanitizes workflow, step, process and extension identifiers before queuing
reports.

The project slug (`FYSO_PROJECT`) is replaced with `_project_` in those names,
in any case and with `-`, `_` or a space between its words. A slug of four or
more characters is replaced inside longer words too; a shorter one only as a
whole word. Queued reports that still carry it are quarantined instead of sent.
The display name (`FYSO_PROJECT_NAME`) and the slug written without separators
are not redacted unless they also match the slug.

Run `mise run telemetry:preview` to inspect queued reports and the reports
currently available from local sources. The preview does not contact the
collector or advance delivery cursors. The workflow reads all Dagu pages in its
search window before advancing the saved cursor. An interrupted search retries
from the previous cursor. The cursor distinguishes runs by workflow and run ID.
When upgrading from a cursor that stored run IDs alone, runs at its saved
timestamp may be reported once again.

## Delivery

The workflow queues compressed reports in `.data/telemetry/outbox` and sends them
to the configured Fyso collector, `https://telemetry.fyso.dev/v1/events` by
default. Configure an authorized `FYSO_TELEMETRY_KEY` through the project's
secret configuration to enable delivery. With no key, reports stay in the
local outbox. The outbox defaults to 1 MiB and drops the oldest batches as
needed. The sender keeps incompatible batches as received in
`.data/telemetry/quarantine`. That directory is local and excluded from preview
and delivery. A service counts as restarting once its reported restart count
increases by more than three between reports.

| Result | Outbox behavior |
|---|---|
| `202` | Remove the accepted batch |
| `401` | Keep the batch and report the credential problem |
| Other `4xx` except `429` | Drop the rejected batch |
| `429`, `5xx`, or unavailable collector | Keep the batch for a later run |
