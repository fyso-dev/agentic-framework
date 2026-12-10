# Fyso in Herdr: the agentic shell (D110)

The Herdr app is the shell where a person runs coding agents beside their Fyso environments. Fyso
adds the `fyso` layout and mod, with an environment switcher, a Home tab per space and a status
bar. It reads the desktop app registry and invokes existing project tasks. Herdr and herdr-core stay unmodified; nothing new runs inside
a project.

## Outcome and boundaries

- **Observable outcome:** in the Herdr app, a person sees every Fyso environment of this computer
  with its state and its agents, starts or stops it, opens its panel, and opens a Herdr space in
  its folder with Claude Code, Codex, Pi or a project agent role running with the project's
  environment.
- **Delivery level:** testable beta, macOS and Linux.
- **Placement:** an installer-side integration, like the desktop app and the tray: it spans every
  environment on the computer, so it does not belong to one project's `framework/`. Source in
  `installer/herdr/`. The one project slot it reads, `project/agents/*.md`, is optional and uses
  herdr-core's own template format, not a Fyso schema.
- **Included:** environment list from the desktop registry; state from each stack's
  process-compose socket; start and stop (`mise run up` / `mise run down`); open panel; open or
  focus the environment's space; start an installed agent or a project agent role in it; agent
  status per environment from Herdr's live data; command palette entries; Spanish and English;
  `installer/herdr/install.sh`.
- **Excluded (beta):** Windows and WSL2 environments (listed, not operable); creating
  environments (the desktop app does it); confining agent terminals (they run with the person's
  own access, like a terminal they open themselves); a separate herdr-core session per project
  (proposal 2, a later spike); publishing to herdr.dev/mods (the repository is private).

## How it works

