# Extensions contract (Phase 7, D17, D30, D31)

An **extension** is a small Copier template, applied on top of a generated project, that adds a tool or service by dropping files into **fixed slots**. Each slot is read by software that already merges several files (mise, process-compose, Caddy, Dagu, Claude Code / OMB). There is no plugin loader. This file is the contract between:

- the **plumbing**: `framework/scripts/`, `Caddyfile`, `mise.toml.jinja`, `framework/extensions/_template/`, the sample fixture and the tests;
- the **panel**: `framework/panel/`.

`<ext>` is the extension id: `^[a-z][a-z0-9-]{1,30}$`. It is the same everywhere below.

## Core versus extension placement

The framework grows primarily in extensibility. Keep the default installation understandable and useful without capabilities for unrelated use cases. This is a product boundary as well as a code boundary.

| Responsibility | Default home |
|---|---|
| Shared runtime, isolation, authentication boundary, generic extension lifecycle and hosting | Core |
| Domain workflows, provider integrations, specialized screens, tools and skills | Opt-in extension |
| One project's content, configuration and business rules | Project-owned files or a project distribution |

Before implementing a capability:

1. Check whether native software and existing extension slots already provide it.
2. Keep use-case behavior in an extension, including its UI, translations, setup, health checks and dependencies.
3. If a slot is missing, document the concrete limitation and add the smallest generic contract needed. Keep feature-name branches, specialized routes and domain-specific schemas out of the host. Avoid speculative plugin abstractions.
4. Verify both the default project without the extension and the installed extension. Uninstalled functionality must not add navigation, setup requirements, credentials, services or failing health checks to the default experience.

An extension should feel integrated once installed: use the shared navigation, language, theme, setup and lifecycle contracts. Modularity must not require the user to understand internal service wiring. Installation and removal must preserve project-owned data according to the documented lifecycle; removal must not silently delete user content.

### Promotion to core

Promote behavior only when all of the following are demonstrated:

- It is an essential shared framework responsibility or a reusable primitive needed by multiple concrete use cases, rather than a convenience for one feature.
- Existing extension contracts cannot meet the requirement cleanly, and a small generic slot has been considered first.
- A PLAN decision or ADR explains ownership, compatibility, default UI and operational cost, alternatives and acceptance checks for projects without the original feature.

Multiple extensions sharing a need justifies evaluating a shared primitive; it does not automatically justify moving their domain functionality into core. Bundling extension source or adding a feature flag does not make specialized behavior a core responsibility. Existing functionality is not migrated automatically under this policy: assess it within explicitly scoped work.

## 1. Lifecycle

| Action | Command | What it runs |
|---|---|---|
| Install | `mise run ext:add <id\|src> [-- copier args]` | A bare id is resolved through the catalogs (§8) and pinned to its latest tag, or to its catalog's followed ref (§8). `copier copy --trust <src> . -d extension_port=<first free>` then `mise trust` on the new conf.d file, regenerate `.mcp.json` and panel config |
| Upgrade | `mise run ext:update [<ext>]` | `copier update --trust --answers-file <f>` for one extension or each `.copier-answers.ext-*.yml`. Copier refuses a dirty tree, so when one upgrade changes files the task stops and asks for a commit before the next |
| List | `mise run ext:list` | id, source, version (`_commit`) from each answers file |
| Search | `mise run ext:search [text]` | catalog entries with their latest tag and install state (§8) |
| Follow a ref | `mise run ext:follow <ref>` | every catalog of `project/marketplaces.yaml` follows the branch or tag `<ref>` (§8); one commit of that file only (`ext: follow <ref>`) |
| Remove | `mise run ext:remove <ext>`, or the panel's Uninstall (`fyso-ext-remove`, §8, D83) | deletes the slot files of §2 and the answers file. Copier has no uninstall. With the stack running, `mise run ext:remove` also runs `process-compose project update`, which stops the extension's processes, and restarts Caddy, which drops its routes (and `web-auth` first when the extension declared login providers); it runs no connection hook |

- Each extension's `copier.yml` sets `_answers_file: .copier-answers.ext-<ext>.yml`. The answers files **are** the list of installed extensions, versioned in git. There is no registry.
- `src` is anything Copier accepts: `gh:org/fyso-ext-foo`, a git URL, or a local path. Pin with `--vcs-ref <tag>`. Copier saves it in the answers file, which `check-paths` scans before every snapshot: a path inside the project is stored relative, and an absolute path outside it is refused by the panel and warned about by `ext:add` (publish the extension to git instead).
- Copier needs a clean git tree for `update`. The tasks fail with Copier's own message; they do not stash.
- Bundled extension templates use Copier recopy from the selected framework version. The panel's detached update worktree installs the archive pinned by its HEAD before rendering the extension. Commit archive pin changes before starting panel updates.

## 2. Slots

An extension writes **only** these paths. It never edits a file that another template owns (`.gitignore`, `mise.toml`, `Caddyfile`, `.mcp.json`, `project/bots/team.yaml`…).

