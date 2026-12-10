# Install from the repository

> **On macOS there is also an installer app** (prototype): `installer/macos/build.sh` builds `Fyso Installer.app`, which does every step below in a friendly window. See [installer.md](installer.md).

## Requirements

- Git with a configured author name and email. Project initialization and native configuration snapshots create local commits.
- [mise](https://mise.jdx.dev) on `PATH`. The commands below run Copier 9.19.1, the verified generator version, through the pinned [uv](https://docs.astral.sh/uv/) (`uvx`) with `mise exec`, so uv needs no separate install. Generated projects pin the same uv, used by framework updates, extensions and distributions.
- Read access to `fyso-dev/agentic-framework` over HTTPS. Public repositories (template, catalogs, skills, distributions) are read with plain Git: no GitHub account, GitHub CLI or token. Only a private repository needs Git credentials; GitHub CLI (`gh`) is one way to set them up. Publishing (pull requests) still uses `gh`.
- Claude Code and Codex installed and signed in on the host for their respective subscription-backed bots. The default team uses both providers. Check `claude --version`, `codex --version` and the provider's login before startup; the framework does not create subscription accounts or install these coding CLIs. A signed-in provider can still reject work because of its own quota or model availability.
- An unused block of ten ports. The default is 8400–8409. Each concurrent project needs a different block.

The complete local stack is verified on macOS. Other hosts and remote deployment are not certified by these checks. Docker is not required. The generated project pins Node, Dagu, OpenMausBot, Caddy, process-compose, sops, age, gitleaks, YAML CLI, GitHub CLI and uv through mise; Go and pnpm are installed only if a Mac has to build the web login itself (D87). The panel assets are already built.

## 1. Authenticate (private repositories only) and generate

Skip this while the template repository is public. For a private repository, authenticate Git over HTTPS, for example with GitHub CLI:

```sh
gh auth login
gh auth setup-git
```

Generate a **new project directory**, rather than running services from the template checkout:

```sh
mise exec aqua:astral-sh/uv@0.5.1 -- uvx --from copier==9.19.1 copier copy --trust --vcs-ref=main \
  gh:fyso-dev/agentic-framework my-project
cd my-project
```

`main` contains the reviewed initial delivery. The explicit ref avoids silently selecting an older release. Only trust a template whose repository and revision you have reviewed: Copier can execute template tasks.

Copier asks for the project name, slug, first port and administrator name. With defaults, the login name is `admin` and the panel uses port 8400. For another instance, use an unused multiple of ten such as 8420. The startup script checks the project's ports before starting services.

For repeatable generation without prompts:

```sh
mise exec aqua:astral-sh/uv@0.5.1 -- uvx --from copier==9.19.1 copier copy --trust --defaults --vcs-ref=main \
  --data project_name="My project" --data project_slug=my-project \
  --data port_base=8420 --data admin_user=admin \
  gh:fyso-dev/agentic-framework my-project
```

Run that alternative from the parent directory, not inside a project already generated above. Keep `.copier-answers.yml`: it records the template source, revision and answers required for updates.

## 2. Initialize Git, install and start

Inside the generated project:

```sh
git init -b main
git add .
git commit -m "chore: initialize Fyso project"
mise trust
mise install
mise run setup
mise run up
mise run doctor
```

If Git has no author configured, set `git config user.name` and `git config user.email` for this project before the first commit. `mise install` downloads the pinned native tools with signature verification enabled. `setup` creates an age key if absent, `.sops.yaml` and encrypted `secrets.enc.yaml`; rerunning it preserves existing files and initializes local web users if they are missing. Choose a password of 12–72 bytes or press Enter at the interactive prompt to generate one. Back up the age key securely. Do not commit the private key or plaintext secrets.

For `project_slug=my-project` and `port_base=8400`:

| Service | URL |
|---|---|
| Panel | http://panel.my-project-8400.localhost:8400 |
| Dagu | http://dagu.my-project-8400.localhost:8400 |
| OpenMausBot | http://omb.my-project-8400.localhost:8400 |

All three share the local web session established at `auth.my-project-8400.localhost:8400`. OMB's native gateway session stays server-side; no pairing code is needed. The domain includes the project slug and port block, so cookies cannot leak between projects. Historical `*.localhost:<port>` bookmarks redirect to the canonical URLs. The native login is installed on `mise run up`: the pinned upstream binary on Linux; on macOS the binary bundled in the installer app, or, without it, a build of the pinned source with locked dependencies made once per machine and reused by later projects (D87).

HTTP access is loopback-only. Remote deployment requires the separate HTTPS acceptance in Phase 6. See [web authentication](web-auth.md) for permissions, identity limitations and future providers.

For a Copier-managed project on Unix, run `mise run update [ref]` from the project directory to update the framework. On archive-managed projects, use `mise run framework:update <version> <sha256>`.

For an existing generated project, stop its stack, apply the Copier update, run `mise install` and `mise run setup` to create local users, then start it again and run doctor. The local web login reserves `port_base + 9`. Before restarting, check existing app listeners on that port and move any collision to another configured port or a project-local Unix socket. No user credentials are migrated implicitly from the old shared browser password. Rotate a legacy `admin` technical password through `mise run secrets` before restarting. To add/change a human password use `mise run web-auth:users add <username>` while stopped; it invalidates all web sessions. Grant application permissions separately in `project/auth/tinyauth.yaml`.

## 3. Verify the installation

`mise run doctor` must report all checks passed. Open the panel and confirm:

1. The setup checklist completes; engine authentication failures have actionable status.
2. The live bot list includes MausBot and the project bots. Changes made in native OpenMausBot appear within approximately five seconds. This discovery does not overwrite manual configuration drafts.
3. OpenMausBot and Dagu launch through the authenticated gateway.
4. Observability loads. A new project can have no usage yet; missing monetary information stays unknown. Collection runs every two minutes, with a manual refresh action.

Talk to **Bot Architect** in OpenMausBot to create or edit a bot, or to **Workflow Architect** for a Dagu workflow. Bot Architect uses native preview/apply and snapshots; ordinary bot conversation can consume the host provider's subscription allowance or configured API credit.

## Daily commands

```sh
mise run status
mise run logs omb
mise run logs dagu
mise run doctor
mise run snapshot
mise run down
mise run up
```

Snapshots version native bot definitions, imported skills and memory; **chat history and usage history remain in `.data/`**. Back up `.data/` separately if that history matters. If a generated project has a Git remote, snapshot commits attempt to push to its configured upstream. Add a project remote only when that replication behavior is intended; it must be your project's repository, not this template repository.

## Update an existing generated project

From the panel or Dagu, run the **`fyso-update`** workflow (params `REF`: a template tag, branch or commit, empty for Copier's latest tag; `SRC`: another Copier source for this run only, such as a local clone when the host cannot read this repository). It runs `copier update` in a clean `git worktree` of the project's `HEAD`, so uncommitted runtime state (bot memory) does not block it, commits the result as one `framework: update <from> -> <to>` commit and fast-forwards the project. After the update, `framework/` (in the commit and on disk) equals a clean render of the target revision: local edits to framework files, committed or not, are replaced, and files the target does not ship, committed or untracked, are removed. Git-ignored files there (`node_modules/`, `.DS_Store`, `*.log`) stay. A failed update leaves the checkout unchanged, and running it again against the same target changes nothing. A Copier conflict outside `framework/`, or an uncommitted edit the update would overwrite outside it, stops it before anything is applied. It then installs tools, regenerates `.mcp.json` and panel data, loads new process and route fragments and restarts Caddy. Each framework process records, when it starts, a fingerprint of what it loads (its process-compose block, run script, sourced shared scripts and required modules; `service-state.cjs`). With the stack running, the update restarts the web login, the remote MCP endpoint and the connector service when theirs no longer matches the files on disk, with `framework/` versioned or installed from an archive. A retry finds the same stale processes until they restart. Dagu and OpenMausBot are never restarted by the update, which runs inside them: they are recorded as pending, and the Framework card of the panel restarts them (Caddy after OpenMausBot) outside Dagu; `mise run down && mise run up` clears that state too. Started from the panel, the connector service restarts itself after it has answered. Output: `{from, to, commit, changed, restarted, pending}`.

By hand:

Commit the project's intended changes first and keep a backup. Stop its stack before changing framework files:

```sh
mise run down
uvx --from copier==9.19.1 copier update --trust --vcs-ref=main
# Inspect the diff and resolve any Copier conflicts before continuing.
mise trust
mise install
mise run up
mise run doctor
```

`framework/` is template-owned: `fyso-update` leaves it equal to the target's render, removing files the target does not ship. `project/`, `state/`, `.sops.yaml` and `secrets.enc.yaml` are protected from overwrites; review changes to other generated files. Do not rerun `copy` over an existing project as a substitute for `update`. These commands describe the native Copier update path; comprehensive cross-version template lifecycle acceptance remains Phase 6 work.

## Clone an existing project on another machine

Clone **the generated project's repository**, install mise, and obtain authorized access to its encrypted secrets with the existing age recipient process. Do not expect `setup` with an unrelated new key to decrypt existing secrets. Then:

```sh
mise trust
mise install
mise run up
mise run doctor
```

A fresh `.data/` restores versioned bots and memory from `state/` when available. Chat and usage history require the separate runtime backup. Host CLI logins are local to that machine and must be authenticated there.

## Prepare a project for a client

To hand a configured project to someone else and keep sending improvements (configuration, documents and bot memory, without cloning your repository), publish it as a distribution: [guide-share-project.md](guide-share-project.md).

## Troubleshooting

| Symptom | Check |
|---|---|
| Private repository cannot be cloned | Repository membership and `gh auth status`; configure Git credentials with `gh auth setup-git` |
| Updates or the marketplace cannot read a private GitHub repository from the project | `mise run github:check [gh:owner/repo]`. If the host account has no access, add a read-only `FYSO_GITHUB_TOKEN` with `mise run secrets`, or set `FYSO_GITHUB_AUTH=gh` to use the host's `gh` login. Copier and catalog reads then use the `gh` credential helper for github.com only; the token never appears in arguments, URLs or Git config |
| `mise` or `uvx` not found | Install mise and reopen a shell with it on `PATH`; inside a project, `mise install` provides the pinned uv (`uvx`) |
| SOPS cannot decrypt secrets | The age private key must match an authorized recipient; preserve the existing encrypted file |
| Ports already in use | Choose another block for a new project; do not stop unrelated OMB or Dagu instances |
| A bot cannot answer | `mise run doctor`, `mise run logs omb`, host provider login, quota and model availability |
| OpenMausBot asks for a pairing code | Use `http://omb.localhost:<port_base>` through Caddy, not the direct native port; inspect Caddy logs |
| No observability data yet | Generate a real conversation/run, wait for collection or use refresh; unknown cost is not zero spend |
| Gateway briefly unavailable after restart | Wait for Caddy startup, then rerun `mise run doctor`; inspect `mise run logs caddy` if it persists |

See the [documentation index](README.md) for contracts, phase status and recorded limitations.

## Recorded verification

The [repository installation proof](../artifacts/delivery-evidence/repository-install/README.md) records a real GitHub generation and first startup with all doctor checks passing. Native tools were already cached on the verification host; this does not certify empty-host downloads or remote deployment.

Native bot discovery labels committed project definitions, snapshot-only profiles and OpenMausBot-only bots separately. **Import and version** incorporates an existing native bot into project configuration and creates a local commit without changing its runtime profile. Apply/discard panel drafts and commit/discard pending changes to the project team before importing. A saved definition is not proof that subsequent native edits have been saved.
