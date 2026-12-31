# Changelog

Notable changes to the Fyso Agentic Framework template and its Desktop app.
Decisions and their reasons live in the [decisions log](docs/PLAN.md#2-decisions-log).

## Unreleased

### Added

- **MCP relay slot (D130).** An installed extension that declares `mcp-relay` can carry MCP calls to
  an instance without HTTPS. It is off until `project/mcp-relay.json` turns it on, limited to the
  Operate tools, and logged on the machine. `mise run doctor` reports its state. No extension ships
  the relay yet.
- **MCP relay switch in the panel (D130).** When a relay extension is installed, `#/mcp` allows or
  turns off the relay on this machine and lists the recent relayed calls.
- **Long agent runs over MCP (D130).** `fyso_bot_run` accepts `wait_seconds`, and relayed calls
  wait at most 25 seconds. A job that is still going returns `running: true` with `task` and
  `since`, and the new `fyso_bot_wait` collects its result without sending the message again.

### Changed

- A `fyso_bot_run` that outlives its wait (30 minutes by default) now returns that `running`
  result instead of an error.
- Projects ignore `project/mcp-relay.json` in Git, so a clone never starts with the relay
  allowed. If it is already committed, run `git rm --cached project/mcp-relay.json`.

### Removed

- **The Herdr integration (D129).** The Fyso shell for Herdr desktop (`installer/herdr/`: mod,
  layout, themes, toast and GitHub project mods) is no longer part of the framework, and neither is
  the native Herdr view of the extensions contract. An installed extension that still declares
  `herdr:` in a page keeps working: the key is ignored. The gateway's bearer and native sign-in
  slots (D113) stay. Fyso Desktop, the panel and `herdr` as a development tool are not affected.
- **This change does not uninstall an existing local Herdr installation**, and the installer had no
  uninstall command. The installed mods are copies and stay as they are, unmaintained; after a
  project updates, they no longer find extension views in it. To remove them by hand:
  1. In the Fyso mod, remove every remote environment (this signs out and revokes its grant), then
     switch Herdr to another layout.
  2. In the Herdr app home (`$HERDR_APP_HOME`, else `${XDG_CONFIG_HOME:-~/.config}/herdr-app`),
     delete `mods/fyso`, `mods/fyso-toast`, `mods/fyso-github-project`, any `mods/fyso-x-*`,
     `layouts/fyso.json`, `themes/fyso-dark.json`, `themes/fyso-light.json` and `data/fyso` (session
     cookies and sign-in grants).
  3. Delete the `layout:fyso` section of `keys.json` there. herdr-chat, installed separately or
     with `--with-herdr-chat`, is not part of this.

### Changed

- Fyso Desktop signs in to a Fyso Business-managed environment with Google in your browser, and
  returns to the signed-in panel. The Fyso Business login no longer loads inside the app's window,
  where Google refuses to work.

- Clicking an agent in the panel's menu opens the chat on that agent. It used to open on the last
  one used and ask the person to pick it (D127).
- Dagu moves from 2.24.0 to 2.25.2 in the template and both installers; it brings a redesigned
  Dagu web UI. Existing run history opens as it is. After updating a project, run `mise install`
  and restart the stack. [Checks and rollback](docs/adr/spikes/dagu-2.25.md) (D122).
- Bots can receive up to 10,000 characters of `instructions` from each MCP server instead of 4,096:
  `run-omb.sh` sets `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` and extensions can read it (D121).
- **One sign-in authority per environment (D115).** An environment uses either its local web
  login (Tinyauth, the default) or a managed-access extension such as Fyso Biz, never both. The
  mode is `FYSO_AUTH_MODE` (`local` or `managed`) from the environment's trusted configuration,
  set by the extension's mise conf.d file, and the gateway enforces it at startup; an unknown
  value stops the gateway. In a managed environment an existing local (Admin) cookie opens
  neither the panel nor OpenMausBot, the local login page sends people to the panel and its API
  is closed, `/api/session` shows the Biz identity with its email, and signing out ends the Biz
  session. Environments without Biz keep opening with their local account.
  [Web authentication](docs/web-auth.md#one-authority-per-environment-d115)
- Fyso Desktop and the Herdr shell read the mode from the gateway (`/.well-known/fyso-auth`)
  before signing in. In a managed environment they never read or post the project password, not
  even silently when a session expires; they go straight to the Biz sign-in.
- The panel's account menu shows the email when the authority provides one.
- A Biz session whose consent expired, or a denied account, is never reused: signing in again
  from Desktop or Herdr revokes the previous Biz session and opens a new browser sign-in, so the
  person can renew consent or switch to another account in the same environment.

### Fixed

- Extension commands started by a workflow open the project's secrets when the age key is not at
  its default path (`run-ext.sh`).
- A framework update from a project that had recorded a tag that moves (`desktop-latest`,
  `desktop-preview`) reported success and left `Caddyfile`, `mise.toml` and `README.md` as they
  were. Projects now record the exact commit, and the next update completes the ones left halfway,
  whatever their update script. The panel shows the first 12 digits of that commit (D128).
- Fyso Desktop on Windows shows how many things wait as a number, on the tray icon and on the taskbar
  button, like on macOS and Linux; it was a red dot (D126).
- Extensions know which bot and conversation they serve on macOS and Windows too, not only on Linux,
  so an answer returns to the conversation that asked (D120).
- A page that its extension keeps out of the menus (`visible`) no longer leaves its counter's notice
  in the top bar, and a counter refreshed while another read is under way is read again.
- On a phone, the top bar notice of a page's counter no longer covers the project name: the bottom
  menu already shows the count. A Dagu count that never answers no longer holds back the others.
- `health.sh caddy` accepts the managed gateway's `303` redirect to the extension's sign-in; before,
  process-compose saw a healthy managed gateway as down and kept restarting it. Local mode still
  requires `401`.
- The Windows start and `mise run doctor` accept the managed gateway's `303` redirect to the Biz
  sign-in; before, a healthy managed gateway timed out the Windows start.
- Fyso Desktop signs in again to the panel of an environment whose framework predates D115. Since
  0.1.34 it took that environment for one that does not answer and showed its web login, which
  could lead to the Fyso Business sign-in inside the window.

### Added

- Shared bots (D123): Bot Architect `OP=roster`, a per-bot `botRevision` that `plan` can require,
  `ORIGIN`/`ACTOR` commit trailers, and the optional extension hook `bots.cjs`, run after the
  project's bots change. [Extensions contract](docs/extensions-contract.md#shared-bots-d123)
- An extension page can show a counter from its own API: `counter: {api, field, attention}` in the
  page file. [Contract](docs/extensions-contract.md#counters-from-the-extensions-own-api-d125) (D125).
- Extension pages can open beside an agent's conversation: `beside: agent` in the page file adds a
  button to the agent's header and a column next to the chat, which collapses from its edge, under the
  page's own visibility and permission. [Contract](docs/extensions-contract.md#pages-beside-an-agents-conversation-d124) (D124).
- Fyso Desktop shows what is waiting for you in Fyso Business collaboration as system notifications,
  with a number on its icon and on the tray icon; a click opens that thread. The tray menu turns them off. Needs a version
  of fyso-ext-biz that offers it. [How it works](installer/desktop/README.md#notifications) (D126).
- Extension slots `session.caddy` and `session-end.caddy` for managed access, the public
  `X-Fyso-Session-Public` grant limited to the extension's own sign-in routes, and
  `access-api.json` version 4. [Extensions contract](docs/extensions-contract.md#managed-session-slots-d115)
- `mise run doctor` checks that a managed environment has exactly one session slot and that the
  running gateway enforces the configured mode.
- `mise run doctor` warns when Claude Code ignores the project's `permissions.allow` rules because
  nobody accepted its trust dialog for the folder. It only reads; accepting stays with the person.
- Tests: `tests/auth-mode.test.cjs` (direct requests to a real Caddy in both modes) and
  `tests/auth-mode-clients.test.cjs` (the Herdr session helper and the Desktop sign-in modules
  against that gateway), `tests/auth-mode-desktop-window.test.cjs` (the Desktop panel window in
  Electron) and `tests/auth-mode-herdr-flow.test.cjs` (the Herdr mod's sign-in and gateway calls).
