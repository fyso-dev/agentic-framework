# Account pool: multiple Claude and Codex accounts, priorities and caps

Status: draft for approval · 2026-12-10 · target: upstream `fyso-dev/agentic-framework` (core) and the `biz` extension

## Intent

A project must be able to use several Claude and Codex accounts. A person declares
them once, orders them by priority and gives each a usage cap; the framework picks
the account for every model call. Bots (OpenMausBot) and workflows (Dagu) never
name an account: the choice is transparent to them. Monitoring shows which account
did what and how full each one is.

An organization admin can also publish **global backup accounts** in Fyso Biz.
Every connected project receives them and uses them after its own accounts.

Why: one subscription runs out during pipelines and bot work; several accounts,
used in a deliberate order, keep the project running and spread consumption.

## Goals

- One declaration of accounts, priorities and caps that applies identically to OMB bots and to Dagu workflow steps.
- Automatic selection: the first account, by priority, that is signed in and under its cap.
- Caps are measured against the usage the provider reports for the account (`/api/plan-usage`: five-hour and weekly windows, percent used). That figure is global: it already includes consumption by every machine, person or project that shares the account. No local counting.
- Accounts can come from the project (`local`) or from Biz (`biz`, shared by the whole organization, backup by default).
- Monitoring: per-account usage (tokens/cost from OMB ledger and Dagu usage rows) and per-account window fill, with the existing subscription alert applied per account cap.

## Non-goals

- Biz does not aggregate consumption across projects (v1). Each project sees its own usage of a shared account; the provider percent already reflects everyone's use. (My call, pending your confirmation.)
- No local token counting or estimation to enforce caps.
- No new OMB server code in this project: we configure OMB through its existing API. A native OMB account pool may replace the watcher later (see Approaches, C).
- No policy enforcement on terms of service: sharing an account is the configurer's risk. The framework records the account kind and nothing more.

## Anti-goals

- Credentials in git, in Dagu outputs/logs, in usage rows or in the panel. Only names, ids, kinds and percentages leave the secret store.
- A bot or workflow that has to know account ids to work.
- A selection that silently uses an account above its cap while another under its cap is available.

## Constraints (found in the code)

- OMB 0.1.141 already has: named Claude accounts as instances (`POST /api/instances/claude-accounts`, `{displayName, configDir}`), ChatGPT accounts (`/api/instances/chatgpt-accounts`), per-instance `environment`, per-bot ordered `fallback: [{instanceId, model}]`, a global `automaticRecovery.backup`, and limit takeover when an instance hits its hard limit or is signed out. It does **not** know caps below 100%.
- `GET /api/plan-usage` reports `fiveHour`/`weekly` `usedPercent` per instance; `framework/scripts/observability.cjs` already reads it (D84) and groups OMB ledger rows by `instanceId`.
- Dagu steps (`harness.run` in `fyso-dev-task`, canary scripts) start `claude`/`codex` with one login taken from `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN` or `CODEX_HOME` (passthrough in `run-dagu.sh`; credential files linked by `confine.cjs`).
- `confine.cjs` links only each engine's credential file into the private home; any per-account directory must be readable under `FYSO_CONFINE=strict`.
- Codex ChatGPT logins rotate their refresh token on use: one `auth.json` used from two machines at once signs one out. Shared (`biz`) Codex accounts therefore accept API keys only. Claude shared accounts use the long-lived `claude setup-token` token or an API key.
- Biz managed setup already delivers secrets encrypted to each installation's age key (`state/dist/secrets.sops.yaml`) and withdraws them on freeze.
- `framework/` is template-owned: all core work lands upstream; this project receives it through `copier update`.

## Approaches

