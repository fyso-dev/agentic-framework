# Account pool

A project can use several Claude and Codex accounts. You declare them once in
`project/accounts.yaml`, order them by priority and give each a usage cap. The
framework then picks the account for every model call. OpenMausBot (OMB) bots and
Dagu workflow steps never name an account: bots and workflows name an engine
(`claude/<model>`, `PROVIDER=claude|codex`) and the pool does the rest.

Without `project/accounts.yaml` nothing changes: each engine keeps using its single
login, exactly as before. Design background: [account-pool-design.md](account-pool-design.md).

## Declaration: `project/accounts.yaml`

```yaml
version: 1
accounts:
  - id: claude-main            # [a-z][a-z0-9-]{1,30}, stable
    engine: claude             # claude | codex
    kind: subscription         # subscription | api
    priority: 10               # number; lower runs first
    cap: { fiveHour: 90, weekly: 80 }   # percent of the provider-reported window
    credential: login          # own config dir, signed in with `mise run accounts:login claude-main`
  - id: claude-team
    engine: claude
    kind: subscription         # a setup-token token is a subscription, never USD-capped
    priority: 20
    credential: { secret: ACCOUNT_CLAUDE_TEAM_TOKEN }   # key in secrets.enc.yaml
  - id: claude-api
    engine: claude
    kind: api
    priority: 30
    cap: { monthlyUsd: 50 }    # required for api accounts
    credential: { secret: ACCOUNT_CLAUDE_API_KEY }
  - id: codex-main
    engine: codex
    kind: subscription
    priority: 10
    credential: login
  - id: codex-key
    engine: codex
    kind: api
    priority: 20
    cap: { monthlyUsd: 30 }
    credential: { secret: ACCOUNT_CODEX_API_KEY }
biz:
  use: true                    # accept the organization's shared accounts (default true)
  priority: 100                # where they sit in the order (default 100: after local ones)
```

Fields:

| Field | Meaning |
|---|---|
| `id` | Lowercase letters, digits and `-`, starting with a letter, 2 to 31 characters. Unique across local and Biz accounts. |
| `engine` | `claude` or `codex`. |
| `kind` | `subscription` or `api`. |
| `priority` | Any number. Lower is tried first; ties keep file order. |
| `cap` | Optional mapping. `fiveHour` and `weekly` are percents from 0 to 100 of the provider-reported window (omitted = 100). `monthlyUsd` is a positive number. Any other key is an error. |
| `credential` | `login` (the engine's own login in a private directory) or `{secret: NAME}` (a key in `secrets.enc.yaml`). An `api` account must use a secret. |
| `biz.use` | `false` ignores every shared account. Default `true`. |
| `biz.priority` | Base priority of shared accounts. Default `100`. |

An invalid account is dropped with an error and the other accounts still load. Messages
name the account (or the secret) and never echo a value:

- `invalid account id <id>: use /^[a-z][a-z0-9-]{1,30}$/`
- `account <id> engine must be claude or codex` / `kind must be subscription or api`
- `account <id> needs a numeric priority`
- `account <id> cap.<window> must be a percent from 0 to 100`, `cap.monthlyUsd must be a positive number`, `has unknown cap key <key>`
- `api account <id> needs cap.monthlyUsd`, `api account <id> needs a secret credential`
- `account <id> credential must be login or {secret: NAME}`
- `duplicate account id <id>`, `accounts must be a list`
- `account <id>: secret <NAME> is not in secrets.enc.yaml` (the account is skipped by bots and
  workflow steps alike; the next account in the order is used). An empty secrets file counts:
  every local secret account is skipped. A run with no secrets store (monitoring) does not check.

Implicit default accounts: each engine gets `<engine>-default` (`claude-default`,
`codex-default`), a subscription at priority 0 that uses the login already in place.
Nobody has to sign in again, and OMB's own `claude`/`codex` instances keep serving it.
Declare an account with that id to change its priority or cap (use `credential: login`).

## Credentials

| Engine | Credential | `kind` | Shareable through Biz | Cap |
|---|---|---|---|---|
| Claude | CLI login in its own config dir | subscription | no (machine-bound) | provider percent (`fiveHour`, `weekly`) |
| Claude | long-lived token from `claude setup-token` | subscription | yes | provider percent when OMB reports it; see "Known limits" |
| Claude | API key | api | yes | `monthlyUsd` |
| Codex | ChatGPT login (`auth.json`) | subscription | no (the refresh token rotates) | provider percent |
| Codex | API key | api | yes | `monthlyUsd` |

A Claude token spends the subscription of the account that created it, so it is a
`subscription` account and is never capped in USD. An `api` account without
`cap.monthlyUsd` is rejected. Credential values live only in `secrets.enc.yaml` (or the
Biz-delivered secrets file). The only other place a value is written is a 0600 file in a
0700 directory under `${FYSO_DATA}/accounts/<id>/`, where the engine needs one.

## Selection and caps

For an engine, accounts are ordered by priority. The first account wins that is signed
in, not held by OMB's own limit takeover, and under its cap:

- Subscription accounts compare the provider-reported `usedPercent` of each window
  against the cap of that window (`cap.fiveHour`, `cap.weekly`, default 100). An unknown
  percent counts as under the cap.
- An account is signed out when OMB reports its instance as not signed in, or when its plan usage
  lookup fails with a sign-in error. Any other failed lookup (timeout, provider error) leaves the
  account signed in with unknown windows, so an account that was over its cap can be picked again
  until a lookup succeeds, unless OMB's limit takeover holds it. A sign-in error from plan usage
  never signs out a secret account: OMB 0.1.141 cannot read its token there.
- `api` accounts are eligible while the month's cost is below `cap.monthlyUsd`. The month's cost
  is the account's bot turns (OMB's usage ledger) plus its workflow steps (Dagu artifacts
  `accounts/<step>.json`, see "Workflows"), reported amounts first, else list-price estimates.
