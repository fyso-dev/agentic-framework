# Fyso panel

The panel SPA (PLAN §9): setup checklist, bots over `project/bots/team.yaml`, and the apps launcher. It has no backend: it reads `/config/*` and drives Dagu workflows through `/api/dagu/*`, as described in `docs/panel-contract.md` of the framework repository.

`dist/` is committed, so a generated project serves it as static files with no Node build step. Caddy serves it at the root of `panel.localhost:<port>`; routing uses the URL hash, so no SPA fallback is needed.

## Develop against a live project

Run the framework checkout's panel against an existing generated project. The
browser loads panel source from this checkout; API requests and login go to the
generated project's live gateway. This gives the panel frontend Vite HMR while
leaving the generated project's committed `dist/` and services in place.

Choose the project once. By default, `make dev` reads
`.data/dev-project/mise.toml`; bind that path to a generated project, or set
`FYSO_PROJECT_DIR` to its root (the directory containing `mise.toml`):

```sh
# From the framework repository root, if the generated project is a sibling.
mkdir -p .data
ln -s ../my-project .data/dev-project
# Or, instead of the symlink:
export FYSO_PROJECT_DIR=../my-project
```

In one terminal, start the existing project from its own directory. In another,
start Vite from the framework repository root:

```sh
mise run up
# From the framework repository root:
make dev
```

The Makefile reads `FYSO_WEB_DOMAIN` and `FYSO_HTTP_PORT` from the selected
project's `mise.toml` and uses them to form `FYSO_PANEL_URL`, the gateway URL.
If the project is elsewhere or those settings cannot be inferred, provide it
explicitly, for example `FYSO_PANEL_URL=http://panel.<domain>:<gateway-port>`.
This is the gateway address, not Vite's port.

Sign in through the project's normal native gateway at
`http://panel.<domain>:<gateway-port>`, then open the same panel hostname on
Vite's port: `http://panel.<domain>:5173/`. The gateway login is shared with
that hostname. Vite checks the gateway session before serving the panel page.
Before sign-in, it shows a stable `Sign in required` page with a link to the
gateway; it does not redirect or reload itself. Sign in at the gateway, then
revisit or reload the Vite URL. `PORT` can select another Vite port; use that
port in the browser URL too.

Vite HMR updates frontend source only. Backend calls are proxied to the
selected project's gateway, so a missing or starting backend can leave the
panel visible while project data requests fail. Start or inspect the project
with `mise run up` and `mise run doctor` from its directory. Pressing Ctrl-C in
the `make dev` terminal stops Vite only; `mise run down` from the project
directory stops its services.

For frontend work without a generated project or gateway, use the explicit
mock demo instead:

```sh
make demo
# http://127.0.0.1:5173/?mock=ready
```

The demo uses in-memory fixtures and does not sign in to or call a project.

## Standalone panel development

From this directory, with the Node version pinned in `mise.toml`:

```sh
npm ci
npm run dev         # http://localhost:8448/?mock
npm run build       # tsc + vite build → dist/ (commit it)
npm run preview     # serves dist/ on port 8449
```

## Mock mode

`?mock` in the URL (or `VITE_MOCK=1` at build or dev time) swaps the HTTP backend for in-memory fixtures that follow the contract, with simulated Dagu runs. Pick a scenario with `?mock=<name>`:

| Scenario | What it shows |
|---|---|
| `ready` (default) | Every step done |
| `failed` | Codex not signed in, two unapplied bot changes |
| `first` | Nothing checked or saved yet |
| `empty` | No bots and no project apps |
| `applyfail` | Like `failed`, but applying the bots fails |

`?lang=es|en` and `?theme=light|dark` override the stored choices (useful for screenshots).

## Layout

- `src/api/` — contract types, the HTTP backend and the mock backend (its own lazy chunk).
- `src/lib/useDaguAction.ts` — one action = one Dagu workflow: `start` when it may overlap, otherwise `enqueue` (D80), then poll.
- `src/components/Action.tsx` — the action component (never · idle · running · ok · failed).
- `src/lib/team.ts` — reads and edits `team.yaml` with the `yaml` Document API (comments kept).
- `src/locales/<lang>.json` — every UI string. Adding a language is adding one file.