- **A. Framework-owned pool, applied to OMB and Dagu (chosen).** `project/accounts.yaml` is the source of truth. A sync creates/updates OMB instances and writes each bot's primary instance and `fallback` order. A selector picks the account for each Dagu step. A scheduled `fyso-*` workflow re-applies the order when an account crosses its cap. Works with today's OMB; reordering lags by the watcher interval.
- **B. Priority only, caps only in Dagu.** OMB gets the order and switches only at hard limits. Simpler, but bots ignore caps. Rejected: caps must hold for bots too.
- **C. Pool inside OMB.** Cleanest long term, but depends on an OMB release. Kept as the future path: if OMB gains caps, the watcher is retired and `accounts.yaml` stays unchanged.

## Design

### Declaration: `project/accounts.yaml`

```yaml
version: 1
accounts:
  - id: claude-main            # stable id, [a-z0-9-]
    engine: claude             # claude | codex
    kind: subscription         # subscription | api
    priority: 10               # lower runs first
    cap: { fiveHour: 90, weekly: 80 }   # percent of the provider-reported window; omitted = 100
    credential: login          # login: its own config dir, signed in with the CLI
                               # secret: a token/API key held in secrets.enc.yaml under the named key
  - id: claude-team
    engine: claude
    kind: subscription
    priority: 20
    credential: { secret: ACCOUNT_CLAUDE_TEAM_TOKEN }
  - id: codex-main
    engine: codex
    kind: subscription
    priority: 10
    credential: login
biz:
  use: true                    # accept the organization's shared accounts
  priority: 100                # where they sit in the order (after local by default)
```

- Each `login` account gets its own config directory under `.data/accounts/<id>/` (`CLAUDE_CONFIG_DIR` or `CODEX_HOME`). `mise run accounts:login <id>` runs the official CLI login against it.
- `secret` accounts read their value from `secrets.enc.yaml` (local) or the Biz-delivered secrets file; the value is never written elsewhere in clear except where the engine requires a file inside `.data/accounts/<id>/` (e.g. Codex API-key `auth.json`), mode 0600.
- The project's engine of generation keeps working with no file at all: no `accounts.yaml` means today's single-login behavior.

### Credential types

| Engine | Credential | `kind` | Shareable via Biz | Cap |
|---|---|---|---|---|
| claude | CLI login in its own config dir | subscription | no (machine-bound) | provider % (five-hour / weekly) |
| claude | long-lived OAuth token (`claude setup-token`) | subscription | yes | provider % when reported; otherwise only the hard limit (OMB takeover) |
| claude | API key | api | yes | monthly USD |
| codex | ChatGPT login (`auth.json`) | subscription | no (refresh token rotates) | provider % |
| codex | API key | api | yes | monthly USD |

- A Claude token is **not** an API key: it spends the subscription of the account that created it, so it counts as `subscription`, never against a USD budget.
- Spike: confirm whether `/api/plan-usage` reports windows for a token-only Claude account (the token may lack the scope to read usage). If not, the account runs until its hard limit and OMB's takeover moves on; the panel shows its percent as unknown.
- `api` accounts carry `cap: { monthlyUsd: N }`, measured with the cost monitoring already computes (reported, or estimated from `pricing.json`). Over the budget, the account is no longer selected (not only an alert). An `api` account with no `monthlyUsd` is not selected. Workflow steps may use `api` accounts only through the pool (the "subscription logins; no API key" note in `fyso-dev-task` is updated accordingly).

### Selection rule (one function, used everywhere)

For an engine, order accounts by `priority` (Biz accounts at `biz.priority`, keeping their own relative order). Pick the first one that is signed in, not held by OMB's limit takeover, and whose last known `usedPercent` is below its cap in every window that has a cap. Unknown percent on a subscription account counts as under the cap; an `api` account qualifies only while under its `monthlyUsd`. If none qualifies, use the account with the earliest `resetsAt`, and raise an alert.

### OMB side: `mise run accounts:sync`