- The percent is what the provider reports for the account, so it already includes use
  from other machines, people and projects. The framework never counts tokens locally to
  enforce a cap.
- If every account of an engine is over its cap or signed out, the signed-in account with
  the earliest reset is used, and an `allOverCap` alert is raised. A bot is never left
  without a primary.

## OMB side

### Enabling: the first sync needs a person

After writing `project/accounts.yaml`, check the result with `mise run accounts:plan` (dry run,
always available), then run `mise run accounts:sync` yourself once. That run applies the pool
and records `${FYSO_DATA}/accounts/authorized`. Until it exists, the automatic runs (the hook
after `bots:apply`, the one `up` runs through `framework/scripts/bots.sh repair`, and the
watcher) do not touch OMB's instances or bots and print one line:
`accounts: run 'mise run accounts:sync' once to enable`. `accounts:status` says the same.
Those runs still remove leftover credentials (see "Leftover credentials").
Later reorderings by the watcher stay within the declared pool.

### What a sync does

`mise run accounts:sync` (and, once enabled, the hooks after `bots:apply` and `up`, and the
watcher) makes OMB follow the pool:

- One OMB instance per account, created by OMB with a generated id (`claude-<uuid>`,
  `chatgpt-<uuid>`) and displayName `acct-<id>`. The id map is
  `${FYSO_DATA}/accounts/instances.json` (0600). `claude-default` and `codex-default` map
  to OMB's own `claude` and `codex` instances and are never created or deleted.
- A Claude login account uses `${FYSO_DATA}/accounts/<id>` as its config dir. A secret
  account (token or API key) gets a wrapper executable `accounts/<id>/bin/claude`, set as
  the instance's `cli`, that injects the credential from a 0600 file. The wrapper is POSIX
  shell only.
- Routing is a `PATCH /api/bots/:id` per bot whose model is `claude/<model>` or
  `codex/<model>` (Chief, framework and Biz-managed bots included; no other field is
  touched): the primary is the first eligible account and `fallback` holds the rest of the
  pool, same model. OMB allows at most 5 fallback entries. Entries the pool does not own
  (for example a Grok or OpenRouter backup, or the same engine with another model) are
  kept after the pool's, as many as fit; `accounts:plan` names any that would be dropped.
- A busy bot or instance (HTTP 409) is not interrupted: the change is recorded as pending
  and retried on the next run.
- A withdrawn account (removed from the file, or a Biz account withdrawn) first has its
  bots moved off, then its instance, wrapper and credential directory are removed (login
  directories are kept). Nothing is deleted while any bot could not be moved, while the
  file has load errors, or when the secrets file cannot be read.