| Need | Existing piece used |
|---|---|
| Which environments exist | The desktop app's registry, `environments.json` in its data folder ([model](../installer/desktop/src/registry/model.ts)) |
| Slug and web addresses | `.copier-answers.yml` and `.data/panel/project.json`. Modern metadata records all origins. Older projects record Dagu and OpenMausBot on the same gateway, so the Dagu origin supplies the legacy panel suffix. Without either record, read the effective `FYSO_WEB_DOMAIN` and `FYSO_WEB_SCHEME` via mise, with Copier defaults for offline fallback. |
| Environment engine | `FYSO_FRAMEWORK_ENGINE` when read from mise, the engine recorded by the panel config writer, or the Copier answer for older generations |
| Declared bots and workflows | `project-map.cjs` where available. Older projects use the YAML tool pinned by mise for the team file and list project workflow files. |
| Running or not | `GET /processes` on `/tmp/fyso-<slug>-<port>.sock` (process-compose), through `curl` |
| Start, stop | `mise run up`, `mise run down` in the project folder |
| Agents and their status | Herdr spaces whose folder is inside the environment; agents report status with OSC 7501 |
| Which agents can start | Herdr's `knownAgents()` (installed ones only) |
| Project agent roles | `project/agents/<role>.md`: herdr-core [template format](https://github.com/herdrdev/herdr-core/blob/main/docs/templates.md) (`command`, `description`, then the role's instructions) |
| Project environment for an agent | `mise exec -- <agent>`: the agent gets the project's tools and variables, as the MCP servers in `.mcp.json` expect |

An agent role starts in a new tab of the environment's space with its command and the role's
instructions as the first message. The command is split on spaces (no shell quoting).

## Isolation and trust

- The mod writes no project files. Lifecycle changes use `mise run up|down`. Daily actions go through the project's gateway with the person's session ([Identity and access](#identity-and-access-d112)).
- Agent terminals live in the person's default herdr-core session and run with their access.
  This amends PLAN §3.1 for the shell only: herdr stays out of every project's runtime, and its
  terminals are grouped by environment folder, not isolated by session.
- Mods are trusted code in Herdr. The mod runs `sh`, `curl`, `mise` and `open`/`xdg-open`, and reads
  files of registered environments only.

## It must feel like an integration, not a terminal (2026-12-06)

The first build established the space and action contracts below. The
[visual redesign](#visual-redesign-on-published-layouts-2026-12-06) updates their placement and browser links.

1. **A `fyso` layout** (personal layout shipped with the mod): the sidebar switches environments
   and lists the chosen one's spaces and agents. The center shows the selected native tab.
2. **Environment = space.** Opening an environment makes or focuses its space, named after the
   environment, in its folder. A newly created space starts the project's engine
   (`FYSO_FRAMEWORK_ENGINE`) under `mise exec`. Home is inserted before its engine tab.
3. **Environment Home:** stack state with each process (process-compose), its logs opened in a tab
   (`mise run logs <process>`), the declared bots and workflows read-only from the project's own
   files, Panel links and `mise run doctor` in a tab. Changes go through existing tasks or the panel,
   as for the platform MCP (agent-surface.md).
4. **Attention:** Dock badge with the number of agents that need the person across environments;
   a notification when a stack goes to failed.
5. **Palette:** Fyso: open environment, start, stop, panel, new agent, doctor.
6. Project agent roles (`project/agents/*.md`) launch from Home.

## The panel's daily actions, native in Herdr (2026-12-06)

**2026-12-08 clarification for local macOS chat:** the conversation must be inside a tab of
Herdr's own space. A separate Fyso Electron window was rejected. The Fyso mod now uses the
private Herdr build's generic `web.open` capability when present, loading the original OMB
web client in a native WKWebView pane. Older Herdr builds retain the native-chat fallback.
The new Herdr application build and real macOS window acceptance are pending.

Herdr 0.1.20 has no web view (mods cannot use HTML; upstream
[herdr-app#1082](https://github.com/herdrdev/herdr-app/issues/1082) is open), so the panel cannot
open inside Herdr. Decision: bring the actions people use every day into Home, through
the same Dagu workflows and read-only sources as the panel and the platform MCP
([panel-contract.md](panel-contract.md), [agent-surface.md](agent-surface.md)). The Panel button
stays for editing bots, extensions, connectors and users. When Herdr ships a web view, Panel opens
in a pane instead.

1. **Setup checklist** (`fyso-setup-check` output, plus the last `fyso-snapshot` run): each step
   ok or pending; an engine that is signed out offers its `fixHint` command in a tab.
2. **Workflows:** the project's own workflows (not `fyso-*` / `ext-*`) with their last run
   status; Run enqueues one without parameters (a workflow with required parameters links to the
   panel), shows it running and its result, and opens its log in a tab.
3. **Bots:** the live roster with each bot's name (not its description) and state; "Conversar"
   opens a native herdr-chat tab on that bot with the project's explicit OpenMausBot port.
4. **Save:** runs `fyso-snapshot` and shows its result.
5. **This month's consumption** from the observability summary, when it exists.

The mod finds credentials and addresses the way the platform MCP does (the project's mise
environment); it never shows a secret value, never stores one, and never edits project files.

The declared list uses bot names, and each project workflow has its own row. The installer
copies only runtime files, leaving generated `jsconfig.json` and `gpui-kit.d.ts` to Herdr.

### Daily action transport

The installer ships [`services.mjs`](../installer/herdr/mods/fyso/services.mjs) alongside the mod.
Herdr's QuickJS subprocess bridge accepts argv, and the project credentials must remain out of
argv. The adapter runs as `mise exec -- node <installed-mod>/services.mjs …` in the selected
project. It reads the credential from the child environment and sends the HTTP header from
there. This also supports existing projects without a framework update. Native API data is
projected down to the fields Home uses. Workflow stdout, process logs and bot replies are filtered before terminal display for
credential values available to the adapter and common credential formats.

| Action | Existing entry point |
|---|---|
| Setup | `GET /dags/fyso-setup-check/dag-runs?limit=1` reads the last check. **Check now** runs that same workflow. Home reads the `check` output of a successful run. Supported login hints open as fixed argv in a tab. |
| Workflow list | Installed `project-map.cjs`, or the pinned YAML reader and regular files in `project/workflows/` on older projects. Reserved `fyso-*` and `ext-*` names are excluded. Files with required parameters or unfamiliar parameter declarations link to the panel. |
| Run and result | `GET /dags/{name}` then `POST /dags/{name}/enqueue` (or `/start` for workflows that allow overlap, per D80). `GET /dags/{name}/dag-runs?limit=1` reads the latest result. `GET /dag-runs/{name}/{id}` follows the submitted run by ID until it finishes. |
| Workflow log | `GET /dag-runs/{name}/{id}` enumerates the steps, then `GET /dag-runs/{name}/{id}/steps/{step}/log?tail=200` displays each step's stdout tail in a tab. Reopen the tab to read a newer tail. |
| Save | `POST /dags/fyso-snapshot/enqueue`. Home uses the same last-run and status requests, then reads `result` from `GET /dag-runs/{name}/{id}/outputs`. |
| Live roster | `GET /api/omb/bots`, the panel's read-only roster route (`action:bots:list`). |
| Bot message fallback | When the installed chat lacks the adapter, the terminal reads one line and passes it via stdin to `openmausbot run --bot <id> - --timeout 30m --on-input exit --on-timeout leave --url <relay> --json --quiet`, where the relay is the helper's loopback forwarder to `omb.<domain>` with the session. This starts a new conversation. A timeout can leave the job running. |
| Consumption | `GET /config/observability.json` (`action:observability:read`); its current UTC month totals. Unknown totals and an absent month have separate labels. |

Setup, like Save, also reads its successful run via `GET /dag-runs/{name}/{id}/outputs`.
Dagu paths in the table are relative to the panel's `/api/dagu` (D112): the gateway adds
Dagu's credential and the Biz policy decides each call. No project credential reaches the
helper; it carries only the person's cookies.

### Role fixture

The [read-only reviewer fixture](../tests/fixtures/herdr/project-reviewer.md) lives in `tests/`
because a sample role is test data and `template/project/` belongs to each generated project.
For the live acceptance check, a tester copies the fixture into the chosen environment's
`project/agents/project-reviewer.md`. Open **Project roles** and select **project-reviewer**.
The project must have Codex available through mise. The initial task should ask for a
README summary and one question for the owner.

## Visual redesign on published layouts (2026-12-06)

User feedback on the first live build: the style is too basic and too many buttons leave Herdr
for the browser. Decision: start from two published Herdr projects instead of drawing our own
look, keeping their licenses and attribution in `installer/herdr/NOTICE`, and no Cockpit or
Workspaces names or branding in the UI.

- **[quaresc/cockpit](https://github.com/quaresc/cockpit)** (MIT), `app/`: the visual language of
  the environment **Home**: greeting/header, metric cards, a "needs you" inbox with actions, side
  lists, the bottom status bar, its spacing, type scale, icons and theme colors.
- **[madtocc/herdr-workspaces](https://github.com/madtocc/herdr-workspaces)** (Apache-2.0),
  `mods/ws-chrome`, `ws-spaces`, `ws-status`: the **environment switcher** at the top of the
  sidebar (each environment with its state and "needs you" count), and the spaces and agents of
  the chosen environment below it.

Target window (`fyso` layout):

1. **Sidebar:** environment switcher on top; below, the chosen environment's spaces with their
   agents and statuses; at the bottom, Start/Stop of the environment.
2. **Home tab per environment** (a mod tab, the first tab of the environment's space): metric
   cards (stack, agents that need you, this month's consumption, last save); Setup checklist with
   correct wording ("Listo"/"Pendiente" per step, not Dagu's run label "Finalizado"); one bot list
   (declared + live state merged) with "Conversar"; project workflows with Run, live status,
   result and log; processes with logs; agent launchers and project roles. It scrolls.
3. **Bottom status bar:** environment, stack state, agents working / needing you, consumption.
4. **Browser links grouped** under "Abrir en el navegador ↗": only Panel (to edit bots,
   extensions, connectors, users). Dagu and OpenMausBot buttons go: what they gave is in Home.

Everything from the previous sections stays: same data sources and actions, no secrets, no
project file edits, es/en.

Option recorded, not in scope: Cockpit's side browser shows a real Chromium window laid over a
Herdr block (macOS only, needs Cockpit installed); it could later show the Panel "inside" Herdr.

## Fyso design on Herdr (2026-12-07)

The approved artboards (Inicio dashboard, component kit, light theme, comfortable and compact
density) are implemented on Herdr's own primitives. Nothing is a web view: every surface is a
GPUI element described by the mod, so the look comes from three files that travel together.

| Piece | File | What it carries |
|---|---|---|
| Theme, dark and light | `installer/herdr/themes/fyso-dark.json`, `fyso-light.json` | Terminal colours (background, foreground, selection, cursor, 16 ANSI) and every panel colour (`colors`). Installed to `themes/`. |
| Layout | `installer/herdr/layouts/fyso.json` | `theme: {light, dark}`, `ui_font: Geist`, `font: Geist Mono`, `titlebar: none` with macOS traffic lights, sidebar 240 px, tab bar 44 px, status bar 28 px, pane frames (radius 10, gap 12, hairline border, violet focus border, 35% veil), `toast: fyso-toast`, option `density`. |
| Mod parts | `installer/herdr/mods/fyso/` | `sidebar-head`, `sidebar`, `tabs`, `status`, `home`, `palette` and `bot-card` (the hover popover). Primitives (button, badge, kbd, card, chip) in `ui.js`. |
| Toast | `installer/herdr/mods/fyso-toast/` | Level icon, title, one body line, action link and close, chosen by the layout. |

**Fonts.** Geist and Geist Mono ship with the Herdr app (OFL); the layout only names them, so
nothing is bundled and no font licence file is needed. Icons are Lucide (ISC), redrawn into
`mods/fyso/icons/*.svg` with `currentColor`; licences in `installer/herdr/LICENSES` and `NOTICE`.

### Theme keys (for any mod, including the chat)

Read them with `theme()` from `herdr`; they are the same names in both appearances.

| Key | Dark | Light | Use |
|---|---|---|---|
| `background` | `#0C0D10` | `#FFFFFF` | Terminal and pane fill |
| `canvas` | `#0C0D10` | `#FFFFFF` | Behind cards and tab content |
| `chrome` | `#111318` | `#FAFAFA` | Sidebar and status bar |
| `surface` | `#16181D` | `#FFFFFF` | Cards, search field, active tab |
| `popover` | `#16181D` | `#FFFFFF` | Dialogs and popups |
| `raised` | `#1C1E24` | `#F4F4F5` | Secondary buttons, kbd, count pills, bar tracks |
| `hover` | `#FFFFFF0A` | `#0000000A` | Row hover |
| `selected` | `#6C5CE71A` | `#6C5CE71A` | Active nav item, chips (violet soft) |
| `border` / `input` | `#FFFFFF0F` / `#FFFFFF14` | `#E4E4E7` / `#D4D4D8` | Card hairline / control and sidebar lines |
| `foreground` / `muted` / `dim` | `#E4E4E7` / `#8E8E96` / `#62646C` | `#09090B` / `#71717A` / `#A1A1AA` | Text |
| `accent`, `accent_foreground` | `#6C5CE7`, `#FFFFFF` | same | Primary action, focus border, progress |
| `solid`, `solid_foreground` | `#E4E4E7`, `#0C0D10` | `#09090B`, `#FFFFFF` | Solid button |
| `working`, `blocked`, `done`, `idle`, `unknown` | `#F59E0B`, `#EF4444`, `#22C55E`, `#8E8E96`, `#62646C` | `#D97706`, `#DC2626`, `#16A34A`, `#71717A`, `#A1A1AA` | Status dots and badges |
| `ansi0`..`ansi15` | `#1C1E24 #F87171 #4ADE80 #FBBF24 #60A5FA #A5B4FC #5FE0CC #E4E4E7` and brighter | darker pairs | Terminal; `ansi1/2/3/4/5` also tone badge text |

### Design to data

The mock used placeholder values; the real UI shows real data or hides the element.

- **Bots:** role line from OMB `title`, else `description`, else "Chief of Staff" for the chief;
  model from `modelSelection.model`; mascot from `mascotBody`, `color` and `mascotFaceColor`,
  drawn by `mascot.js` (the OpenMausBot drawing, Apache-2.0) into
  `mods/fyso/mascots/*.svg`; a bot without a colour gets the neutral silver tone. The roster
  comes from the project's own OpenMausBot (`/api/bots?messages=0` on `FYSO_OMB_PORT`, never the
  default port).
- **Usage:** monthly totals and per-day turns from `.data/panel/observability.json`; zero turns
  shows the empty state, tokens that are unknown show "—".
- **Last save:** local time of the last `fyso-snapshot` run ("Hoy, 13:42", "Ayer, ...", or a date).
- **Workflows:** status and "hace N min/h/d" from Dagu runs; Run only when the workflow has no
  required parameters, otherwise "Configurar en el panel".
- **Processes:** process-compose state, sorted by name. "Reiniciar" appears only when a process
  failed and restarts those (`POST /process/restart/<name>` on the project socket).
- **Agents and roles:** installed programs from Herdr's `knownAgents()` plus project roles, as
  initials chips (CC, OC, Cu).
- **Spaces list:** the project's tabs; chat tabs named `Conversar · <bot>` show that bot's mascot.
- **Hidden when unknown:** the mock's "last turn" line on the bot card (OMB does not report it).

### Interactions

- Nav: **Inicio** selects the home tab; **Bots**, **Flujos**, **Procesos** and **Consumo** select
  it and scroll to the section; **Registros** opens `mise run logs` in a tab.
- Bot row, its **Conversar** button, the palette's "Conversar con…" and the `⌘⇧C` key open the
  chat tab with that bot. Hovering a bot row for about half a second shows its card.
- **Nuevo agente** (header button, `+` in Espacios, `+` in the tab bar, `⌘N`): the palette in
  agent mode; Diagnóstico runs `mise run doctor`.
- **Detener entorno** in the sidebar footer runs `mise run down`; when the stack is stopped the
  same slot is **Iniciar entorno**.
- Search field, status bar "Comandos" and `⌘K` / `⌘⇧P` open the Fyso palette, which lists the
  Fyso commands first and "Todos los comandos de Herdr" (the app palette) last. The bell lists
  the agents that need you.

### Keys

`install.sh` merges these into the `layout:fyso` section of `keys.json` only when the key is free
there, so the global bindings and the other layouts keep theirs: `⌘⇧P` and `⌘K` palette, `⌘⇧C`
chat, `⌘⇧R` run workflow, `⌘N` new agent. While the Fyso layout is shown, `⌘⇧P` and `⌘N` replace
the app palette and "new space" (also reachable from the palette). A person who edits the
section keeps their version. If `keys.json` does not exist the installer leaves it alone.

### Limits of the platform (deviations from the mock)

- No letter-spacing: eyebrow labels are uppercase without tracking.
- No per-element blur and shadows only as presets on floating elements: cards stay flat as the
  system asks; the violet glow on the primary button is not drawn.
- A notification frame is fixed at two lines: the action link shares the body line and its label
  is generic ("Ver"), because `notify` carries no label.
- The activity sparkline in "Turnos este mes" is seven small bars of real per-day turns, shown
  only when there are turns.
- Pane headers are the shipped `pane` mod; its look is Herdr's.
- The mock's hover card is a popup opened at the pointer; it closes when the pointer leaves the row.

### Density

Settings > Look > Density (`comfortable` or `compact`, saved as `layouts.fyso.density`) changes
the row heights of the sidebar lists, bot rows, workflow rows and process rows.

## Identity and access (D112)

Herdr applies the same permissions as the web panel ([ADR 0007](adr/0007-herdr-shell-gateway-session.md)).

| Piece | Where | What it does |
|---|---|---|
| Sign-in logic | `installer/desktop/src/environments/panel-sign-in.ts`, `panel-biz-session.ts`, `src/biz/loopback.ts` | The desktop app's own files (D102, D104). Dependency-free; `install.sh` copies them to `mods/fyso/shared/` (symlinks in the repository) |
| Session helper | `mods/fyso/session.mjs status\|sign-in\|sign-out` | Runs under the project's mise environment. Web login with the stored password (`mise run web-auth:password`, in memory only), then the Biz panel session: claim, else loopback hand-off in the browser (five minutes). Prints one JSON line: state, person, departments, freedom preset, capabilities |
| Gateway client | `mods/fyso/gateway.mjs` | curl with the environment's jar: `$HERDR_APP_HOME/data/fyso/sessions/<environment id>.cookies` (folder 0700, file 0600). No `Origin` header; the browser guard refuses only a foreign one |
| Relay | `gateway.mjs forward`, herdr-chat `--cookie-jar` | Loopback forwarder for programs that only send Bearer (the `openmausbot` CLI): its own random token in, the session cookies out, no `Set-Cookie` back |
| Access | `main.js` | `/api/panel-access` every 30 s and on window focus. 204 unmanaged; 200 with `app:panel` signed in; anything else denies |

States: **checking**, **signed out** (sidebar and main area offer "Iniciar sesión con Fyso
Business"), **waiting for the browser** (cancel ignores the late answer), **no access**,
**revoked** (had access, now none), **expired** (banner, sign in again), **could not check**
(banner, retry), **unmanaged** ("Acceso local · sin restricciones"). Signed in, the sidebar
footer shows the person, their first department and freedom preset; the menu lists every
department and offers "Cambiar de cuenta" and "Cerrar sesión".

| Herdr part | Needs |
|---|---|
| Inicio | `app:panel` |
| Bots nav and card, roster | `page:panel:bots`, `action:bots:list` |
| Flujos nav and card | `action:workflows:list`; run `workflow:<dag>:run`; log `workflow:<dag>:read` |
| Guardar, Comprobar | `workflow:fyso-snapshot:run`, `workflow:fyso-setup-check:run` |
| Puesta a punto card | `page:panel:setup` |
| Uso nav and card | `page:panel:observability` |
| Conversar | `app:omb` (the gateway's `omb.` host) |
| Procesos, Registros, process logs | `framework:machine:read` |
| Start, stop, restart | `framework:machine:write` |
| New agent, roles, doctor, engine fix | `framework:shell` |
| Opening the environment's space | `framework:shell` (Herdr's `space.new` always starts a terminal on the space's machine; without it Home opens as a mod window, with no space, terminal or agent; a viewer opened without it (process or workflow logs, the bot message helper) gets a space whose first and only process is that viewer, never a shell) |

The last three rows follow the freedom policy only when Biz sends one, and `:ask` counts
as granted (the click is the ask). They are UI policy: the shell runs as the OS user, so the
gateway remains the boundary. With the stack stopped the gateway cannot answer; the last
access the window knew applies, and with none only starting the stack is offered.

Live on 2026-12-07 with the managed `skalo` project (gateway `:8520`): the web login
succeeded, `/api/panel-access` answered 200 with no capabilities, and the shell showed the
signed-out state; roster, consumption and runs were refused by the gateway (fail closed).
Member, expired, revoked and waiting states were rendered with a fixture in the installed
copy only (evidence 26 to 29).

Owner run, same day, after one browser approval (evidence 30 to 32): Inicio loaded roster,
setup check, usage, last save and runs through the gateway; `hello` ran through
`/api/dagu/dags/hello/enqueue`; herdr-chat opened MausBot with `--cookie-jar` and loaded its
history, and a one-shot message got its reply through the relay. Every service call also
succeeded with `FYSO_DAGU_PORT`, `FYSO_OMB_PORT` and `OPENMAUSBOT_URL` pointed at a dead
port and no `DAGU_MCP_AUTH`, so none of them uses the direct ports. A restricted member was
not verified live: that needs a Biz policy change in the organization, which is real data.

Two defects found live and fixed: concurrent curl processes rewrote the jar from stale copies
and dropped the Biz cookie (now only sign-in, web login and sign-out write it, under a lock);
a status call cancelled by a mod reload never settled and froze the poll loop (now bounded at 45 s).

## Installation and API boundaries

Run `installer/herdr/install.sh` with Node on PATH and the target `HERDR_APP_HOME`.
Select the `Fyso` layout in Herdr. The six palette commands work while the layout is shown.
The installed guide's **Mods** section declares palette titles as static `mod.json` values and
requires a shown copy listening to `nextCommand()`. The installer derives titles from the locale
files using `LANG`. Install with the same `LANG` as the window and rerun the installer after
changing languages to refresh palette titles. The views read the window's `LANG` when loaded.

Home's Panel pages include the workflow screen (`/#/apps/dagu`) and the declared bot destinations.
The panel router accepts an app ID and has no per-workflow editor route. The installed `herdr.d.ts` documents
that `setBadge` applies to the macOS Dock and other platforms ignore it. Stack failure toasts
are available independently of the Dock badge.

## OpenMausBot chat (D111)

OpenMausBot has no interactive CLI chat. Herdr-chat already provides native chat for Pi,
Claude Code, Codex and Antigravity. The OpenMausBot adapter uses that same UI. OpenCode
has no adapter and remains a terminal agent.

With Node 24, run `npm ci` in a herdr-chat checkout containing the OpenMausBot adapter.
Then install both mods into the designated secondary app home from the framework checkout.

```sh
HERDR_APP_HOME="$HOME/.config/herdr-app-fyso" \
  mise exec node@24 -- installer/herdr/install.sh --with-herdr-chat "$HERDR_CHAT_CHECKOUT"
```

Set `HERDR_CHAT_CHECKOUT` to the checkout folder beforehand. The optional flag runs
herdr-chat's installer with `--no-layout --no-subagents --no-pi-extension`. Select the
Fyso layout in the secondary Herdr window.

Conversar calls Herdr's `tab.new` in the Home tab's owning space with `mod: "chat"`,
the project folder as `cwd`, `provider: "omb"`, and agent args
`["--bot", botId, "--url", "<omb.domain gateway>", "--cookie-jar", "<session jar>", "--mise"]`
(D112; it used the OMB port before). The adapter runs its OpenMausBot commands through
`mise exec --` in that folder, through its loopback relay. When the installed chat lacks the adapter, Fyso shows a
localized hint and opens the one-shot terminal. The tab keeps the localized
`Conversar · <bot>` title. The empty chat, composer and agents sidebar use the
bot's display name. OpenMausBot appears as the provider hint in the empty chat,
and the model chip is hidden.

Verified live on 2026-12-06 in the secondary Herdr window with Test2's MausBot
(OpenMausBot 0.1.141). The chat opened through the same `tab.new` call that
Conversar makes. The button click itself is still pending manual verification.
[Live evidence](../artifacts/delivery-evidence/herdr-shell/README.md#d111--openmausbot-chat)

- [x] Complete two turns in the same chat and see MausBot recall the first turn.
- [x] See the reply stream into the chat before completion.
- [x] Click Stop during a reply and verify `{"outcome":"stopped"}` and that MausBot returns to idle.
- [x] Reopen the chat and verify earlier messages are visible.
- [x] Confirm with `ps` that every observed `openmausbot` process used Test2's explicit `--port 8434`.

## Acceptance checklist

- [ ] `herdr-app check` passes for every mod; `install.sh` installs the mods and the `fyso`
      layout into a given `HERDR_APP_HOME` and a second run updates in place.
- [x] `node --test tests/herdr-mod.test.cjs` passes (20 tests, including Setup, bot merge, metrics,
      switcher, log tabs, native chat and terminal fallback).
- [x] Panel address matches what `mise run up` prints for the same environment (Test2 printed
      `http://panel.localhost:8430`; the first build derived `panel.test2-8430.localhost`).
- [ ] Live, in the secondary window only (`HERDR_APP_HOME=~/.config/herdr-app-fyso`,
      `HC_SESSION=fyso-shell`): the `fyso` layout shows environments with real state and agents.
- [ ] Live: start and stop Test2 from the UI; a stuck "starting" stack can still be stopped.
- [ ] Live: opening an environment gives its named space with the engine running and
      `FYSO_PROJECT` set; the Home mod tab is first and scrolls to the last card.
- [ ] Live: process and workflow logs, Doctor and bot conversations open focused tabs in the owning
      space. The grouped Panel destinations open in the browser.
- [ ] Live: the switcher scopes spaces and agents, and the bottom status bar follows the environment.
- [ ] Live: a project role starts with its instructions as the first message.
- [ ] Live: the Dock badge counts blocked agents; a failed stack notifies.
- [ ] Live: the setup checklist of Test2 shows real step states.
- [ ] Live: a Test2 project workflow runs from the pane and shows its result; its log opens in a tab.
- [ ] Live: the bot roster shows names and states; a conversation with a bot opens in a tab.
- [ ] Live: Save runs `fyso-snapshot` and shows "no changes" or the commit.
- [ ] Consumption shows when the observability summary exists and says so when it does not.
- [ ] No secret value appears in the pane, a tab title, a notification or a log the mod writes.
- [ ] Spanish by default, English when `LANG` is English.
- [x] `scripts/check-paths.sh` and `git diff --check` pass.
- [ ] Screenshots (`herdr-app shot`) in `artifacts/delivery-evidence/herdr-shell/`.

## Status and open items (2026-12-07)

Branch `feat/shell` in this repo, in `herdr-chat` (fork `fyso-dev/herdr-chat`) and in
`fyso-ext-biz`. Not merged to `main`/`preview` by decision of the person. Base here: `fab78c8`
(`main` has moved on: #166–#171 are not merged into this branch).

Verified live in the secondary Herdr window against the `skalo` test project, signed in as owner:

- Fyso design (theme, layout, Inicio, chat, mascots) and the chat on OpenMausBot.
- Everything through the gateway with the person's session (D112): Inicio, a workflow run, the
  chat; the session survived 6 minutes of polling; no direct Dagu or OpenMausBot ports remain.
- Native screens open with real data: Bots, Flujos, Procesos, Registros (process-compose log API),
  Consumo, Puesta a punto, Conectores, Apps. Locked states captured with a member fixture.
- "Que lo arregle Claude" ran end to end through the gateway on a simulated failure.
- Extensiones, extension detail, sidebar extension entries and slot C install.

Open items:

1. **Click tests by the person.** No agent can drive the mouse. Not yet exercised from the UI:
   bot editor plan → review → apply and delete, the secrets form, connector / MCP / skills
   install, extension install / update / remove, process restart, "Que lo arregle" button,
   Detener and the report display, "Ejecutar" and the palette run after its fix.
2. **Restricted member live.** Only a fixture; needs a policy in the real Biz organization.
3. **Biz view on live data.** The Herdr view is in `fyso-ext-biz` branch `feat/shell`. `skalo` has
   no Biz release with `herdr/`, and fyso.biz refused the test project's grant (teams, context,
   work). Deferred by the person.
4. **Herdr's Biz session ended unexpectedly** around a browser logout on the panel. Biz and the
   gateway revoke per cookie; Tinyauth's logout (outside this repo) may end every session of the
   shared web user. To confirm with a live test: sign in in Herdr, log out in the browser.
5. **Panel sign-in lands on the logout page** with a live session (reported by the person). The
   fix that redirects to the panel was not found in any branch of this repo.
6. **Step logs under managed access** are refused for everyone, owner included (no Biz
   capability). Proposed `workflow:<name>:read-logs` in Biz; deferred by the person.
7. **Not seen live:** Conectar tu IA and Skills (screenshots only), Puesta a punto extension steps
   (no extension with `setup.yaml` on `skalo`), the "te necesita" notice in status bar and bell.
8. **Known deviations:** bot editing has no draft / "cambios sin aplicar" / Descartar (it uses
   `fyso-bot-architect` plan → apply); Conectar tu IA client cards need a non-managed project.
9. **Remote environments over SSH (D113)** are implemented for a testable beta and not yet checked live; see their section below.
10. **Tests:** two herdr-chat suite tests are timing-flaky under full load (transport "same
    records", fixtures "steer during sleep 3"); desktop `i18n.test.ts` needs `i18next` installed.

## Current checkpoint

- Updated 2026-12-06 at 17:41 UTC. Branch `feat/framework-shell`, base `fab78c8`.
- Home is a native mod tab bound to its environment and space. Fyso creates it through
  `tab.new` and moves it to index 1 after Herdr reports it. Existing spaces are adopted without
  taking focus. Opening an environment explicitly selects Home. The scroll element occupies the
  tab viewport and its child lays out the full content height.
- Registros and Conversar request a terminal via `tab.new` with the Home tab's owning space ID,
  the environment folder and explicit focus. The mod waits for a newly reported tab with the
  requested title and posts a localized error if it never appears. Workflow logs and bot prompts
  use single-line shell argv and the existing adapter. Process logs still use the project's
  `mise run logs` task and pass through adapter redaction.
- Verified 19 Node tests, JS and shell syntax, path and whitespace checks, a fixture install and
  update in Spanish and English, and redaction of fake stdout and stderr from `mise run logs`.
  The fixture confirmed the layout, attribution and licenses were installed while generated
  editor files were skipped.
- Native check, scrolling, rendering and live actions are pending. The earlier checker required
  launchd or a GUI connection. This pass made no live socket requests or environment lifecycle calls.
  Install in the designated secondary window to run the unchecked live cases.

### Daily actions checkpoint

- Updated at (UTC): 2026-12-06T16:55:10Z. Branch `feat/framework-shell`, base `fab78c8`.
- Implemented the daily actions, display fixes and installer allowlist. Helper tests (14),
  JavaScript syntax checks, path and whitespace checks, and two fixture installations passed.
  The installer produced the Spanish and English palette titles and omitted the generated editor files.
  Stubbed Dagu requests also exercised enqueue, history, status, snapshot output and log redaction.
- Test2 inventory returned MausBot, Workflow Architect, Run Operator, Builder and Bot Architect,
  plus the runnable `hello` workflow with its default parameter. The existing observability summary
  covers 2026-12-01 through 2026-12-06 UTC, collected at 16:12:00.925Z. It reports zero turns
  with unknown input/output token counts and unknown costs.
- Test2 startup blocker: `mise run up` entered `framework/scripts/up.sh` and exited 1 at
  `open '.mcp.json.tmp'` with `EPERM: operation not permitted`. Direct requests to Dagu on
  port 8431 and OpenMausBot on 8434 also failed with `EPERM`. The adapter returned unavailable
  for Dagu last-run/status; start, outputs and log calls exited 1. OpenMausBot `bots` reported
  “cannot reach OpenMausBot” and the one-shot probe exited 5. No live run, snapshot or reply was
  confirmed. CLI help confirmed stdin-based `run` and `chat` returned “unknown command”.
- Test2 ended stopped. Its process-compose socket was absent and `mise run doctor` passed,
  reporting ports 8430–8438 free. Test2 remained Git-clean.
- Native checker and live checklist remain pending. No Herdr window or hc session was used in
  this pass. The earlier checker attempt below produced no usable windowless result in this sandbox.
  Resume with the Test2 startup command in a shell that can write to Test2 and connect to its
  loopback services, then verify the unchecked actions in the designated secondary window.

### Previous checkpoint


- Updated at (UTC): 2026-12-06
- Branch: `feat/framework-shell`
- Verified: Herdr helper tests, desktop project-reader tests, installer update in a temporary
  home in both locales, and the address derived from the actual Test2 and Test3 project
  metadata against the address printed by each installed `up.sh`. The read-only inventory returned
  five declared bots and one project workflow in each generated project. Test2 passed
  `mise run doctor`. Test3 failed Doctor because its declared bots require Claude and Claude
  is signed out.
- The full desktop suite on the shell's Node 26.5.0 failed, including socket listener
  `EPERM` errors and Node internal assertions. The desktop project-reader suite passed all nine
  tests under the pinned Node 24.15.0.
- Native checker: `HERDR_APP_HOME=~/.config/herdr-app-fyso HC_SESSION=fyso-shell herdr-app check installer/herdr/mods/fyso`
  failed to submit the launchd checker with `Operation not permitted (os error 1)`. The fallback
  reported an invalid Apple HIServices connection and produced no check result before the
  10-second bounded retry timed out.
- Secondary installation: `installer/herdr/install.sh` with the secondary app home was denied
  while creating its staging directory. The same operation passed twice in a temporary app home.
- Live checklist: secondary `status`, `do layout.switch` and `shot` could not connect to
  `herdr-app.sock` (`Operation not permitted (os error 1)`). The isolated `hc ls` was also denied
  access to its core start lock. This blocks the layout, palette, lifecycle, named spaces, detail
  focus, log and Doctor tabs, browser deep links, role launch, badge, toast, live locale display
  and screenshots. Test2 and Test3 do not have `project/agents/` fixtures for a live role launch.
- End state: the secondary window was left as found. Neither environment was started.
  The Test2 and Test3 Doctor runs confirmed their port blocks were free.
- Next action: from a session with secondary app-home write and socket access, install and
  switch the `fyso` layout there, then run the pending live items with Test2 and Test3 only.
  Capture the requested screenshots after inspecting them for secrets.
  [Evidence and commands](../artifacts/delivery-evidence/herdr-shell/README.md)

## Native screens (Phase 2A)

Each sidebar entry opens its own screen in the environment's Home tab. A screen is a module in
`installer/herdr/mods/fyso/pages/` registered in `pages/index.js` (`id`, `icon`, `label`, `access`,
`count`, `load`, `render`, optional `modal`, `background`, `nav: false`, `strings`), with its own
strings in `locales/pages/<name>.<lang>.json` and pure logic in `pages/<name>-data.js` (unit-tested).
The selected page is shared state `fyso.page.<environment id>` (`view.navigate`, palette entries
`Fyso: <page>`). Extension pages join the same registry.

| Screen | Access | Data |
|---|---|---|
| Puesta a punto | `page:panel:setup` | `fyso-setup-check` run and outputs, `/config/extensions.json`, extension secrets |
| Bots (list, editor, review and apply) | `page:panel:bots` | `/config/team.yaml`, `/config/bot-versioning.json`, `/api/omb/bots`, `fyso-bots-plan`/`-apply` |
| Flujos | `action:workflows:list` | Dagu through `/api/dagu`, run history and step logs (locked when the policy gives none) |
| Procesos, Registros | `framework:machine:read`; restart `machine:write` | process-compose socket; logs `GET /process/logs/<name>/0/<n>` (verified on v1.124.0), redacted by `services.mjs proc-logs` |
| Consumo | `page:panel:observability` | `/config/observability.json` |
| Conectores, Conectar tu IA, Skills, Apps | `page:panel:connectors`, `app:mcp`, `action:skills:list`, `page:panel:apps` | the panel's own workflows and files |

Shared plumbing: `services.mjs api <METHOD> <path>` (any `/api/*` or `/config/*` request through the
gateway with the person's session; the body travels in a private file under `data/fyso/tmp`,
never argv), `dag.js` (the panel's Dagu client), `view.field` (text inputs: Herdr refuses
`InputState.new`/`ScrollHandle.new` while rendering, so `field` hands back a stand-in and creates the
real state right after the render), `ui.js` `pageHeader`, `tabsRow`, `searchField`, `modal`.
Evidence 40 to 49 in `artifacts/delivery-evidence/herdr-shell/`.

Finding (Phase 2A, live): the step-log route returns 403 for the owner under managed access, so
the live lines of "Que lo arregle" (and the step logs of Flujos) are unavailable; Herdr says so
and shows the report when the run ends. Proposed Biz capability: `workflow:<n>:read-logs`.

## Extensions and the Herdr view slot (Phase 2B, D112)

The shell is generic over extensions; it has no code for any extension by name.

- **Extensiones** (`pages/extensions.js`) lists `/config/extensions.json` with capability chips, ready or
  missing secrets, and the catalog (`fyso-ext-catalog` last output, refreshed by the same workflow),
  with search. Install, update and remove are the panel's workflows `fyso-ext-install` (`ID`,
  `MODE=add|update`), `fyso-ext-remove` (`ID`) and `fyso-update` (`REF`), one change at a time, each
  gated by `workflow:<dag>:run`. "Instalar desde un repo…" validates the source and runs
  `mise run ext:add <src>` in a terminal tab (`framework:shell`), because the workflow installs by catalog id only.
- **Extension detail** (`pages/extension.js`, route `extension/<id>`): pages (native view or browser),
  workflows with last run and *Ejecutar*, secrets by name with a masked per-field form posted to
  `/api/extensions/<id>/secrets` (`action:extension:<id>:configure`), MCP servers, skills, processes
  with logs, apps, department templates and removal behind a confirmation dialog.
- **Sidebar section "EXTENSIONES"**: one entry per declared page the person may see
  (`page:extension:<ext>`), with the page's counter (`badge.dagu_runs`, warning tone from
  `warn_labels`), refreshed every 30 s, and `visible: {api, field}` evaluated through the gateway
  (anything but `true`, including an error, hides it). Pages marked `attention` expose
  `attentionOf()` for the notices.
- **Pages without a Herdr view** open `pages/extpage.js`: an honest stub with *Abrir en el navegador*
  (`#/extensions/<ext>/<page>`) and *Copiar enlace*.
- **Slot C**: an extension ships `extensions/<ext>/herdr/<page>/` and declares `herdr: herdr/<page>`
  in its page file ([contract](extensions-contract.md#herdr-view-slot-c-d112)). `ext-views.mjs`
  copies it to `mods/fyso-x-<ext>-<page>-<key>/` (`<key>`: hash of the tuple environment, extension, page) whenever the shell reads the extensions (content hash
  compare, staging plus rename; copies of removed extensions are deleted only when their marker
  names this environment). The sidebar entry opens it as a tab with props
  `{ext, page, project, panelUrl, lang, host}`; `host` is the command prefix of `ext-host.mjs`, the
  view's only road to the project: `access`, `api`, `run`, all through the gateway with the
  person's session and narrowed to `/api/ext/<ext>/**`, the extension's workflows as the inventory lists them (exact names, not a prefix), the bot plan/apply
  workflows, `/api/panel-access`, `/api/omb/bots` and `/config/project.json`. The view never
  sees cookies, the socket or secrets.
- **Biz** ships its view in its own repo (`extensions/biz/herdr/overview/`); the shell is unchanged for it.

Verified: the unit tests (`tests/herdr-extensions.test.cjs`), the real `ext-host.mjs` against
`skalo` (access, `/api/ext/biz/status`, a workflow run with parameters, refusal of other
extensions' paths), and the screens live ([evidence](../artifacts/delivery-evidence/herdr-shell/README.md)).
Not verified by clicking: `herdr-app` cannot drive mouse input, so install, update, remove and the
secrets form were not run from the UI; they use the panel's workflows and the setup page's tested
secrets code. Biz's native view reaches `skalo` only after a Biz release that contains `herdr/`
and `fyso-ext-install ID=biz MODE=update` (or `mise run ext:update`); the project is not edited by hand.

Bots differ from the panel here by design: the shell never reads or writes `team.yaml`. Editing a
bot sends the native entry as JSON to `fyso-bot-architect` (`OP=plan`, review modal, then
`OP=apply` with the returned `PLAN_ID`), the same operation the platform MCP uses, so its guards
(protected and chief bots, Bot Architect itself, busy and managed bots) apply unchanged. The panel's
draft model (edit `team.yaml` text, "N cambios sin aplicar", Descartar) is not reproduced; changes
are planned and applied one bot at a time.

## Sub-agents in the parent's layout

Issue #184. With the `fyso` layout shown, the sub-agents of the agent the person is looking at
appear below its tab, in the same window, with their live screen, name and state. Nothing to open
and nothing to navigate to.

### Outcome and boundaries

- **Observable outcome:** the focused agent's direct children show as cards under the active tab.
  Each card shows the child's name, its machine when remote, a localized state and its last
  screen lines, refreshed while it works. A child that appears, changes state or ends shows
  without reopening anything.
- **Delivery level:** testable beta.
- **Read-only (assumed, not confirmed in the issue):** no approve, stop, retry, send or focus
  action. The cards have no controls, and presses on the block stop there.
- **Excluded:** grandchildren (only direct children); sub-agents that Herdr does not know about
  (see the table below); the board of `feat/shell-workflow-board`; herdr-chat changes.

### How it works

| Need | Existing piece used |
|---|---|
| Who is the parent | `focused()`: the `terminal.show` replacement when there is one, else the focused terminal. A mod pane (Inicio) has no terminal, so it has no sub-agents. |
| Which children | `terminals()`: entries whose `parent` equals the parent's address. Herdr writes `parent` with the app's machine names (`vps/t7`) and bare IDs for this computer. Pane-less terminals are included, so are those of other machines. No Dagu, workflow or phase name is read. |
| Live screen | `hc(["read", <address>, "--json"])`: `{text, complete, how}`, the screen only (no `--lines`, so a full-screen program is never scrolled and nothing is typed). It reads through the core, so it works for pane-less and remote terminals. `terminalRows` is not used: it needs an attached view, which a pane-less child does not have. |
| State | The terminal's `state` (`live`, `finished`) and its agent `status` (`working`, `blocked`, `done`, `idle`, `error`, none). Labels in `locales/{es,en}.json` (`subagents.state.*`). A finished child with a nonzero `exit_code` shows "Ended with code N". |
| Finished vs removed | A child still listed with `state: finished` is finished. A child that leaves `terminals()` is asked about once with `hc get <address> --json`: `finished` keeps its card (final screen read once more), `not_found` (exit 3) means removed (`hc rm`, `--rm`) and its card goes. An unreachable machine is asked again next round. |
| Show and hide | A `subagents` block in `layouts/fyso.json`, `hidden: true`, below the active tab. The status bar part (always shown) sends `layout.show` / `layout.hide {id: "subagents"}` when the focused agent's child count goes above or back to zero. With no children the window looks as before. An older installed layout without the block is left alone. |
| Refresh | Herdr re-renders mods when `terminals()` or `focused()` change, so the list and states follow at once. Screens are read every 1.5 s, and not while `window().visible` is false. Each round reads at most 8 children and asks about at most 8 that left the list, least recently served first, so with more than 8 every child gets its turn over the following rounds. |

Reads are kept per parent (`readKey(parent, child)`), and a round started for one parent drops its
answers if the focus has moved meanwhile (generation check in `readRound`). A new parent starts
from nothing, so one agent's output never shows under another. Screen text goes through the same
redaction as logs (`redactText`).

Each `hc` call of a round goes through Herdr's `exec("hc", args, {timeout: 2000})` with the
machine-qualified address and runs in parallel with the others, so a stalled remote machine ends as
"unreadable" for its children only: the rest get their screens and a parent switch waits at most one
timeout. A failed read keeps the last good screen; a finished child whose final read fails is read again.

### Which sub-agents show

| Kind | Shown? | Why | Evidence level |
|---|---|---|---|
| `hc run` from an agent's terminal | Yes, local and remote (`hc run --on <machine>`) | herdr-core records the starting terminal as `parent` (`hc run --help`: "default: the terminal it is started from"); Herdr maps remote parents to machine-qualified addresses (`defaults/AGENTS.md`, Herdr 0.1.21). | Isolated runtime for local children: a scratch herdr-core 0.1.23 (own `HC_SESSION`, socket, HOME and XDG folders) recorded `parent: "t1"` for two `hc run --bg` children. `hc read --json` returned `{complete, how: "screen", text}` for a live child and a finished one. `hc ls --all` and `hc get` reported `state: finished` with `exit_code`. After `hc rm`, `hc get` and `hc read` returned `not_found` with exit 3. Remote children: documented contract only, no machine was used. |
| Claude Code `Task`/`Agent` tool calls, Codex sub-agent threads | No | They run inside the agent's own process; no core terminal is created, so `terminals()` has no entry. herdr-chat shows them from the agent's event stream as nested tool cards (`host/providers/claude/mapper.ts`, `host/providers/codex/map.ts` in fyso-dev/herdr-chat), not from Herdr. | Source only (herdr-chat `e1bc9b4`). Not run. |
| OpenMausBot teammates (`ask_bot`, `delegate_bot`) | No | They are nodes of the OpenMausBot job tree (`GET /api/threads/T/job`) run by the OpenMausBot server, which starts engines as its own child processes. The installed OpenMausBot 0.1.141 has no reference to `hc` or Herdr. | Installed source only (`dist-server`). Not run. |
| `canary-task` phases started by Dagu | No | Each phase (`plan`, `dev`, `review`, `qa`, `doc`) is a Dagu step running `openmausbot run --bot …`. Neither the step nor OpenMausBot runs in a herdr-core terminal, so there is no `parent`. | The project's `project/workflows/canary-task.yaml`, read-only. Not run; no canary was triggered. |

What Herdr does not expose is a limit, not simulated: the view does not parse logs, workflow runs
or OpenMausBot jobs to invent children. A parent address that Herdr could not map to a machine name
stays as the core reported it and matches nothing.

### Verification and limits

- **Unit tests:** `tests/herdr-subagents.test.cjs` covers no sub-agents, several, another parent's,
  pane-less, remote, finished while listed, finished after leaving the list (also before the first read round), removed
  (also by `hc rm` after the final read), unreadable,
  the stale answer after a parent switch, more than 8 children rotating over three rounds, bounded
  rotating missing-child checks, a failed remote read keeping the last screen, the `hc` exec timeout,
  the layout block, show/hide requests, strings and the read-only rule. Herdr's `terminals()` and `hc` are fixtures shaped like the isolated runtime's answers.
- **Native check:** `herdr-app check` (Herdr 0.1.21) passed on a temporary copy of the mod. A second
  run, on a temporary copy forced to the `subagents` part with fixture data, built the cards for two local
  children, a remote child and a finished child, and left out the other parent's child (`--print-spec`).
  The check does not lay out, paint or run async states.
- **Not verified in a real Herdr window:** the block showing and hiding, its size, live refresh,
  that `layout.show`/`hide` leave keyboard focus where it was, that a press on the block does not
  focus it, and `focused().terminal` for a remote terminal having the same machine-qualified form as
  `parent`, and the `hc` timeout against a real stalled machine. These need a person in the secondary
  window; real Herdr window browsing was off for this work, so none of it was tried there.
- `hc(args)` has no timeout in the mod API, so `main.js` runs each sub-agent call as
  `exec("hc", …, { timeout: 2000 })`: an unreachable machine delays a read round by at most two
  seconds per call (calls run in parallel), its card keeps the last good screen, and it is asked
  again next round. The list and states follow focus regardless, because they come from
  `terminals()` at render time.
- Finished children that Herdr stops listing stay only while the focus stays on their parent.

## Remote environments over SSH (D113, testable beta)

Decision and evidence: [ADR 0008](adr/0008-herdr-remote-environments-ssh.md). This section is the
delivery brief.

### Outcome and boundaries

- **Observable outcome:** in Herdr, a person adds an environment that lives on another machine they
  reach over SSH (a `hc machine`), sees its state, starts and stops it, reads its logs, runs its
  workflows and talks to its bots from the native screens with their own permissions, and opens a
  space **on that machine** with Claude Code, Codex, Pi or a project role, whose status shows in the
  sidebar. No public URL is needed.
- **Delivery level:** testable beta, macOS and Linux on both ends.
- **Placement:** installer-side (`installer/herdr/`: list, `on:` routing, tunnel, local sign-in);
  one core primitive (the `bearer.caddy` slot in `fyso_login`, `access-api.json` version 3);
  fyso-ext-biz upstream (bearer verification bound to the environment). No project files.
- **Included:** remote list under the Herdr app home and from the remote desktop registry; host
  actions through `hc` with `on:`; mise through the login shell; one SSH tunnel per environment
  kept by the helper; password login read over SSH with the jar fix; Biz native sign-in (PKCE,
  loopback) and bearer requests; "sign-in not available over SSH" when the gateway lacks the slot.
- **Excluded:** machines added with `--via`; opening the remote panel in the local browser without
  a public URL; Windows ends; creating environments on a remote machine; port forwarding in Herdr
  itself.
- **Authorization and constraints:** D112 rules stand (one road through the gateway, fail closed,
  no secrets in argv, logs or projects). The core slot and the Biz change are a scope change
  recorded here; the Biz repository is changed through its own PR.

### Critical integration experiment

- **Riskiest assumption:** fyso.biz issues `framework_access` to a public client registered by the
  helper, through PKCE and a loopback redirect, and its userinfo names `sub` and `organization`.
  (The Phase 2B log records fyso.biz refusing Biz's grant on 2026-12-07.)
- **Smallest real path:** a scratch script reusing `installer/desktop/src/biz/oauth.ts` with
  `PANEL_SCOPE`, the person signing in in their browser, then `GET https://fyso.biz/oauth/userinfo`
  with the token.
- **Pass:** a token and a userinfo answer with the person's `sub` and organization. **Fail:**
  registration, grant or userinfo refused.
- **Checkpoint:** 30 minutes. **Fallback:** the Biz extension issues its own short-lived,
  environment-bound token from a loopback hand-off that does not require the web login first
  (a new Biz route outside `fyso_login`, same `bearer.caddy` slot).
- Second experiment, no upstream dependency: a remote space via `space.new {machine, folder}`
  with Claude Code in `~/Fyso/skalo` on the Mac mini, status visible in `terminals()`.

### Acceptance checklist

- [ ] Add `mac-mini-de-salvador:~/Fyso/skalo` from the palette; it lists with its stack state.
- [ ] Start, stop, a process log and `mise run doctor` run on the remote machine from the shell.
- [ ] A remote space opens with Claude Code in the project folder; its status shows in the sidebar.
- [ ] A password (unmanaged) project: Inicio reads workflows, runs one and reads its log through the tunnel.
- [ ] A Biz-managed project: native sign-in in the browser, then Inicio, a workflow run and the bot
      chat through the tunnel with the person's capabilities; a restricted member sees pages hidden
      and actions locked as in the panel.
- [ ] A token issued for one environment is refused by another environment of the same organization.
- [ ] The tunnel drops (kill `ssh`) and comes back without the person doing anything.
- [ ] No password, token or cookie in argv, logs, terminal output or project files; tunnel's local
      end a Unix socket in a 0700 folder; grant and jar files 0600 in a 0700 folder.
- [ ] `node --test tests/herdr-*.test.cjs`, `scripts/check-paths.sh`, and `mise run doctor` in a
      generated project with the new slot.

### Current checkpoint

- Updated at (UTC): 2026-12-07.
- Branch/revision: `feat/shell-remote-ssh` on top of `feat/shell` (`8cd4dd1`).
- Proven: transport and password login over SSH (ADR 0008, Context table). **Critical experiment
  passed (20:35 UTC):** a public client registered by a scratch script with `oauth.ts` got
  `framework_access` through PKCE and a loopback redirect after the person approved in their
  browser (3 s); the token came with a refresh token and a 1 h lifetime; `GET /oauth/userinfo`
  answered 200 with `sub`, `organization`, `scope` and `nombre`, and the organization equals the
  group `skalo`'s login requires (`project/auth/tinyauth.yaml`). The grant was revoked (RFC 7009: ok).
  The fallback is not needed.
- **Remote-space experiment passed (20:36 UTC):** `herdr-app do space.new --machine mac-mini-de-salvador
  --folder ~/Fyso/skalo` with `mise exec -- claude` opened Claude Code on the Mac mini in the
  project folder; `hc get` and `herdr-app ls` report it as `app: claude-code`, `status: idle`, in a
  space with `machine: mac-mini-de-salvador`. Herdr starts a remote terminal's argv inside the
  remote `$SHELL -lic`, so agent tabs need no extra wrapper. mise on that machine is on `PATH` only
  in an interactive shell (`.zshrc`); `hc exec --on` and `$SHELL -lc` do not find it, so the mod's
  non-terminal remote calls go through `$SHELL -ilc`.
- **Implemented (2026-12-07, branch `feat/shell-remote-ssh`):**
  - Template: `fyso_login` decides a bearer request through `extensions/*/bearer.caddy` instead of
    Tinyauth (fail closed 401 with no extension, spoofed headers stripped first, `Authorization`
    removed before the upstream, `authorize.caddy` unchanged); `/.well-known/fyso-native-sign-in` on
    the panel host through `extensions/*/native-sign-in.caddy` (404 without one); `access-api.json`
    version 3; [extensions contract](extensions-contract.md#bearer-authorization-and-native-sign-in-slots-d113).
  - Shell (`installer/herdr/mods/fyso/`): remote list (`data/fyso/remote-environments.json`) plus
    the remote desktop registry read through `exec` with `on`; palette action "Fyso: Add remote
    environment" (machine from `hc machine ls`, then the folder; `--via` machines listed as not
    operable); `on: <machine>` on the probe, files, `knownAgents`, start/stop, restart, process logs,
    roles, inventory and `space.new`, with remote commands in the machine's `$SHELL -ilc`;
    `tunnel.mjs` (one detached supervisor per environment, `ssh -N -L <private dir>/s:127.0.0.1:<gateway port>`,
    BatchMode, ExitOnForwardFailure, keep-alives, no shared ControlMaster connection, restart on drop, idle exit after 15 min; the start
    lock is held until the new supervisor publishes its state, and a supervisor rewrites or deletes
    that state only while it owns it; the local end is a Unix socket in a `mkdtemp` directory (0700,
    socket 0600, removed when the supervisor exits), so no other process can listen where a request
    goes: there is no port to lose to another process between the check and the request, and a
    request whose ssh drops is refused or fails in flight; the socket is published only after that
    ssh (`-v`) reports "Local forwarding listening on path <p>" *and then* "Entering interactive
    session." (with ExitOnForwardFailure a failed bind is fatal before the second), together with
    that ssh's pid, which callers require alive, and is unpublished as soon as it exits);
    `gateway.mjs` sends every request to the tunnel's local end with the public `Host`, records
    `Set-Cookie` values itself into the ADR 0007 jar, and uses a bearer grant when there is one;
    `session.mjs` password login (the remote project's `FYSO_ADMIN_USER` and password read together
    with `hc exec --on`, in memory only) or native sign-in;
    `native-auth.mjs` (discovery, PKCE S256, loopback, grant file 0600 in a 0700 folder, refresh,
    logout). Strings in `locales/{es,en}.json`.
  - Tests: `tests/herdr-remote.test.cjs` (tunnel argv and lifecycle with a mocked spawn, cookie
    recording and the jar, PKCE, discovery, grant files and permissions, no secret in argv),
    `tests/bearer-slot.test.cjs` (a real Caddy: with and without an extension).
- **Verified here:** `node --test tests/herdr-*.test.cjs`, `tests/extensions.test.cjs`,
  `tests/bearer-slot.test.cjs` with the pinned Caddy, `scripts/check-paths.sh`, and `caddy validate`
  of the template Caddyfile with no extension and with a fake extension providing both slots.
  Not run: the Python gateway suite (`tests/test_web_auth_http.py` needs a Tinyauth binary), any
  live machine, `ssh`, a browser, and `mise run doctor` in a generated project.
- **Local tabs and removal (added after the first commit):** the workflow-run log tab and the bot
  message tab of a remote environment run the local helper (through the tunnel) in a local companion
  space named `<environment> (local)`, never in the remote space; a process log tab is a terminal of
  the machine (`mise run logs`, redacted on that machine before it reaches the terminal). One secret
  filter, lib.js `REDACTOR`, serves the remote script, `services.mjs` and `project.js`: it masks the
  project's secret values on the whole text before any split into lines (plain, URL-encoded, base64
  and JSON-escaped, plus each line of a multiline value such as a PEM key), then the label rules
  (Bearer/Basic, cookies, secret-named keys); a stream holds back whole lines and at least the
  longest known value, so a value split between chunks is still masked. This computer's environment does not hold a remote project's secret
  values, so the workflow log the helper reads through the gateway is piped to that machine
  (`hc exec --on <machine> --stdin`, lib.js `REMOTE_PROCESS_LOG` under its mise environment) and
  masked with that project's values before it is shown; when the machine cannot filter it, the tab
  shows only "unavailable". The palette action "Fyso: Remove remote environment" deletes the
  person's list entry, revokes the grant at the extension (best effort), stops the tunnel supervisor
  and deletes the grant, jar and state files (`session.mjs forget`); the local cleanup needs no SSH
  target, so a machine gone from `hc` can still be removed, and the shell confirms only after the
  files are gone and the list read back has no entry. A sign-in or status read of that environment
  still running in another helper holds a pending mark that the removal deletes: from then on it opens
  no tunnel, reads no password, sends no login and writes no state. Before revoking anything the
  removal also writes a removed mark (`data/fyso/sessions/<id>.removed`) that stays after it: a status
  read that starts later, even while the revocation is still pending, opens no tunnel and writes no
  state. Adding the environment again (or a sign-in requested after the removal) deletes the mark;
  a sign-in requested before it never does: it takes its pending mark and notes the environment's
  lifetime before it waits for the jar lock, and drops itself once it gets the lock if either
  changed. The state file also carries a `life`, kept across sign-ins and sign-outs, deleted by a
  removal and new when the environment is added again. Every helper's gateway client (sessions,
  services, message tabs) opens the tunnel and writes the cookie jar only while there is no
  removed mark and the `life` is the one it started with (the jar write under the grant lock); the
  only exception is the removal's own revocation. A message tab starts its helper when it opens (it
  reads the message itself), so it holds the `life` of that moment; it sends only while that `life`
  is still current, checked before the run and on every request its loopback forwarder relays, so a
  tab left open across a removal and re-adding never sends with the new session. Paths that enable an environment, write its
  session or open its tunnel, each tested as "started before the removal, finished after": sign-in
  waiting for the jar lock, for discovery or for the browser; status read; tunnel opening in the
  shared gateway client; cookie write. Tests: `tests/herdr-remote.test.cjs`.
- **Session generation:** the environment's state file carries an `epoch`, replaced by every
  sign-in and sign-out (a new random value) and removed with the state by a removal. Each helper
  operation (status read, sign-in with its code exchange) takes it when it starts and writes state,
  jar or grant only while it is unchanged, under the grant lock; a result that arrives after a
  change is dropped, even a successful one (a late `204` after a sign-out, a code exchange that ends
  after a removal). Random rather than a counter, so a state deleted and created again never repeats
  a value an old operation still holds. The shell's in-memory access cache keeps its own generation
  the same way. Tests: `tests/herdr-remote.test.cjs`.
- **Not done in this beta:** herdr-chat for a remote bot (the message tab is used instead);
  an extension's Herdr view for a remote environment; opening the remote panel without a public URL
  (the shell says so); registry entries read from a machine cannot be removed from the shell (only
  the person's own list entries). fyso-ext-biz (discovery, token exchange, `bearer.caddy`,
  environment binding) is its own PR: until it lands, a Biz-managed environment shows "sign-in not
  available over SSH".
- Remaining: the live checklist above (mac-mini, a password project, a Biz-managed project once the
  extension PR exists).
- Live handles: the space `skalo (mac-mini)` stays open in the person's Herdr window.
- Next action: the fyso-ext-biz PR (both slots, opaque environment-bound token), then the live
  checklist on `mac-mini-de-salvador`.

### Native web pages and session identity (macOS prototype)

On a desktop exposing `web.open`, extension web pages and application links open as reusable panes in the environment space. Native extension views retain precedence. The existing per-environment cookie jar is imported by the native pane; credentials do not enter mod props. Older desktop builds retain the browser fallback. Remote environments without a reachable public URL retain the existing notice. For a remote environment, these panes and the GitHub Project board open in its local companion space (`<name> (local)`), created on first use with a holder terminal that only prints what the space is for (no shell). A local environment's panes and board reuse any open space of the environment; with none, they create the environment space with `framework:shell`, or without it a space whose only process is the same kind of holder (no shell). An extension page whose pane still cannot open falls back to the browser. "Conversar" reuses any open space of the environment; when no pane can be placed (no `web.open`, or no space and no `framework:shell`), it falls back to herdr-chat or the message helper, both with the environment's session.

The Spaces list keeps CLI and Fyso sessions together. CLI rows draw the program icon supplied by Herdr; Fyso rows draw their bot's OMB mascot. OMB session groups use the gateway roster's busy/activity/waiting state, independently of tab focus. An idle OMB bot is not treated as an unread completion; missing activity data is shown separately.