- Runs on `mise run up` and on demand.
- Creates or updates one OMB instance per account (Claude: `claude-accounts` with `configDir` or `environment`; Codex: the matching instance), named `acct-<id>`, hidden from manual pickers where possible.
- For each bot whose `team.yaml` model is `<engine>/<model>`, sets the primary instance to the first eligible account of that engine and `fallback` to the rest in order, same model. Bots keep declaring `claude/<model>` / `codex/<model>`: the engine name, not the account.
- Idempotent; shows a plan first in the same style as `bots:plan`/`bots:apply`.

### Existing setup and other backups (builder-check, my call)

- With no `accounts.yaml`, nothing changes. When it appears, today's default login of each engine becomes an implicit account `<engine>-default` (its current config dir or token), priority 0 unless declared: nobody signs in again.
- Sync owns only `acct-*` instances and their entries in a bot's `fallback`. Fallback entries it did not create (e.g. a Grok or OpenRouter backup) are kept, after the pool's entries.

### Which bots the pool routes (builder-check, my call)

- Routing (a bot's primary instance and its `acct-*` fallback entries) is a separate layer from the bot's definition. Sync and watcher change only those fields, for every bot whose model names a pooled engine, including Chief, framework bots and Biz-managed bots; any other field of those bots stays untouched and protected.
- The first `accounts:sync` shows the plan and needs a person's apply; that apply authorizes the watcher's later reorderings within the declared pool. Busy bots are not interrupted: OMB applies the new primary on their next turn.

### Cap watcher: `fyso-accounts-watch` (Dagu, scheduled every 5 minutes)

- Reads `/api/plan-usage` (reusing the observability cache rule: no fresher than 5 minutes per account).
- When the eligible order changes (an account crosses a cap, resets, signs in/out, a Biz account appears or is withdrawn), re-applies the OMB order. Running turns are not interrupted; the next turn uses the new primary.
- Writes the current order and reason to `.data/accounts/state.json` for the selector and the panel.

### Dagu side: selector

- A framework helper selects the account for a step and runs the engine with that account's environment, so credentials never pass through Dagu outputs or logs.
- `fyso-dev-task` and the other framework workflows use it; `PROVIDER` stays `claude|codex`.
- Each usage row gains `"account":"<id>"` (usage contract stays `v:1`, the field is optional and additive).

### Biz shared accounts

Scope (decided): this work covers the core framework and the `biz` extension. It defines the account payload Biz delivers (`{id, engine, kind, priority, cap, secret}` without the value). Until the Biz server has an accounts screen, an admin publishes each shared account as a managed-setup secret whose value is that JSON with the credential inside; the extension parses it. The Biz server UI/API is a follow-up against the same payload.

- A Biz admin publishes accounts with `engine`, `kind`, `priority` within the shared group, `cap`, and the credential as a managed-setup secret.
- Allowed credentials: Claude long-lived token or API key; Codex API key only.
- `managed-setup.cjs` sync delivers them like other secrets; the project merges them into the pool at `biz.priority`. Freeze or removal withdraws the secret and the next sync/watch drops the account.

### Monitoring

- `observability.cjs`: `engine` becomes the account (`acct-<id>` → `<id>`) for OMB rows and reads `account` from Dagu usage rows; per-account totals and window fill; the subscription alert uses each account's own cap.
- Panel: a list of accounts with origin (local/biz), kind, priority, five-hour/weekly percent, cap, resets, status (active / backup / over cap / signed out), and per-account consumption for the month.

## Left to the builder

- Exact OMB calls to give a Codex account its own `CODEX_HOME` and to set a token through instance `environment` (verify with a spike against 0.1.141).
- How the Dagu selector wraps `harness.run` (step `env` from a non-logged source, or a wrapper command), as long as no credential appears in outputs or logs.
- Confinement: allow-read for `.data/accounts/**` under `FYSO_CONFINE=strict`.
- Panel layout details and i18n strings (es/en).
- Tests for the selection rule (pure function), sync plan/apply idempotence, and observability aggregation.