- Leftover credentials: workflow steps write a credential folder for a secret account even when it
  has no instance (Codex API accounts never get one). Every apply and every watcher run removes
  the folder of a withdrawn account that has no instance, even before the first sync. It asks OMB
  for its instances first: a folder with an `acct-<id>` instance is left to the removal above,
  even if `instances.json` is lost. If OMB does not answer, or the file has load errors,
  everything is kept for a later run.
- `bots:apply` and `up` re-apply the routing, because replaying the team file resets a
  routed bot to the engine's own instance.
- When OMB's plan usage cannot be read (stale data), a sync keeps every bot on the account
  it already uses (only bots on a withdrawn account move) and does not overwrite the last
  good `state.json`.
- Snapshots stay portable: `state/bots/team.yaml` exports `claude/<model>` /
  `codex/<model>`, never `claude-<uuid>/<model>`, and pool-owned fallback entries are left
  out. Machine-specific ids never reach git.

### Removing `accounts.yaml`

Deleting the file withdraws every account on the next sync or watcher run: bots move back to
the engine's own instance (`claude`/`codex`, hand-set fallback entries kept), the `acct-*`
instances are deleted, the credential folders of secret accounts are removed and
`instances.json` becomes empty. From then on every command is a silent no-op again, exactly
as in a project that never had the file. As with any withdrawal, nothing is deleted while a
bot could not be moved (busy); the watcher retries.

### Cap watcher

The workflow `fyso-accounts-watch` (system workflow, every 5 minutes, one run at a time)
runs `accounts-sync.cjs watch` (once the pool is enabled, see above). It always asks for
fresh usage, compares the order with the last one saved in `${FYSO_DATA}/accounts/state.json`
and re-applies the routing when it changed (an account crossed a cap, reset, signed in or
out, or a Biz account appeared or was withdrawn), when a live bot no longer matches the
routing (a hand edit in OMB, a Biz resync), when an account still has no instance (busy or
failed on an earlier sync) or when a withdrawn instance is still there. If
usage or OMB is unreachable it never reorders: stale data
alone changes nothing. Work that could not be done (busy bots, a failed apply) is kept in
`accounts/pending.json` and retried on every run until clean.

## Workflows

Engine steps of `fyso-dev-task` (`agent_claude`, `agent_codex`) run through
`framework/scripts/account-exec.cjs <claude|codex> [--step <id>] -- <command...>`. It picks
the account from the pool and the cached `state.json`, sets only that account's
environment (`CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`,
`CODEX_HOME`...), removes inherited competing credentials and runs the engine. The step
writes `${DAG_RUN_ARTIFACTS_DIR}/accounts/<step>.json` (`{"v":1,"step","account","engine","model"}`,
`model` only when the command has a non-empty `--model`) so monitoring and the `api` caps can
attribute and price its usage. A Codex step run with an empty `MODEL` has no list price, so
its cost stays unknown unless the step also writes `usage/<step>.jsonl` with an amount. Credentials never appear in Dagu logs or outputs:
the output of a secret account is redacted line by line and errors never contain a value.
With no `accounts.yaml` the step runs with the inherited environment and writes no artifact.
Custom workflows can call `account-exec.cjs` the same way. They keep `PROVIDER`
as `claude` or `codex`. Only an empty `--model ""` is dropped from the command; other
arguments pass through unchanged. A Codex step on a pool account (login or API key) runs
with that account's own fresh `CODEX_HOME`, so your personal `~/.codex/config.toml`
(profiles, MCP servers, model defaults) does not apply: pass what the step needs as flags
(`--model`, `--config key=value`).

## Monitoring

