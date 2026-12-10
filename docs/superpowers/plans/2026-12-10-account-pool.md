# Account Pool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a Fyso project declare several Claude/Codex accounts with priority and caps (plus organization-wide accounts delivered by Biz), route OMB bots and Dagu steps through them transparently, and show per-account usage in monitoring.

**Architecture:** One pure module (`accounts.cjs`) loads the declaration, merges Biz-delivered accounts, reads provider usage and decides the order. A sync applies that order to OMB (instances `acct-<id>`, bot primary + `fallback`); a scheduled `fyso-accounts-watch` re-applies it when a cap is crossed; `account-exec.cjs` runs Dagu engine commands under the selected account. Observability gains an `account` dimension.

**Tech Stack:** Node 24 CommonJS (`node:test`), bash, Dagu YAML, mise tasks, sops/age, OpenMausBot 0.1.141 HTTP API and `openmausbot team apply`, React panel (`template/framework/panel`).

**Spec:** `docs/account-pool-design.md`.

**Where:** repo `fyso-dev/agentic-framework`, worktree `../agentic-framework.worktrees/account-pool`, branch `feat/account-pool` from `origin/preview`, PR → `preview` (canary path). All framework paths below are relative to that repo (`template/framework/...` is what lands as `framework/...` in a project). `fyso-ext-biz` needs no code change in v1 (Biz accounts travel as ordinary managed-setup secrets; see Task 1).

## Global Constraints

- Credentials never appear in git, Dagu outputs/logs, usage rows, `state.json`, panel data or stdout. Only ids, engine, kind, origin, priority, caps, percents, resets.
- No `accounts.yaml` ⇒ behavior identical to today (every test of existing suites still passes).
- Kinds: `subscription` (CLI login, Claude `setup-token` token, Codex ChatGPT login) and `api` (API key). A Claude token is `subscription`, never USD-capped.
- `api` accounts require `cap.monthlyUsd`; without it they are never selected. Over it, not selected.
- Subscription caps compare against provider `usedPercent` (`fiveHour`, `weekly`); unknown percent = under cap.
- Biz-shared credentials allowed: Claude token, Claude API key, Codex API key. Codex ChatGPT login is rejected for `biz` origin.
- OMB `fallback` holds at most 5 entries.
- Sync owns only `acct-*` instances and their fallback entries; other fallback entries are kept after them.
- No machine-specific paths in tracked files; derive from `FYSO_ROOT`/`FYSO_DATA`.
- Code, comments, docs in English; panel copy through i18n (es default, en).
- Register every new `tests/*.test.cjs` in `.github/workflows/framework-checks.yml`.

## Review Focus

1. Every account of an engine over its cap or signed out → selection returns the earliest `resetsAt` and an `allOverCap` alert; a bot is never left without a primary (test in Task 2).
2. A Biz account withdrawn (freeze) while a bot runs on it → next watch drops it, bot moves to the next account, no orphan `acct-*` primary (test in Task 4).
3. `/api/plan-usage` unreachable or rate limited → last state younger than 5 min is reused, otherwise percents become unknown; the watcher never reorders on missing data alone (test in Task 3).
4. A bot with a hand-set Grok/OpenRouter fallback and more than 5 total entries → pool entries come first, foreign entries fill what is left of the 5, and the plan output names any dropped foreign entry (test in Task 4).
5. A secret value echoing into logs through an error message (sops failure, CLI failure) → redacted (test in Task 5).

---

### Task 1: Declaration loader and Biz merge

**Files:**
- Create: `template/framework/scripts/accounts.cjs`, `tests/accounts.test.cjs`, `docs/account-pool-design.md` (copy of the spec)
- Modify: `.github/workflows/framework-checks.yml` (add test)