| Slot | Path | Read by |
|---|---|---|
| Tools, env, tasks | `.config/mise/conf.d/ext-<ext>.toml` | mise (verified on 2026.11.2: env and tasks load; the file needs `mise trust`) |
| Processes | `extensions/<ext>/process.yaml` | process-compose: `up.sh` passes one extra `-f` per file (verified: merge works and `depends_on` crosses files) |
| Routes | `extensions/<ext>/Caddyfile` | Caddy: `import {$FYSO_ROOT}/extensions/*/Caddyfile` (verified: an empty glob is valid). Each `http://<app>.{$FYSO_WEB_DOMAIN}` site inherits the panel's web-login rule unless the project declares that app (D58) |
| Browser request authorization | `extensions/<ext>/authorize.caddy` | Caddy imports these directives inside `fyso_login`, after Tinyauth authenticates the request and before browser application handlers run. |
| Managed session (D117) | `extensions/<ext>/session.caddy` | Only when `FYSO_AUTH_MODE=managed`. Caddy imports it inside `fyso_login` for every non-bearer request, **instead of** Tinyauth. A `forward_auth` to the extension that copies `Remote-User Remote-Name Remote-Email Remote-Groups X-Fyso-Session-Public` on 2xx; see [managed session slots](#managed-session-slots-d117). |
| Managed sign-out (D117) | `extensions/<ext>/session-end.caddy` | Only when `FYSO_AUTH_MODE=managed`: the panel's `POST /api/session/logout`, inside a `route` (for example `rewrite` and `import fyso_ext_upstream <id>`). Without one the answer is 204. |
| Browser OAuth return | `GET /extensions/<ext>/oauth/callback` | Caddy routes this navigation to `GET /profile/callback` on the extension's private socket after web authentication and authorization. The extension must validate and consume the OAuth state and bind it to the initiating browser. |
| Browser sign-in page | `GET /extensions/<ext>/sign-in` | Caddy routes this navigation to `GET /profile/sign-in` on the extension's private socket after web authentication and authorization, outside the cross-site `/api/*` guard. A policy that redirects a person to its sign-in page uses this path: Firefox labels the redirect from the panel root `Sec-Fetch-Site: cross-site`. The page must have no side effects and refuse framing. Requires `access-api.json` version 2. |
| Panel permission report | `extensions/<ext>/panel-access.caddy` | A provider serves `GET /api/panel-access` after gateway authentication. HTTP 204 means unmanaged access. HTTP 200 with `{"capabilities":[]}` reports the current principal's effective permissions. The panel uses these for navigation and the gateway still checks protected requests. |
| Remote MCP authorization | `extensions/<ext>/mcp-authorize` | An empty marker enables checks on the extension's private socket. `POST /mcp-access/check` receives `principal`, `method`, and the optional `tool`; only HTTP 204 grants access. A principal may be a project credential, a validated local user, or a delegated credential of the form `fyso-ext-<ext>.<secret>`. For delegated authentication the issuing extension receives the SHA-256 digest with method `authenticate`. Only that extension receives the digest. |
| OAuth provider definitions | `extensions/<ext>/tinyauth.providers.yaml` | Native Tinyauth provider map, loaded only for extensions with a Copier answers file. Project provider IDs take precedence. Missing `${FYSO_AUTH_*}` values leave a provider pending. Project-owned app access rules still apply. |
| Page declarations | `extensions/<ext>/pages/*.yaml` | Generic panel navigation (§9) |
| Public page assets | `extensions/<ext>/panel/**` | Authenticated Caddy static file server (§9) |
| Panel tile | `extensions/<ext>/app.yaml` | `panel-data.cjs` → `apps.json`, with `group: "extension"` |
| Connection hook (optional) | `extensions/<ext>/connect.cjs` (Node) or `connect.sh` (Bash) | `connect.cjs` wins when both exist and is the only form native Windows runs (it has no Bash; a `.sh`-only hook is skipped there with a notice). Runs through `run-ext.sh` (its Node entry under `mise exec` on Windows) after tools, processes and routes are loaded on install/update when running, and on `up`; native process-compose readiness probes gate the hook; missing secrets defer it. A failing hook is reported as a warning and never fails `up`, an install or an update: the change is applied, the hook runs again on the next start, and signing in again (Fyso Biz) is asked for separately. Must be idempotent and preserve unrelated project state |
| Bots hook (optional) | `extensions/<ext>/bots.cjs` | Runs through the same launcher after the project's bots were changed successfully: `mise run bots:apply` (`bots.sh apply`, so restore and a delivered update too), the start's model repair when it replaces one, Bot Architect `apply`, `import` and `team-import`, and the panel's team apply. See [shared bots](#shared-bots-d123). |
| Health check | `extensions/<ext>/doctor.cjs` (Node) or `doctor.sh` (Bash) | `doctor.cjs` wins when both exist and is the only form native Windows runs (as connection hooks). Run through the launcher (`run-ext.sh`, its Node entry under `mise exec` on Windows) by `mise run doctor`, the panel's setup check and after the panel saves the extension's secrets |
| Secret names | `extensions/<ext>/secrets.yaml` | `run-ext.sh`, doctor, panel |
| Setup step (optional) | `extensions/<ext>/setup.yaml` | Panel Setup checklist, `fyso-setup-check` (D51) |
| Instance switcher (optional) | `extensions/<ext>/switcher.yaml` | Panel top bar, one per project (§9, D94) |
| MCP servers | `extensions/<ext>/mcp.json` | merged into `.mcp.json` (§4) |
| Skills | `extensions/<ext>/skills/<name>/SKILL.md` | OMB, when a person enables them on a bot: the panel's bot detail has one toggle per extension skill (D54), or list them in `team.yaml` by hand (not automatic, see §6) |
| Department templates | `extensions/<ext>/teams/<slug>/team.yaml` and `extensions/<ext>/teams/<slug>/skills/**` | `fyso-bot-architect` `OP=team-templates`, listed by the panel's *Add department*; added only when a person chooses one and applies the proposed change (D82, see below) |
| Workflows | `project/workflows/ext-<ext>-*.yaml` | Dagu (flat file; see §6 for subdirectories). Files matching a longer installed id (`ext-<ext>-other-*` when `<ext>-other` is installed) belong to that extension. Native Windows runs steps in PowerShell, with no Bash, and does not expand `${FYSO_ROOT}` in `working_dir`: a workflow that must run there uses `working_dir: ../..` (Dagu resolves it from the workflow file on every system) and starts its programs through the launcher's Node entry, `mise exec -- node framework/scripts/extensions.cjs run <ext> -- node <script>` |
| Ignore rules | `extensions/<ext>/.gitignore` | git (nested ignore files) |
| Runtime data | `.data/ext/<ext>/` | the extension's own process (never committed) |

### `secrets.yaml`

```yaml
# Names only. Values live in secrets.enc.yaml: set them in the panel (§5) or with `mise run secrets`.
- name: SAMPLE_TOKEN
  description: {es: Token de ejemplo, en: Sample token}
  url: https://example.com/settings/tokens   # optional, HTTPS: where the value is obtained (D50)
  required: true
```

### `teams/<slug>/` (D82)

One department template per directory, in OpenMausBot's own team file format: `team.yaml` declares exactly one `teams:` entry, the bots whose `team:` is that department and its rooms, with no `cwd`, machine path, `chief` or `manages`. Skill entries are relative, `skills/<bot-slug>/<skill>/SKILL.md`, and each file lives beside `team.yaml`. Limits: 512 KB and 64 skills ([department templates](team-templates.md)). `extensions.json` lists the slugs as `teams`; `OP=team-templates` lists an invalid template with its error, and it cannot be added. The extension never writes `project/bots/team.yaml`: adding a department is the person's action (`OP=team-import SOURCE=extension:<ext>/<slug>`), which copies the skills to `project/bots/teams/<slug>/` and opens the proposed `team.yaml` as a draft.

### Managed bots (`project/bots/managed.json`)

An extension that keeps departments in sync with an outside source of truth, such as
Fyso Biz (D89), can lock those bots in the project. `framework/scripts/managed-bots.cjs`
`record({root, owner, teamYaml, departments, bots})` digests each named bot's declared
entry from the team file about to be applied. A referenced `file` contributes its
content. The function replaces the owner's record and commits only `managed.json`.
The core then refuses any change that differs from the record. This covers Bot
Architect `update` and `delete`, the panel's team-wide plan and apply, and
`OP=team-import` of a managed department. New bots and the person's own bots remain
editable. The owner changes its bots by recording first and then applying the same
declaration. No request parameter can bypass this check. Without the file, no bot is
managed.

### `app.yaml`

Same shape as `project/apps/*/app.yaml` (panel-contract §1). `url` is required and is usually the extension's route, e.g. `http://sample.localhost:${FYSO_HTTP_PORT}`. `panel-data.cjs` replaces `${VAR}` with values from `FYSO_*` env vars only.

### Ports

The project block (`port_base`…`+8`) is full. Extensions use the **extension block** `port_base + 10` … `port_base + 19`. Each extension asks for its port in its `copier.yml` as the question **`extension_port`**, with a default read from the project's answers (`_external_data`), and writes it as `FYSO_EXT_<EXT>_PORT` in its conf.d file. `ext:add` passes the first port of the block that no installed extension uses as `-d extension_port=…`, so a second extension does not collide with the first (`<EXT>` = id in upper case, `-` → `_`). `doctor` fails when two `FYSO_EXT_*_PORT` values collide or fall outside the extension block.

### Shared bots (D123)

An extension that shows or edits the project's bots in another tool uses
`fyso-bot-architect`: `OP=roster`, `BOT_REVISION`, `ORIGIN` and `ACTOR`
([Bot Architect](bot-architect.md#shared-bots-d123)). It never edits `team.yaml` itself.

It learns of a change through `extensions/<ext>/bots.cjs`:

- **Idempotent.** It takes no arguments and converges on the current bots; a retried
  apply runs it again.
- **Never part of the change.** The change is already made. A failure, or running
  longer than 60 seconds, is a warning (`warnings` in the Bot Architect or panel
  result, a line on stderr for `bots:apply`); it runs again after the next change.
  Empty required secrets defer it with a notice.
- **Bounded.** A hook has 60 seconds; then it gets SIGTERM and, 5 seconds later, its
  process tree is killed (at once on native Windows). The change still succeeds, with a warning.
- **No process gating.** Unlike a connection hook it does not wait for readiness. It
  copes with its own service being down; `connect.cjs` converges it on start.
- **Environment.** As any extension command: `FYSO_*`, its declared secrets, `PATH`,
  `HOME` (not `OPENMAUSBOT_URL`; use `FYSO_OMB_PORT`). Stdout goes to stderr. Bot
  changes made from inside a hook do not run the hooks again.
- **Reading the bots.** It runs inside the `fyso-bot-architect` run, which allows one
  run at a time, so asking Dagu for the roster from a hook deadlocks. Run
  `OP=roster node framework/scripts/bot-architect.cjs` instead.
- **Not run** for edits made in OpenMausBot itself, for changes of skills, appearance,
  connector selections, app access or account routing (not part of the roster), or for a
  hand edit of `team.yaml` or a soul file that nobody applied. `connect.cjs` converges
  those on the next start.
- **Under confinement** (D93) a hook started by a Dagu step is confined like the step:
  it reads and writes the project only, reaches this project's Unix sockets and no
  others, and cannot install tools. Its secrets are read with the project's age key.

## 3. Processes and secrets

Every framework process starts from a cleared environment (Phase 1). Extensions follow the same rule through one wrapper:

```yaml
# extensions/sample/process.yaml
version: "0.5"
processes:
  ext-sample:
    command: framework/scripts/run-ext.sh sample -- bash -c 'exec miniserve --port "$FYSO_EXT_SAMPLE_PORT" extensions/sample/public'
    readiness_probe:
      exec: { command: framework/scripts/run-ext.sh sample -- extensions/sample/doctor.sh }
      timeout_seconds: 10
    availability:
      restart: always
      backoff_seconds: 3
```

**Survive a loaded host.** Give every probe `timeout_seconds` (process-compose defaults to 1 s) and every process `restart: always`. A dependency restart sends SIGTERM, the process exits 0, and `on_failure` would leave it stopped.

**Keep `$VARS` away from process-compose's shell.** process-compose stores the command as written and runs it with `bash -c` and the environment of the last `mise run up`. An extension installed from the panel is loaded with `process-compose project update`, so that environment lacks its port and secrets. Put variables in single quotes after `run-ext.sh` (or in a script started by it), and run readiness probes through `run-ext.sh` too.

`run-ext.sh <ext> -- <cmd…>` loads the project's mise environment (Dagu steps run with a cleared one, so ports and secrets would be missing otherwise). To keep ambient credentials out of extension processes, the wrapper allowlists `PATH`, `HOME`, `SOPS_AGE_KEY_FILE`, `MISE_SOPS_AGE_KEY_FILE`, `FYSO_*` except `FYSO_AUTH_*`, and the names listed in `extensions/<ext>/secrets.yaml`.

Set `SOPS_AGE_KEY_FILE` in mise or in the wrapper's environment when an extension needs SOPS with an age key file at a custom location, for example when running `mise run dist:key` or `mise run dist:publish`. The wrapper also forwards `MISE_SOPS_AGE_KEY_FILE` for tools that use that setting. Raw key material (`SOPS_AGE_KEY` and `MISE_SOPS_AGE_KEY`) and key commands (`SOPS_AGE_KEY_CMD`) are outside the default allowlist.

The wrapper fails with a clear message when a `required: true` secret is empty, so a workflow, a check or a probe never reports work it did not do. An empty required secret never stops the project's start: the extension's processes load `disabled` in process-compose (`extensions.cjs waiting-override`), `mise run up` and `mise run doctor` list it as a warning (`extensions.cjs pending`), and saving the secret starts them (`ext.cjs configured`). Process names must start with `ext-<ext>`.

The wrapper remains the PID tracked by the supervisor. It starts the command in a separate process group and forwards SIGTERM, SIGINT, and SIGHUP to that group so that stops and restarts reach the service. It exits with the child's exit code or re-raises the signal that terminated the child.

## 4. `.mcp.json` is generated

`.mcp.json` stops being a template file. `framework/scripts/mcp-config.cjs` writes it on `up`, `ext:add` and `ext:remove` by merging `mcpServers` from, in order:

1. `framework/mcp.json` (the Dagu server, owned by the template);
2. `project/mcp.json` (owned by the project, optional);
3. `extensions/*/mcp.json`.

A duplicate server name fails, naming both files. `${VAR}` placeholders are kept as they are (Claude Code expands them), with one exception (D55): in a server `url`, `${FYSO_…_PORT}` is replaced with the project's port number when that variable is set. OpenMausBot validates the URL before expanding placeholders and rejects the server for bots with a tool selection. Ports are not secrets; credentials such as `${DAGU_MCP_AUTH}` are never written. `.mcp.json` is in `.gitignore`; its sources are in git.

On native Windows, a stdio server declared by `extensions/<id>/mcp.json` with command `framework/scripts/run-ext.sh` and arguments `<id> -- node <script> ...` uses the same Node launcher under mise as extension connection hooks. This keeps argument boundaries and the extension's environment filter without requiring Bash. The source manifest stays unchanged. Stop and start an existing environment after updating the framework to regenerate the file, then open a new agent session.

## 5. Panel data

`GET /config/extensions.json`, written by `panel-data.cjs config` into `.data/panel/`, served read-only by Caddy like `apps.json`:

```ts
type Extension = {
  id: string
  src: string                 // _src_path from the answers file
  version: string | null      // _commit from the answers file
  apps: string[]              // ids of the apps this extension added to apps.json
  secrets: { name: string; description?: string; description_i18n?: Record<string,string>; required: boolean; set: boolean }[]
  mcpServers: string[]        // server names from its mcp.json
  workflows: string[]         // names of project/workflows/ext-<ext>-*.yaml, without .yaml
  skills: string[]            // folder names under skills/
  pages: {id: string; name: string; name_i18n?: Record<string,string>; icon?: string; url: string}[]
  switcher?: {url: string}    // from switcher.yaml (§9)
}
```

`set` is `true` when the env var is non-empty. **The value is never written** (rule: the panel never shows secret values). Installing, upgrading and uninstalling go through the marketplace workflows (§8), with no agent or model involved; `mise run ext:remove` stays available (§1).

The panel re-reads `project.json`, `apps.json`, `extensions.json` and `skills.json` with the bot roster: every five seconds and on window focus, plus right after a panel install or uninstall. An extension added or removed outside the page (terminal, an agent's `fyso_ext_install`, another tab, or a panel install the person navigated away from) appears without a manual refresh. An unchanged file keeps the shown state, and a failed background read keeps the last good data.

### Guided setup (D50)

Each installed extension with a `secrets.yaml` shows a form in the panel, open by itself while a required value is missing. Secrets with a `url` get a button that opens that page (deep-link the provider's key page). With several secrets, one field takes the block the provider shows (`NAME="value"` lines, optional `export`, quotes and comments; undeclared names are ignored) and the individual fields stay as a fallback. A blank field keeps the current value. `POST /api/extensions/<ext>/secrets` with `{"values": {"NAME": "value"}}` goes through the web-session gateway to the private connector-setup socket (D45), never through Dagu. The adapter accepts only names declared by that installed extension, writes each value with `sops set --value-stdin`, commits only `secrets.enc.yaml` (`extensions: configure <ext>`), and restores the file on any failure. It shares the connector-settings lock and refuses to write while `secrets.enc.yaml` has uncommitted changes.

Then `ext.cjs configured <ext>` reloads the extension: when the stack runs, it restarts the processes in its `process.yaml` (native Windows renders its supervisor's configuration again, where the secrets are, and reloads it) and runs connection hooks; it regenerates panel data and runs the extension's check through its launcher. The reply is `{saved, missing, check: ok|failed|none|unknown}`; doctor output is never returned. Make the check verify the credentials when it can, so the panel can say "saved and verified". Clearing a value stays a terminal task (`mise run secrets`).

### Setup step (D51)

An extension that must be configured before it works adds a step to the panel's **Setup** checklist with `extensions/<ext>/setup.yaml`:

```yaml
title: {es: Conectar Langfuse, en: Connect Langfuse}   # required
description: {es: …, en: …}                           # optional
```

The step shows the description and the guided form above, and counts toward the checklist. Its state comes from `fyso-setup-check` (the panel's "verify" action), not from the panel: **pending** while a required secret is empty, then **failed** or **done** by the extension's check (`doctor.cjs` or `doctor.sh`) run through its launcher (no check: done). Saving the form runs the check again. So a key that does not authenticate never shows as done.

## 6. Known limits (v1)

- **Skills are not enabled automatically.** `team.yaml` belongs to the project. A person enables an extension's skill per bot in the panel's bot detail (D54), or the Bot Architect adds it. The toggle writes the native entry `- file: ${FYSO_ROOT}/extensions/<ext>/skills/<name>/SKILL.md`; for a bot with a tool allow-list it also selects `mcp:<server>:*` for the extension's MCP servers, and removes that selector when switched off. Off keeps the skill entry with `enabled: false`, because OMB's team apply does not uninstall a skill that the file omits. It is available only for bots that run in the project root.
- **Dagu subdirectories:** supported in 2.24.0 when `DAGU_DAG_DISCOVERY_RECURSIVE=true`; discovery is flat by default. Verified against [store.go](https://github.com/dagu-org/dagu/blob/v2.24.0/internal/persis/file/dag/store.go) and `TestRecursiveDiscoverySupportsNestedDAGOperations` / the default root-only test in [store_test.go](https://github.com/dagu-org/dagu/blob/v2.24.0/internal/persis/file/dag/store_test.go). Rechecked on 2.25.2 with a running server (D122). Keep flat prefixed workflow slots in v1.
- **Hot install reaches OpenMausBot on the next start.** OMB keeps the environment it started with: MCP servers and `BOT_*` secrets of an extension installed from the panel reach bots after `mise run up`. Processes, routes, workflows and panel data load right away.
- **Removal keeps data:** `ext:remove` and the panel's Uninstall delete the slots but not data in `.data/ext/<ext>/` or secrets in `secrets.enc.yaml`.

## 7. Test fixture and template

- `framework/extensions/_template/` — Copier template to start a new extension (`copier copy framework/extensions/_template ../fyso-ext-foo`). It produces a repo with every slot of §2 filled with a commented example and a `README.md` authoring guide (slots, rules, test and release), which the extension's `copier.yml` excludes from projects. Generated projects document the `ext:*` tasks in their `README.md` and `AGENTS.md`.
- `tests/fixtures/ext-sample/` — the minimal sample extension (a static file server pinned in its conf.d file, one route, one tile, one doctor, one secret, one MCP entry, one workflow). Tests make a throwaway git repo of it, tag `v1`, install it into a generated project, tag `v2` with a change, and check `ext:update` applies it.

Fixture verification: miniserve `0.35.0` is an exact [GitHub release](https://github.com/svenstaro/miniserve/releases/tag/v0.35.0) supported by the aqua registry. Copier `9.19.1` supports `_external_data`; the real lifecycle test reads the project port through it. During update Copier renders the old template in an empty temporary destination, so port validators tolerate absent external project answers there; doctor enforces the installed port range. Extension authoring README files must be excluded from output to preserve project-owned files.

process-compose `1.124.0` accepts `-f` on startup but rejects it for client commands (`process list`, logs, down). All startup fragments are loaded once; status/logs/down target that same project Unix socket.

## 8. Marketplace (D31)

Discovery only: the answers files remain the list of installed extensions. Rationale and the tools compared (Devbox, app stores, Composio alternatives): [ADR 0002](adr/0002-extension-marketplace.md).

### Catalogs

A catalog is a git repo with `marketplace.yaml` at the root:

```yaml
name: Fyso
extensions:
  - id: netbird                        # ^[a-z][a-z0-9-]{1,30}$, the extension id
    src: gh:fyso-dev/fyso-ext-netbird  # anything Copier and git accept (gh:, URL, path)
    name: {es: NetBird, en: NetBird}   # string or map of languages
    description: {es: Red privada entre hosts, en: Private network between hosts}
    tags: [network]
    homepage: https://netbird.io       # optional
```

`project/marketplaces.yaml` (owned by the project) lists catalog sources in order; without it, the official `gh:fyso-dev/fyso-extensions` is used. The first catalog that lists an id wins. A catalog that cannot be read is reported and the others still load. Private catalogs work with the user's git credentials.

**Versions are tags** of the extension repo (`v1.2.0`, `1.2`), read with `git ls-remote --tags`; the highest version-like tag is `latest`. A catalog never stores versions.

**Following a ref (D114).** An item of `project/marketplaces.yaml` may also be a map:

```yaml
- source: gh:fyso-dev/fyso-extensions
  follow: canary            # a branch or tag of each extension's own repo
```

Then each extension of that catalog installs and updates at the branch or tag `follow` of its repo when the repo has it, and at its latest release when it does not. `ext:add <id>`, `ext:update` and the panel's install and update all resolve it the same way (`marketplace.cjs resolve` prints `src<TAB>ref`), and the installs and updates are committed as usual. `latest` is then the followed ref, `follows` says so, and `update` is true when that ref names another commit than the installed `_commit` (Copier's `git describe`, such as `v1.2.0-3-gabc1234`). The followed branch must not be rewritten, because Copier's update checks out the installed commit. `mise run ext:follow <ref>` writes `follow` into every item (the official catalog when the file is missing), keeping comments, and commits only that file. The desktop app's canary build runs it in each environment it creates (D114). Without `follow`, nothing changes.

### `fyso-ext-catalog` (no params) → output `catalog`

`framework/scripts/marketplace.cjs json`, run by Dagu (it uses the network, so it is not part of `up`):

```ts
type Marketplace = {
  collectedAt: string
  catalogs: { source: string; name: string; follow?: string; error?: string }[]
  extensions: {
    id: string; src: string; catalog: string
    name: string; name_i18n?: Record<string,string>
    description: string; description_i18n?: Record<string,string>
    tags: string[]; homepage?: string
    latest: string | null      // highest version tag; null when the repo has none; the followed ref when `follows` is set
    follows?: string           // the catalog's `follow`, when the repo has that ref
    installed: boolean; version: string | null; update: boolean
    error?: string             // the repo could not be read
  }[]
}
```

The panel takes `installed`/`version`/`update` from `extensions.json` (always current) and only `latest` from this output. For a followed ref, which has no version to compare, it keeps this output's `update` while the installed version is still the one this output read.

### `fyso-ext-install` (params `ID`, `MODE` = `add` | `update`) → output `result`

`node framework/scripts/ext.cjs apply`, run through `mise exec` (Dagu steps start from a cleared environment; `ext.sh apply` hands over to it). `ID` and `MODE` arrive as env vars, never on the command line.

- **add:** `ext:add <id> -- --defaults`, then commit **only** the extension's slots (§2) as `ext: add <id> <version>`. Other uncommitted work, staged or not, is left alone.
  - An extension is installed once its answers file is in `HEAD` (that commit). The desktop app uses the same check. An answers file without it is an **incomplete install**: `add` again resumes it with `copier recopy --vcs-ref :current:` (its recorded version and answers), then commits and activates once. A committed install is refused as already installed.
  - When another Git process holds the index (`Unable to create '…/index.lock': File exists`), `git add` and `git commit` are retried at most 10 times within `FYSO_EXT_GIT_LOCK_WAIT_MS` (15 s). No other Git failure is retried. The lock file is never removed or changed. If the lock is still held after those retries, `apply add` exits with code 3 and reports `incomplete install of <id>`, leaving the rendered files in place for a later resume.
- **update:** a running project always has uncommitted state, and Copier refuses to update a dirty tree. The upgrade runs in a temporary `git worktree` of `HEAD`, is committed there as `ext: update <id> <version>`, and is fast-forwarded into the project. The extension's own files (§2) are the downloaded version's, file for file: the worktree's copies are removed and Copier renders the new version from scratch (`recopy`, with the saved answers), and uncommitted edits to them in the project, staged or not, are discarded before the fast-forward, after being kept in `.data/extension-edits/<ext>/<time>/` (staged and unstaged patches and every untracked file, saved before anything is touched). Local edits there are never merged and never block the update; other uncommitted work stays.
- Then `mise install`, and when the stack runs: `process-compose project update` with every fragment and a Caddy restart (`run-caddy.sh` reads extension ports fresh from mise). The panel tolerates the short gateway restart. Native Windows renders its supervisor's configuration again (`windows-stack.cjs reload`: the core services exactly as they run, the extension processes and the gateway step as rendered now, every private port and token kept), then `project update`, the login and the gateway's configuration step and Caddy; Dagu, running this step, is never restarted.

Output: `{ id, mode, version: string | null, commit: string }`.

### `fyso-ext-remove` (param `ID`) → output `result` (D83)

The panel's Uninstall button on an installed card opens an in-page confirmation, then runs `ext.cjs apply` with `MODE=remove`: the same removal as `ext:remove`, panel and `.mcp.json` regeneration, one commit of **only** that extension's tracked slots (`ext: remove <id> <version>`), then the same activation as an install (`mise install`; with the stack running, `process-compose project update` drops the extension's processes, and web-auth and Caddy restart; native Windows first renders its supervisor's configuration again, keeping the core services as they run, so the Dagu step doing this is never stopped). Data in `.data/ext/<ext>/` and secrets in `secrets.enc.yaml` are kept. Skills of the extension switched on in `project/bots/team.yaml` are not edited; switch them off first. One lifecycle change runs at a time in the panel.

Output: `{ id, mode: "remove", version: string | null, commit: string }` (`version` is the removed one).

## 9. Extension-owned tabs and pages

### Live theme messages (SDK v1, optional)

SDK pages announce `{type: "fyso-panel-theme-ready"}` to their same-origin
parent. The panel checks the exact iframe window and origin, then sends
`{type: "fyso-panel-theme", theme: "light" | "dark"}` on readiness and later
mode changes. SDK `useTheme` validates the parent window, origin and enum before
updating the page class. The iframe's initial theme URL stays stable so editor
state is retained. Plain HTML pages that do not announce readiness keep the
existing theme-query reload behavior. This is additive to SDK v1.



An installed extension may contribute **zero, one or multiple pages**. The framework is a generic host; extension business screens, translations and assets are never imported by the host SPA.

| Slot | Native consumer |
|---|---|
| `extensions/<ext>/pages/<page>.yaml` | `extensions.cjs inventory` → `/config/extensions.json` → generic navigation/router |
| `extensions/<ext>/panel/**` | Caddy's authenticated, read-only static file server, only within the public panel directory |

A declaration reuses app metadata's localized `name`, `icon` and `url` fields:

```yaml
# extensions/example/pages/overview.yaml
name: {es: Mi página, en: My page}
icon: apps
url: /extensions/example/panel/index.html
```

The file stem is its page ID and follows the extension ID naming rule. The entry must be an existing `.html` file strictly below the same extension's `panel/` directory. Invalid paths, private slots and missing entries fail configuration generation. Labels may be strings or language maps. The extension inventory adds `pages: {id, name, name_i18n?, icon?, url, counter?, beside?}[]`; old inventories without this property contribute no pages.

A page icon can be a generic icon name or the path of an existing PNG or WebP in the same extension's `panel/` directory, such as `/extensions/example/panel/icon.png`. The panel displays that image beside the page label in navigation.

The host derives navigation entries from installed registrations and serves `#/extensions/<ext>/<page>`. It embeds the declared page with a standard same-origin iframe, passing `lang`, `theme` and `page` query parameters. Multiple extensions/pages require no core changes. Removing the extension removes its entries on the next configuration reload. Opening an uninstalled page displays a generic unavailable state. Caddy permits GET/HEAD on public page assets; other extension paths return 404. No new backend or plugin evaluator is involved.

### Page counters (panel API 2)

A page may declare a counter. The panel shows it beside the page's entry in the side and bottom navigation, on every screen:

```yaml
# extensions/example/pages/inbox.yaml
name: {es: Pendientes, en: Pending}
icon: checklist
url: /extensions/example/panel/index.html
badge:
  dagu_runs: {status: waiting, labels: [human-request]}
  warn_labels: [blocking=true]   # optional
  attention: true                # optional
```

| Field | Meaning |
|---|---|
| `dagu_runs.status` | The run state to count. Only `waiting` is accepted |
| `dagu_runs.labels` | 1 to 5 labels a run must carry, all of them |
| `warn_labels` | 1 to 5 labels; when a counted run carries all of them, the counter uses the warning color |
| `attention` | `true` adds a notice to the top bar, "<page name>: <count>", linking to the page while the count is above zero. On a phone the bottom menu already carries the count, so only a `topbar` page gets the notice |

The declaration is data. The panel runs the query itself against Dagu's run list through the existing gateway (`/api/dagu/dag-runs?status=7&labels=<first label>`, the remaining labels matched on each run), every 30 seconds while the tab is visible and when the person changes screen, at most 500 runs. No extension code is evaluated by the host, and a counter that cannot be read is not shown. A count is for the project, not for a person: a shared login does not tell the panel who is looking. Labels match `[A-Za-z0-9][A-Za-z0-9_.=-]{0,63}`; anything else fails configuration generation, as an invalid page does.

A page that changes the runs it counts calls the SDK's `refreshBadges()` so the menu does not wait for the next poll. Old inventories without `badge` show no counter.

### Counters from the extension's own API (D125)

A page may instead count something only its extension knows, such as what is waiting for the person signed in:

```yaml
# extensions/example/pages/inbox.yaml
name: {es: Pendientes, en: Pending}
url: /extensions/example/panel/index.html
counter: {api: inbox/state, field: pending, attention: true}   # GET /api/ext/example/inbox/state → {"pending": 3}
```

| Field | Meaning |
|---|---|
| `counter.api` | A path of the extension's own same-origin API (D79), with the same rules as `visible.api` |
| `counter.field` | A top-level field of that JSON answer: a whole number, shown while it is above zero |
| `counter.attention` | Optional. `true` adds the same top bar notice as `badge.attention` |

In the web panel it appears in the same places as `badge`; the Herdr shell shows `badge` only for now. It is read at the same times: every 30 seconds while the tab is visible, when the person changes screen, and when a page calls `refreshBadges()`. A failed request, an answer that takes over 10 seconds, or anything other than a whole number from zero up shows no counter. The request carries the person's own session, so the extension can answer each person differently. Keep that answer cheap: every open panel asks for it.

A page declares `badge` or `counter`; both together, or an invalid `counter`, fail configuration generation. A page that `visible` keeps out of the menus gives no top bar notice, whichever counter it declares. There is no new panel API version: an older framework ignores the field and shows the page without a counter.

### Conditional pages (panel API 5, D95)

A page may be listed in the menus only while its own extension says so, for example a page that needs the project to be connected to a service:

```yaml
# extensions/biz/pages/identity.yaml
name: {es: Identidad, en: Identity}
url: /extensions/biz/panel/identity.html
visible: {api: status, field: connected}   # GET /api/ext/biz/status → {"connected": true}
```

A conditional page can set `topbar: true` to appear as a top bar button while its
visibility endpoint returns true. This placement replaces the page's navigation
entry. Use it for a pending action that opens a page for review.

| Field | Meaning |
|---|---|
| `visible.api` | A path of the extension's own same-origin API (D79), `/api/ext/<ext>/<api>`; nothing else can be named |
| `visible.field` | A top-level field of that JSON answer; the page is listed only while it is exactly `true` |

The panel reads it with the counters' cadence (every 30 seconds while visible, on navigation, and when a page calls `refreshBadges()`). Until the answer is `true`, and on any error, the page stays out of the side and bottom menus; its URL still opens it, so the page keeps its own access checks. Frameworks before API 5 ignore the field and always list the page.

### Pages beside an agent's conversation (D124)

A page may also open as a column next to an agent's conversation (`#/agents/<bot id>`):

```yaml
# extensions/example/pages/notes.yaml
name: {es: Notas, en: Notes}
url: /extensions/example/panel/notes.html
beside: agent
```

`agent` is the only accepted value; anything else fails configuration generation. The inventory
lists it as `pages[].beside`.

- The page keeps its menu entry and its own URL. `beside` adds a button with the page's localized
  name to the agent's header.
- The column follows the same rules as the menu entry: while `visible` is not true, or the person
  may not open the extension's pages, there is neither a button nor a column.
- With several such pages there is one button each and at most one is open. On a wide screen (over
  1100 px) the first one available starts open, and one that becomes visible later does not replace
  it; on a narrow one all start closed, and an open page covers the chat. The browser remembers the
  person's choice for each page.
- On a wide screen the edge between the chat and the column has an arrow that collapses the column. It
  stays at the right of the chat to bring back the last open page.
- Opening or closing the column never reloads the chat. Closing it unloads the page, so a page
  saves its own drafts. Design it for a width of 340 px.
- The page gets the usual `lang`, `theme` and `page` parameters. It is not told which agent is
  open: OpenMausBot does not tell the panel which conversation the person picked.

There is no new panel API version. An older framework ignores the field and shows the page only in
the menus.

### Instance switcher (panel API 3)

When several instances share one login, for example the instances behind a host's hub, an extension can let people jump between their panels from the top bar:

```yaml
# extensions/hub/switcher.yaml
url: https://portal.example.com/environments.json   # or a path on the panel origin
```

The answer is data:

```json
{"items": [{"name": "Auditor", "url": "https://panel.auditor.example.com/"}, {"name": "EMOS", "url": "https://panel.emos.example.com/"}]}
```

| Rule | Detail |
|---|---|
| Declaration | One key, `url`: an http(s) URL without credentials, or a path starting with `/`. Anything else fails configuration generation. Only one installed extension may declare a switcher (`ext check` fails on two) |
| Request | `GET` with `Accept: application/json`, no cache. The session cookie is sent (`credentials: include`) only when the URL is on another origin; that server must answer with `Access-Control-Allow-Origin: <panel origin>` and `Access-Control-Allow-Credentials: true` |
| Items | At most 50; each needs a non-empty `name` and an http(s) `url` (relative URLs resolve against the panel). Others are dropped. The item on the panel's origin is marked as current instance |
| Display | A chevron beside the brand opens the list. Nothing is shown when no extension declares a switcher, the request fails, or the list names no other instance |

Who appears in the list is the list server's decision; the panel does not grant access, and each instance still checks its own login. No extension code runs in the host.

**Inside the Fyso desktop app (D102)** the same menu lists the app's environments instead, with the project name as its button and a "Crear entorno nuevo" entry. The app's panel window exposes `window.fysoDesktop` (`environments()`, `open(id)`, `create()`); the panel validates its answer as it validates a list server's (`src/lib/desktopHost.ts`). An extension's switcher is not shown there. In a browser nothing changes.

### Optional panel SDK

Direct `ext:add` and `ext:update` activate installed tools and reload the running project before connection hooks, just like panel operations. Hooks wait for core services and their own extension processes, with a two-minute timeout.

Static HTML and any frontend stack work without an SDK. Pages that want the existing look and Dagu interactions may import native ES modules from `/assets/extension-sdk.js`, and `/assets/panel.css` for the shared styles. `PANEL_API_VERSION` is `6`; version 2 added page counters and `refreshBadges`, version 3 the instance switcher, version 4 the project identity (D92), version 5 conditional pages (D95), version 6 the gateway snippets `fyso_ext_upstream` and `fyso_ext_forward_auth` for the extension's private API (native Windows, D101), and none removed anything.

The SDK exports `mountExtensionPage(Component, messagesByLanguage)`, React hooks/JSX runtime, `useTranslation`, `useStore`, `botRoster` (live bots plus team-file drafts, as on the Bots screen), `useDaguAction`, `ActionButton`, `ActionStatus`, `External`, `RelTime` and `refreshBadges`. `mountExtensionPage` applies the host's language/theme and initializes the same authenticated project client inside the page. Backend requests use gateway-root URLs, so nested extension pages do not need a base tag and may keep relative asset URLs. The extension owns its resource bundles. A bundler may map `@fyso/panel`, `react` and `react/jsx-runtime` to this single hosted ES module so React is reused rather than bundled again. [fyso-ext-biz](https://github.com/fyso-dev/fyso-ext-biz) is an independently versioned consumer; the extension starter provides a plain HTML example.

This is a rendering boundary, **not a sandbox for hostile code**. Extensions are already trusted Copier templates with executable hooks. Same-origin pages share the gateway's authenticated access; they do not receive decrypted secret values. Use the existing Dagu workflows for process-side integrations, and never pass credentials through URL parameters or browser storage.

The SDK version is also declared in `framework/panel/extension-api.json` (the source of `PANEL_API_VERSION`). Copier extensions may use native `_external_data` to validate this capability before writing files. This makes compatibility explicit without coupling an extension to a framework repository layout or branch.

### Project identity (panel API 4, D92)

SDK pages take the project's saved identity (accent, type and corners from `project.json` `brand`) like the panel. The core only applies the identity; editing it belongs to an extension. The SDK exports `FONTS`, `DEFAULT_ACCENT` and the `Brand`, `Look`, `Font` and `Radius` types, plus `previewLook(look)`, which shows a look on the page and on the panel around it until the next save or call. An editor saves with its own workflow that runs the core CLI `node framework/scripts/brand.cjs operate` (`OP=save`, `SETTINGS_B64` = base64 JSON `{name?, accent?, font?, radius?, icon?, loginBackground?}`; see the [panel contract](panel-contract.md)). The panel picks the saved identity up with its next `project.json` read. [fyso-ext-biz](https://github.com/fyso-dev/fyso-ext-biz) provides the editor, enabled only for a Fyso Biz session.

### Same-origin extension API (D79)

A page that needs fast reads, or an action that does not need a Dagu run, can call its own service through the panel origin instead of a workflow:

| Piece | Value |
|---|---|
| Route | `/api/ext/<id>/<path>` on the panel origin, behind `fyso_login` |
| Upstream | Unix socket `$FYSO_EXT_SOCKET` = `/tmp/fyso-ext-<id>-<FYSO_HTTP_PORT>.sock`, set by `run-ext.sh` when the port is known. Native Windows (no Unix sockets for Node): authenticated loopback, `$FYSO_EXT_LISTEN` = `127.0.0.1:<private port>` and `$FYSO_EXT_TOKEN`, given to the extension's processes by the Windows supervisor; every request except `GET /health` carries `X-Fyso-Ext-Token` (D101) |
| What arrives | `/<path>` with its query string, the session's `Remote-User`/`Remote-Groups`/`Remote-Email`; never cookies or `Authorization` |
| Rules | Same as the panel's own APIs: viewers may not use it, writes need the panel `Origin`; ids follow `^[a-z][a-z0-9-]{1,30}$`; anything else under `/api/ext/` is 404 |

The extension's process creates the socket with mode 0600 and removes a stale one before listening. The short `/tmp` path follows the framework's other sockets because macOS limits socket paths to 104 bytes. When nothing listens, the gateway answers 502, so a page can fall back to its Dagu workflow on an older framework or a stopped process.

An extension's own Caddy files (`authorize.caddy`, its routes) reach the API through the framework's snippets, `import fyso_ext_upstream <id>` and `import fyso_ext_forward_auth <id> <uri> { … }` (panel API 6): the socket on Linux and macOS, the private port with the token on native Windows (`framework/caddy/ext-unix.caddy`, `ext-tcp.caddy`). On native Windows an extension process must be `framework/scripts/run-ext.sh <ext> -- node <script…>` (the supervisor runs the launcher's Node entry); its readiness probe becomes the API's `GET /health`, which must answer 204.

Use it for reads and small, idempotent actions. Keep changes that people review, that need run history or that write to the repository on Dagu workflows. The socket is private to the project user. Trust the identity headers only on this socket, never on a TCP port.

### Herdr view (slot C, D112)

Herdr has no web view, so an extension may ship a native view for one of its pages. The shell host
is generic: it contains no extension-specific code and never branches on an extension id.

```text
extensions/<ext>/herdr/<page>/   a standard Herdr mod folder: mod.json, main.js, locales/, icons/ …
```

declared in the same page file, next to the panel URL:

```yaml
# extensions/<ext>/pages/<page>.yaml
name: Fyso Biz
url: /extensions/<ext>/panel/index.html
herdr: herdr/<page>     # optional; relative to extensions/<ext>/, must hold a mod.json
```

`herdr` must be exactly `herdr/<page>` (the page's own ID) and the folder must contain `mod.json` and
`main.js`; `extensions.cjs` refuses anything else and lists it in the inventory as `pages[].herdr`.
The folder is Herdr's own mod format as-is; there is no Fyso UI schema, and no panel (`panel/**`)
code is reused.

**Install.** The Herdr shell syncs the folder into the Herdr app home as
`mods/fyso-x-<ext>-<page>-<key>/` (`<key>`: the first 12 hex digits of the SHA-256 of the JSON tuple
`[environment id, ext, page]`, so environments that install the same extension keep separate copies and
`sales/ops-board` never shares a folder with `sales-ops/board`; `<ext>-<page>` is only a readable label) whenever it reads the project's
extensions (every 30 s and when the person opens the page), taking the pages the project's inventory
(`extensions.cjs`) accepts, so the lifecycle needs no extra step: `ext:add`, `ext:update` and the
panel's installer all end in the same files. The copy is replaced only when its content differs, and a
`.fyso-extension.json` marker (`{ext, page, version, project}`) records where it came from. When the
extension is removed from the project, the shell removes its copies on the next read. Herdr hot-reloads
mods, so no restart is needed. Pages without `herdr` stay a native stub with *open in the browser*
(or, once Herdr has a web view, a web tab).

**Opening.** The page's sidebar entry opens the mod as a tab of the environment's space with props:

| Prop | Value |
|---|---|
| `ext`, `page` | The extension and page IDs |
| `project` | `{id, name, folder}` of the environment |
| `panelUrl` | The panel URL (for links such as `#/extensions/<ext>/<page>`) |
| `lang` | `es` or `en` |
| `host` | The command prefix of the host CLI (below), ending in the extension ID |

**The only road to the project is the host CLI.** The view runs
`exec(host[0], [...host.slice(1), <op>, ...], { cwd: project.folder })` and reads one JSON line:

| Op | Answer |
|---|---|
| `access` | `{state: "unmanaged"}` (everything allowed), `{state: "signed-in", capabilities, admin, departments, policy}`, or `{state: "signed-out" \| "no-access" \| "unreachable"}` (everything denied: fail closed) |
| `api <METHOD> <path> [bodyFile]` | `{status, json?, text?}` of the gateway's answer |
| `run <dag> <outputKey> [paramsFile] [timeoutSeconds]` | Starts the workflow, waits and answers `{status: "succeeded" \| "failed" \| "timeout" \| "denied" \| "unavailable", id, output?, error?}`; `output` is the parsed value of that Dagu output |

Bodies and workflow parameters (a JSON object) go in a file the view writes under
`<app home>/data/fyso/tmp/`, never in argv; the host reads and deletes it. Every call travels through
the gateway with the person's own session, so the gateway's login and the project's access policy
(`authorize.caddy`) decide it exactly as for the web page. On top of that the host narrows what a view
may name to its own extension: `/api/ext/<ext>/**`; the workflows the project's inventory lists for
the extension (`extensions.cjs` `workflows`, matched exactly, so a longer installed id keeps its own
`ext-<ext>-other-*` files) and the framework's
`fyso-bots-plan` / `fyso-bots-apply`; `GET /api/panel-access`, `GET /api/omb/bots` and
`GET /config/project.json`. Anything else exits with an error. The view never receives the
cookie jar, the extension socket, a token or a decrypted secret.

**The view enforces the same capabilities as the page.** It reads `access` when it opens and every
30 s, hides what it may not see and shows a locked control with the reason for what it may not do
(`action:<ext>:*`, `workflow:<dag>:run`, …); the gateway still refuses the request regardless.
`page:extension:<ext>` is checked by the shell, which hides the entry without it.

Mods are trusted code in Herdr, the same trust level as `connect.cjs` hooks; the host CLI is a
narrowing and a convenience, not a sandbox for hostile code. Mod runtime limits to keep in mind:
no `Array.prototype.at`, no `Intl`.

## 10. HTTPS provider (D62)

An extension that terminates TLS for the project declares it in its conf.d file
(`.config/mise/conf.d/ext-<ext>.toml`):

```toml
[env]
FYSO_WEB_SCHEME = "https"
```

The core then treats `https://<app>.<web_domain>` as the project's addresses
([web-auth.md](web-auth.md#https-through-a-provider-extension-d62)). The provider:

- delivers every `<app>.<web_domain>` name to `127.0.0.1:$FYSO_HTTP_PORT` (directly or
  through its own relay) and keeps the `Host` header;
- serves a certificate browsers and CLI clients trust without configuration;
- tells the person which `web_domain` to set (`copier update -d web_domain=…`), because
  that answer belongs to the project;
- states in its README and its doctor who can reach the addresses (public, peers only,
  groups). That is the provider administrator's decision, not the project's;
- is the only provider of the project. Nothing detects a second one yet.

Features that need HTTPS check the scheme, not a particular extension.

### Managed access compatibility

`framework/panel/access-api.json` version 1 marks projects with the browser
authorization, permission report, and remote MCP authorization slots. Version 2 adds the
browser sign-in page route. Version 3 adds the bearer authorization and native sign-in
slots below. Version 4 adds the authority mode (`FYSO_AUTH_MODE`, `/.well-known/fyso-auth`) and
the managed session slots (D117).
Extensions that enable managed access should require this marker during
installation. Installing a policy extension into an older gateway must not
silently enable a mode that the gateway cannot enforce.

The local `framework/scripts/ext.sh apply add <id> -- -d key=value ...` passes Copier
answers to the panel's install path. The menu bar app uses this path to connect a new
instance to its Biz organization (and, only for an older Biz, to a project). The Dagu workflow does not accept answers.

### Bearer authorization and native sign-in slots (D113)

Decision: [ADR 0008](adr/0008-herdr-remote-environments-ssh.md). A managed-access extension may
ship two files; `framework/panel/access-api.json` version 3 marks gateways that have both, and an
extension that uses them should require that version at install.

- **`extensions/<ext>/bearer.caddy`.** In `fyso_login`, a request whose `Authorization` matches
  `^Bearer [A-Za-z0-9._~+/=-]+$` is decided by this file instead of the web login (Tinyauth). The
  gateway strips spoofed `Remote-*`, `X-Auth-Request-*`, `X-Original-*` and `X-Forwarded-*`
  headers first. The file is a `forward_auth` to the extension (`import fyso_ext_forward_auth
  <id> <uri> { copy_headers Remote-User Remote-Name Remote-Email Remote-Groups }`); a 2xx answer
  must carry those identity headers, any other status refuses the request. A request that ends
  without `Remote-User` is answered 401, so without the file every bearer request fails closed.
  `extensions/*/authorize.caddy` and `panel-access.caddy` run unchanged and still see the
  `Authorization` header (so the extension can bind its check to the token); it is removed after
  them, before the request reaches any app. The token is opaque to the core: the extension issues it, binds it to this
  environment and verifies it. `/mcp` keeps its own route.
- **`extensions/<ext>/native-sign-in.caddy`.** Imported at panel-site level, outside `fyso_login`
  and before the panel's `handle` blocks. The extension writes its own `route @matcher { ... }`
  blocks for its public native paths: `GET /.well-known/fyso-native-sign-in` (discovery), and the
  token and logout paths the discovery names. Discovery is a JSON document (`version`, `issuer`,
  `authorization_endpoint`, `client_id`, `scope`, `token_path`, `logout_path`, and optionally
  `organization`, which a client adds to the authorization request) that a native client such as the
  Herdr shell uses to sign the person in with PKCE and a loopback redirect. Without the file the
  discovery path answers 404, which the client reads as "no native sign-in".

### Managed session slots (D117)

Decision: [web authentication](web-auth.md#one-authority-per-environment-d117). An extension that
manages access for an environment:

- sets `FYSO_AUTH_MODE = "managed"` in `.config/mise/conf.d/ext-<ext>.toml`, only when it is
  configured to manage access (for Biz, an organization), and requires `access-api.json`
  version 4 at install;
- ships `session.caddy`, for example
  `import fyso_ext_forward_auth <id> /session/check { copy_headers Remote-User Remote-Name Remote-Email Remote-Groups X-Fyso-Session-Public }`.
  The gateway has already stripped forged `Remote-*`, `X-Fyso-Session-*` and forwarding headers
  and the client's `Authorization`; `forward_auth` sends the original method and URI. Answer 2xx
  with `Remote-User` (a stable subject that is the same for the browser session and the bearer
  token of the same person) for a signed-in person allowed into this environment. For anyone
  else answer what the client should see: a redirect to `/extensions/<id>/sign-in` for a page,
  a 401/403 JSON state for an API (sign-in required, denied, unavailable, consent expired, other
  subject). A request that ends without `Remote-User` is answered 401 by the gateway.
  The gateway passes these answers through unchanged, so they are never empty: a page the person
  cannot open (access denied, the provider did not answer, the access check failed, including
  starting the sign-in itself) shows that state with its recovery action, "Try again" when the
  provider was unavailable and "Sign in again" (to `/extensions/<id>/sign-in`) when access was
  denied or expired. The same applies to `authorize.caddy` and `panel-access.caddy`.
- may answer 2xx with `X-Fyso-Session-Public: <id>` and no `Remote-User` for its own sign-in
  routes (status, hand-off, claim, callback, sign-in page). The gateway honours it only on the
  panel host, for `/api/ext/<id>/…` and `/extensions/<id>/…` paths without `..` or `//`;
  `authorize.caddy` still runs after it.
- sets its session cookie for the environment's domain (`Domain=<web_domain>`, or a host-only
  `__Host-` cookie only if OpenMausBot and the other apps are not meant to open), never the web
  login's name, and strips it in `authorize.caddy` before any app;
- ships `session-end.caddy` to end that session on `POST /api/session/logout`.

`bearer.caddy`, `authorize.caddy`, `panel-access.caddy`, `native-sign-in.caddy` and
`mcp-authorize` keep their contracts in both modes. In local mode the two session files are not
read.

### Proposed policy capability slot

Status: proposal, not implemented. A policy extension such as Fyso Biz can report a
person's framework freedom as capability strings through the panel permission report
and remote MCP authorization slots above. Those slots already carry any string. The
core enforces only the capabilities it understands today, so the table lists what a
generic capability gate would need. Following "grow extensibility before
functionality", the core would add one generic contract, not Biz-specific flags: a
capability check that a core action calls before it runs, answered by the same
provider. Each row is a core action that would call it.

| Capability (provider-defined strings) | Core action that needs a hook | Today |
| --- | --- | --- |
| `framework:shell`, `framework:shell:ask` | Shell and command execution by an agent or the panel, including confirmation when `:ask` | Not gated; the sandbox ([confinement](confinement.md)) is the only limit |
| `framework:publish` | Publishing a running panel through the managed relay ([ADR 0004](adr/0004-biz-publication-relay.md)) | Not gated by policy |
| `framework:ai:standard`, `framework:ai:high` | Engine and model choice for bots and Bot Architect | Not gated |
| `framework:extensions:catalog`, `framework:extensions:any` | `ext.sh apply add` and the panel's Extensions install, catalog versus any source | Not gated by policy |
| `framework:mcp_servers:catalog`, `framework:mcp_servers:any` | Adding project MCP servers (`project/mcp.json`) and panel-created connectors | Not gated by policy |
| `framework:bots:create` | Bot Architect `create` | Existing managed-bot lock only |
| `framework:machine:read`, `framework:machine:write`, `:ask` | File access by agents outside `project/` | Sandbox only |

The Herdr shell (D112) reads these strings from the permission report and applies
`framework:machine:read|write` (start, stop, restart, logs) and `framework:shell`
(terminals, coding agents) in its UI, the click being the `:ask` confirmation. That is
display policy for actions that never reach the gateway, not enforcement.

Open decisions before any enforcement: whether the check is a synchronous call to the
provider or a cached permission report, how a `:ask` confirmation reaches the person,
and the fail-closed behavior when the provider is down. Record the decision in the
PLAN decisions log or in an ADR when implementing. Extensions must not present these
levels as enforced until the core hook exists.

## Distribution transport from an extension (Biz)

An extension can drive `mise run dist:*` against Fyso Biz without any new slot: its `.config/mise/conf.d/ext-<id>.toml` sets `FYSO_DIST_BIZ_URL`, `FYSO_DIST_BIZ_ORGANIZATION` (the tenant slug) and `FYSO_DIST_BIZ_TOKEN_CMD` (a command that prints a fresh access token), and the project's `project/distribution.yaml` uses `repo: biz`. Commands: `dist:key`, `dist:plan [biz] [version] --json` (read-only), `dist:add biz [version]`, `dist:update [version]`, `dist:publish`. Details and the plan JSON: [distribution.md](distribution.md) §6-7.