When `accounts.yaml` exists, `observability.json` gains (additive, still version 2):
`accounts` (id, engine, kind, origin, priority, status `active|backup|overCap|signedOut|unknown`,
windows, `monthUsd`, `cap`, `resetsAt`), `usage.byAccount`, and alerts that carry an
`account` (`subscription` against the account's own cap, `accountApiBudget`,
`accountsAllOverCap`). See [observability.md](observability.md#account-pool-additive-version-stays-2).
The panel's Consumo screen and Herdr's Consumo page show a Cuentas / Accounts section in routing
order: priority, status, origin and kind pills, percent meters with the cap marked, the
month's USD for `api` accounts and per-account turns and tokens. Engines with no pooled
account keep the plain subscription block. `mise run accounts:status` prints the same in
the terminal. No credential is ever included.

## Biz shared accounts

An organization admin can share backup accounts with every connected project. A project
only uses them when it has its own `project/accounts.yaml` (even one with just `version: 1`);
without the file shared accounts are ignored and nothing changes. Until the
Biz server has an accounts screen, each one is published as a managed-setup secret named
`ACCOUNT_SHARED_<ID>` whose value is JSON:

```json
{"id": "org-claude", "engine": "claude", "kind": "subscription", "priority": 0,
 "cap": {"fiveHour": 85}, "credential": "<token or API key>"}
```

- Allowed credentials: a Claude token (`subscription`), a Claude API key (`api`) and a
  Codex API key (`api`). A Codex ChatGPT login is rejected (`shared codex accounts must be
  API keys`), because its refresh token rotates and breaks when used from two places.
- `api` accounts need `cap.monthlyUsd`. `priority` is an integer from 0 to 999 inside the
  shared group. The project places the group at `biz.priority` (default 100, after local
  accounts), so the effective priority is `biz.priority + priority/1000`.
- `biz.use: false` ignores all shared accounts. A secret that is not valid JSON, has a bad
  id or duplicates an id is skipped with an error that names the secret only.
- On freeze, Biz withdraws the secrets. The next watcher run drops those accounts, moves
  the bots to the next account and removes the instance and credential files.
- Risk: sharing an account with an organization is the configurer's responsibility. The
  framework records the kind of the account and does not enforce provider terms.

## Commands

| Command | What it does |
|---|---|
| `mise run accounts:plan` | Dry run: instances to create, wrappers, bot routing, dropped fallbacks. Writes nothing. |
| `mise run accounts:sync` | Applies the plan to OMB and updates `state.json`. The first run by a person enables the automatic runs (hooks and watcher). |
| `mise run accounts:status` | Order per engine, status, percents and caps, never a secret. |
| `mise run accounts:login <id>` | Signs a `login` account in with its engine's CLI (`claude auth login`, `codex login --device-auth`) in the account's own directory. For a Codex account it then starts OMB's own ChatGPT sign-in and prints the link. |

## Known limits in v1

- Codex API-key accounts serve workflow steps only. OMB 0.1.141 has no instance type that
  runs Codex with an API key, and a Codex instance needs OMB's own ChatGPT sign-in, so
  `accounts:plan` lists them as `skip <id> ... (workflow steps only)` and bots never
  route to them. Codex ChatGPT login accounts work for bots after the OMB sign-in above.
- Windows: secret accounts (wrapper and workflow steps) fall back to the inherited login
  with a note, and the artifact records `<engine>-default`. Login accounts use environment
  variables only.
- Spike pending: whether OMB's `/api/plan-usage` reports the five-hour and weekly windows
  for a Claude account signed in only with a `setup-token` token. If it does not, its
  percent shows as unknown and the account runs until its hard limit, where OMB's own
  takeover moves to the next account (hard-limit takeover only).
- Workflow steps read the last saved usage and never call OMB; a step may use an account
  until the next watcher run notices a cap.
- A secret that is not in `secrets.enc.yaml` is skipped (next account). A secret that is
  listed but cannot be decrypted (sops failure) fails the step instead of trying the next
  account.
- Account instances are not hidden from OMB's manual model pickers.

## Testing

Unit suites (run in CI): `node --test tests/accounts.test.cjs tests/accounts-sync.test.cjs tests/account-exec.test.cjs`.

End to end, locally only (CI has no OpenMausBot, sops or age):

```sh
python3 -m unittest tests.test_accounts_e2e -v
```

It generates a project with the pinned Copier, starts a disposable OpenMausBot on a free
port block with fake `claude` and `codex` CLIs first on PATH, encrypts a token and a Biz
shared account with a throwaway age key, and runs the `accounts:*` tasks and the watcher,
`account-exec.cjs` and the bot export through the project's mise environment: no file,
enabling, cap crossing, stale usage, a workflow step on the selected account, a portable
snapshot and removal. No real provider is called: plan usage comes from fixture files
through `FYSO_ACCOUNTS_PLAN_USAGE_FILE`, a test-only seam in `accounts.cjs` (never set it in
a project). It needs `uvx`, `mise`, `openmausbot`, `sops`, `age-keygen` and the project's
tools already installed (`MISE_AUTO_INSTALL=0`), and skips when one of them is missing.
