# ADR 0009: Agents in the panel menu; the harness terminal waits for four decisions

Status: proposed (2026-12-10, D118). The agents menu is accepted and shipped; T1–T4 are open.
No terminal code exists until they are decided.

Note (2026-12-31, D129): the Herdr integration was removed. Option (b) of T1 is now the desktop app
alone, and the Herdr references below describe what existed then.

## Context

Issue #204 asks for two things in the panel:

1. An **Agentes** section in the left menu: the project's OpenMausBot bots with their live state,
   each opening its conversation inside the panel.
2. An **Abrir terminal** action that opens a coding harness (Claude Code, Codex, Pi…) in the
   project folder from the browser.

ADR 0007 (D112) fixes the road: every panel read and action goes through the project gateway with
the person's session (`/api/omb/*`, `/api/panel-access`, `/config/*.json`). No direct OMB, Dagu or
desktop port.

The first part fits that road as it is. The second does not: the repository answers none of the
questions a browser terminal raises.

## Decision: the agents menu (shipped)

- **Source.** `GET /api/omb/bots`, the gateway's exact read-only roster route (`messages=0`), already
  re-read by the panel store every 5 s and on focus. Its live fields (`busy`, `waitingForTeammates`,
  `activity`) give the state, derived as in the Herdr shell. No new route, no new port.
- **Access.** Agents are OpenMausBot conversations, so they follow `app:omb` exactly as the embedded
  app does (`canOpenPage`): unmanaged projects (204) show them; a report without `app:omb`, a denial
  or an unparseable answer hides the menu entries, the mobile entries and the route.
- **Conversation.** `#/agents/<bot id>` embeds the project's own `omb` app (`apps.json`,
  `embed: true`, D92), the only origin the gateway lets the panel frame, under a header with the
  agent's mascot, name and state. A reload reopens it.
- **Opening on the agent (D127).** OpenMausBot 0.1.141 has no URL that selects a bot in its web app (its UI
  reads only `connect` and `desktop-settings`; `openmausbot://bot/<id>` links work only inside its own
  chat). It does open on the bot its own `localStorage` names (`openmausbot.lastConversation.v1`), so the
  frame loads a static page the gateway serves on the chat's address
  (`framework/caddy/open-agent.html`), which writes that key and goes to the app. The first version of
  this section left the choice to the person, and clicking one agent showed another. When OMB gains such
  a URL, only the frame `src` changes and the page goes away.

## Open decisions for the terminal

**T1 — Transport.** Neither the panel nor the gateway has a PTY or WebSocket service. Options:
(a) a new PTY-over-WebSocket service behind the gateway (for example `ttyd` or `gotty`, run by
process-compose on a Unix socket, reverse-proxied by Caddy under the web login), or (b) no browser
terminal: hand the person off to Herdr or the desktop app, which already run harnesses in the
project's mise environment (D110). (a) adds a service and a remote shell over the web; (b) adds none.

**T2 — Authorization.** There is no "project-admin" capability. Candidates: Biz's existing
`framework:shell` (today UI-only policy compliance in Herdr, ADR 0007 §6), a new
`framework:terminal`, or the web-auth administrator in unmanaged projects. Whatever is chosen must be
enforced server-side at the gateway (Caddy `forward_auth` or the managed-access extension's
`authorize.caddy`), fail closed when `/api/panel-access` is denied or unreadable, and define what
`:ask` means (a confirmation per session, per command, or not allowed in the browser).

**T3 — Scope.** One terminal per project (the project folder) or per bot (the bot's working
folder and its engine).

**T4 — Environment and OS boundary.** Which variables the session gets (proposed allowlist: the
project mise env, `OPENMAUSBOT_URL` of the project OMB, `BOT_*` secrets only; never other values of
`secrets.enc.yaml`) and under which OS user or sandbox it runs (the file owner, or the D93
confinement profile).

## Consequences

- The PR for #204 ships only the agents menu. **Abrir terminal** is absent; no capability string is
  invented in the UI.
- When T1–T4 are decided, a follow-up records them here (status: accepted) and in a new D-row, and
  only then adds terminal code, its gateway enforcement and the environment-dump test.
- Tests: `tests/panel-agents-nav.test.cjs` (CI) covers the access gating, ordering, deep link, the
  project OMB URL (never ports 8799/18799/28799) and the absence of any terminal action.