**Interfaces:**
- Produces: `load({root, secrets}) -> {accounts: Account[], errors: string[]}` where `Account = {id, engine:'claude'|'codex', kind:'subscription'|'api', origin:'local'|'biz'|'default', priority:number, cap:{fiveHour?:number, weekly?:number, monthlyUsd?:number}, credential:{type:'login'}|{type:'secret', name:string}}`. `secrets` is an injected `name -> value` getter (tests pass a map; runtime uses `project_secret`-equivalent sops decrypt).
- Biz shared accounts: every secret named `ACCOUNT_SHARED_<ID>` whose value is JSON `{"id","engine","kind","priority","cap","credential"}` where `credential` is the token/key string. Loader exposes them with `origin:'biz'`, `credential:{type:'secret', name:'ACCOUNT_SHARED_<ID>'}` (value read only at exec time), effective priority `biz.priority + own priority/1000`.
- Implicit defaults: when the file exists and no account of an engine has `credential: login` pointing at the default dir, add `<engine>-default` (origin `default`, priority 0, login on today's `CLAUDE_CONFIG_DIR`/`CODEX_HOME` or `CLAUDE_CODE_OAUTH_TOKEN`).

- [ ] **Step 1: Write failing tests** — `no file → {accounts:[], errors:[]}`; `parses sample from spec (3 local + biz.priority 100)`; `adds claude-default and codex-default at priority 0`; `rejects api without cap.monthlyUsd (error 'api account <id> needs cap.monthlyUsd')`; `rejects biz codex subscription (error 'shared codex accounts must be API keys')`; `rejects duplicate ids and ids not matching /^[a-z][a-z0-9-]{1,30}$/`; `biz secret with invalid JSON → error naming the secret, never its value`.
- [ ] **Step 2: Run** `node --test tests/accounts.test.cjs` → FAIL (module missing).
- [ ] **Step 3: Implement `load()`** with `require('./which.cjs').yaml()` for parsing.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(accounts): declaration loader with Biz shared accounts`.

### Task 2: Selection rule

**Files:** Modify `template/framework/scripts/accounts.cjs`, `tests/accounts.test.cjs`

**Interfaces:**
- Consumes: `Account[]` (Task 1).
- Produces: `order(accounts, engine, state) -> {ordered: Account[], eligible: Account[], alerts: Alert[]}`; `state = {usage: {[id]: {fiveHour?:{usedPercent:number|null, resetsAt:string|null}, weekly?:…, monthUsd?:number|null, signedIn:boolean, held:boolean}}}`; `Alert = {kind:'overCap'|'allOverCap'|'signedOut', account:string, window?:string}`. `pick(accounts, engine, state) -> Account|null` = `order(...).eligible[0] ?? earliest-reset fallback`.

- [ ] **Step 1: Failing tests** — priority order; `fiveHour 91 with cap 90 → skipped, alert overCap`; `unknown percent → eligible`; `api monthUsd 50 cap 50 → skipped`; `held (OMB limit) → skipped`; `all over cap → pick returns earliest resetsAt + allOverCap` (Review Focus 1); biz accounts sort after local at `biz.priority`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `order`, `pick` as pure functions.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(accounts): priority and cap selection`.

### Task 3: Usage state

**Files:** Modify `accounts.cjs`, `tests/accounts.test.cjs`; reuse `normalizePlanUsage` exported from `template/framework/scripts/observability.cjs`.

**Interfaces:**
- Produces: `async readState({env, accounts, now, get}) -> State` (Task 2 shape) and `writeState(dataDir, state)` → `${FYSO_DATA}/accounts/state.json` `{checkedAt, usage, order:{claude:[ids], codex:[ids]}, alerts}`. `get(path)` is injected (tests use fixtures). Maps OMB instance `acct-<id>` → `<id>`, default instances `claude`/`codex` → `<engine>-default`. `monthUsd` from the OMB ledger `${FYSO_DATA}/omb/usage/<YYYY-MM>.jsonl` summed by `instanceId` (reported or estimated cost, same rules as observability).

- [ ] **Step 1: Failing tests** — fixture plan-usage with two Claude accounts → percents mapped; `state younger than 5 min reused without calling get`; `get throws and state older than 5 min → percents null, no reorder flag` (Review Focus 3); ledger sum per instance.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Spike (manual, record result in `docs/accounts.md`):** with OMB 0.1.141 running, create a Claude account whose environment holds a `setup-token` token and check whether `/api/plan-usage` reports windows for it. Expected either way; the code already treats missing as unknown.
- [ ] **Step 6: Commit** `feat(accounts): provider usage state`.

### Task 4: OMB sync (plan/apply) and mise tasks

**Files:**
- Create: `template/framework/scripts/accounts-sync.cjs`, `tests/accounts-sync.test.cjs`
- Modify: `template/mise.toml.jinja` (tasks `accounts:plan`, `accounts:sync`, `accounts:login`, `accounts:status`), `template/framework/scripts/up.sh` or the existing post-start hook that runs `team-models.cjs runtime` (call `accounts-sync.cjs apply --quiet` after it)

**Interfaces:**
- Consumes: `load`, `order`, `readState`.
- Produces: `routing(bots, accounts, state) -> {changes: [{bot, primary:{instanceId, model}, fallback:[{instanceId, model}], dropped:[{instanceId, model}]}]}` (pure). Instance ensure: `ensureInstances(accounts, omb)` → `POST /api/instances/claude-accounts {displayName:'acct-<id>', configDir}` for login accounts (`${FYSO_DATA}/accounts/<id>`), instance `environment` for secret accounts (exact call settled by the Task 3 spike; codex via the matching instance API). Apply via a partial team file (`version`, `bots:[{name, model:'<instanceId>/<model>', fallback}]`) through `openmausbot team apply`; if the 0.1.141 team file rejects `fallback`, use the bot update API (`PATCH /api/bots/:id`). CLI: `accounts-sync.cjs plan|apply [--quiet]`; `plan` prints one line per bot change and per dropped foreign fallback; exit 0.
- `accounts:login <id>` runs `claude /login` with `CLAUDE_CONFIG_DIR=${FYSO_DATA}/accounts/<id>` or `codex login --device-auth` with `CODEX_HOME=…`.

- [ ] **Step 1: Failing tests** — bots with `claude/<m>` get primary `acct-<first eligible>/<m>` and remaining pool as fallback; codex bots untouched by claude accounts; foreign fallback (`grok/...`) kept after pool, total ≤5, overflow listed in `dropped` (Review Focus 4); a withdrawn Biz account disappears from primary/fallback (Review Focus 2); unchanged input → `changes: []` (idempotent); managed/Chief bots included but only `model`/`fallback` emitted.
- [ ] **Step 2: Run** `node --test tests/accounts-sync.test.cjs` → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Manual check** in a generated test project: `mise run accounts:plan` lists changes; `mise run accounts:sync`; `openmausbot team export` shows the routing; second `accounts:sync` reports no change.
- [ ] **Step 6: Commit** `feat(accounts): apply account routing to OpenMausBot`.

### Task 5: Dagu execution under an account

**Files:**
- Create: `template/framework/scripts/account-exec.cjs`, `tests/account-exec.test.cjs`
- Modify: `template/framework/workflows/dev-task.yaml.jinja` (agent steps), `template/framework/scripts/confine.cjs` (allow-read `${FYSO_DATA}/accounts`), `template/framework/scripts/run-dagu.sh` only if a new passthrough var is needed

**Interfaces:**
- Consumes: `load`, `pick`, `readState` (cached `state.json`).
- Produces: CLI `account-exec.cjs <claude|codex> [--step <id>] -- <command…>`: selects the account, builds the env (`CLAUDE_CONFIG_DIR` | `CLAUDE_CODE_OAUTH_TOKEN` | `ANTHROPIC_API_KEY` | `CODEX_HOME` with an API-key `auth.json` written 0600 under `${FYSO_DATA}/accounts/<id>`), spawns the command with inherited stdio, exits with its code. Writes `${DAG_RUN_ARTIFACTS_DIR}/accounts/<step>.json` = `{"v":1,"step","account","engine"}` when the artifacts dir is set. Errors are printed through `redact()` (exported) that removes any credential value it was given.
- `dev-task.yaml.jinja`: `agent_claude`/`agent_codex` change from `action: harness.run` to `command: node framework/scripts/account-exec.cjs <engine> --step <id> -- claude -p …` / `codex exec …` with the same flags, same `output: AGENT` and `stdout: artifact: agent.txt` (observability's `normalizeHarness` keeps parsing it). The `PROVIDER` comment changes to "claude | codex (through the project's account pool)".

- [ ] **Step 1: Failing tests** — with a fake command printing its env names (not values), `claude` login account → `CLAUDE_CONFIG_DIR` set; token account → `CLAUDE_CODE_OAUTH_TOKEN` set and value absent from stdout/stderr and the artifact; codex api → `auth.json` mode 0600; no `accounts.yaml` → env untouched (today's behavior); `redact` on a sops error containing the value (Review Focus 5); exit code propagates.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; also `node --test tests/confine.test.cjs`, `tests/windows-workflows.test.cjs` still PASS.
- [ ] **Step 5: Commit** `feat(accounts): run workflow engine steps under the selected account`.

### Task 6: Cap watcher workflow

**Files:**
- Create: `template/framework/workflows/accounts-watch.yaml` (`name: fyso-accounts-watch`, `labels: [fyso=system]`, `schedule: "*/5 * * * *"`, `max_active_runs: 1`), test cases in `tests/accounts-sync.test.cjs`
- Modify: `accounts-sync.cjs` (subcommand `watch`)

**Interfaces:**
- Produces: `accounts-sync.cjs watch` = `readState` → `writeState` → if `order` differs from the previous `state.json` (ignoring changes caused only by unknown percents) → `apply --quiet`; prints `accounts: order unchanged` or one line per change. No-op and exit 0 without `accounts.yaml`.

- [ ] **Step 1: Failing tests** — order unchanged → no apply call; account crosses cap → apply called once; data unavailable → no apply.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** subcommand and YAML. **Step 4: Run** → PASS; `node --test tests/check-native-dagu.test.cjs` PASS with the new workflow.
- [ ] **Step 5: Commit** `feat(accounts): scheduled cap watcher`.

### Task 7: Monitoring and panel

**Files:**
- Modify: `template/framework/scripts/observability.cjs`, `tests/observability.test.cjs`, `template/framework/panel/src/api/observability.ts`, the observability page component under `template/framework/panel/src/` that renders subscription windows, `template/framework/panel/src/locales/{es,en}.json`, rebuilt `template/framework/panel/dist/**` if the repo tracks it

**Interfaces:**
- Consumes: `state.json` (Task 3), `accounts/<step>.json` artifacts (Task 5).
- Produces: observability output gains `accounts: [{id, engine, kind, origin, priority, status:'active'|'backup'|'overCap'|'signedOut'|'unknown', fiveHour, weekly, monthUsd, cap, resetsAt}]`; OMB rows map `acct-<id>` → `account:<id>`; harness rows read `account` from the artifact; subscription alert uses each account's own cap (falls back to `settings.subscriptionPercent`); new alert kind `accountApiBudget`.

- [ ] **Step 1: Failing tests** — per-account totals from mixed OMB + harness rows; alert uses account cap 80 over global 95; no accounts file → output identical to today's (snapshot of existing fixture).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** collector + panel table (columns: account, origin, kind, priority, 5 h, weekly, month USD, cap, status, resets) with es/en strings. **Step 4: Run** `node --test tests/observability.test.cjs` and the panel's test/build command → PASS.
- [ ] **Step 5: Commit** `feat(accounts): per-account monitoring`.

### Task 8: Docs, agent guide and release check

**Files:**
- Create: `docs/accounts.md` (declaration reference, credential table, Biz shared accounts as `ACCOUNT_SHARED_<ID>` JSON secrets published through the managed setup, spike result, risk note: sharing accounts is the configurer's responsibility)
- Modify: `template/framework/agent-context.md` (one bullet under Diagnosis/Bots: accounts are routed by the pool; bots and workflows name engines, never accounts; usage rows may carry `account`), `docs/observability.md` (usage contract: optional `account`), `docs/README.md` index

- [ ] **Step 1:** Write docs.
- [ ] **Step 2: Full verification** — `node --test $(ls tests/*.test.cjs)`, `scripts/check-paths.sh`, `git diff --check`; generate a project from the worktree with Copier and run `mise run doctor` in it.
- [ ] **Step 3: Commit** `docs(accounts): account pool guide`.
- [ ] **Step 4:** Push `feat/account-pool` and open PR → `preview` with test results and the spike outcome (only after the user confirms publishing).
