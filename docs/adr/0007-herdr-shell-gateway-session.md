# ADR 0007: The Herdr shell talks only through the gateway, with a per-person session

Status: **superseded** (2026-12-31, D129): the product owner no longer maintains the Herdr integration, so it was removed from the framework. Previously accepted (2026-12-07, D112). Amends D110 and D111. Step 2 amended by D117: an environment has one authority, so a managed environment uses only the Biz session and never the web login with the project password ([web authentication](../web-auth.md#one-authority-per-environment-d117)).

## Context

The Fyso shell in Herdr (D110) read Dagu with the project's technical credential
(`DAGU_MCP_AUTH`) and OpenMausBot on its port. That bypassed the web login and the
policy a managed-access extension (Fyso Biz) enforces in `authorize.caddy`: a member
restricted in the panel could still run every workflow from Herdr. The person decided
(2026-12-07) that Herdr applies the same permissions as the panel.

Constraints of Herdr 0.1.20: a mod's `fetch` cannot see `Set-Cookie`, a mod cannot listen
on a port, and the mod runtime lacks some modern built-ins (`Array.prototype.at` threw
silently and stopped the poll loop during this work).

## Decision

1. **One road.** Every read and action of the shell that the panel also does goes through
   the project's gateway (`panel.<domain>`, `omb.<domain>`) with the person's session, on
   the same routes as the panel: `/api/dagu/*`, `/api/omb/bots`, `/config/*.json`,
   `/api/panel-access`, `/api/ext/<id>/*`. No direct Dagu, OpenMausBot or setup-glue port.
2. **The desktop app's sessions, reused.** The session is the same pair the desktop
   window holds (D102, D104): the web login with the project password, then the Biz panel
   session through the extension's claim or loopback hand-off in the person's browser.
   The sign-in logic is the desktop app's own files (`panel-sign-in.ts`,
   `panel-biz-session.ts`, `biz/loopback.ts`), kept dependency-free and copied into the mod
   by `install.sh`. A small Node helper (`session.mjs`, `gateway.mjs`) gives them a curl
   cookie jar and a loopback listener.
3. **The jar.** One Netscape cookie file per environment under the Herdr app home
   (`data/fyso/sessions/<environment id>.cookies`, folder 0700, file 0600). Never in a
   project, never printed or logged. curl reads and writes it.
4. **Programs that speak only Bearer** (the `openmausbot` CLI) reach the gateway through a
   loopback relay that accepts only its own random bearer token and adds the session
   cookies. herdr-chat gains the generic option `--cookie-jar FILE` (with `--url`) for
   this; it still works without Fyso.
5. **Access drives the UI with the panel's rules.** `/api/panel-access` every 30 s and on
   window focus; anything not understood is a denial. Pages without permission are hidden;
   actions without permission are shown locked with the capability they need.
6. **Host actions** that never reach the gateway (start/stop, restart, logs, terminals,
   coding agents) follow Biz's freedom policy in the UI: `framework:machine:read`,
   `framework:machine:write`, `framework:shell` (each optionally `:ask`; the click is the
   ask). With no policy in the report they are not narrowed, as in `project-policy.cjs`.
   This is policy compliance, not a boundary: the shell runs as the OS user who owns the
   files. The boundary is the gateway, as for the panel.
7. **Extension views in Herdr (slot C).** An extension may ship an optional native Herdr
   view for a page at `extensions/<ext>/herdr/<page>/` (a standard Herdr mod folder). Contract
   only in this decision; the installer step and the host are a later phase
   ([extensions contract §9](https://github.com/fyso-dev/agentic-framework/blob/32fab08475b4f3da3df1f43d3e9d8b8a5b2d45c8/docs/extensions-contract.md#herdr-view-slot-c-d112)).

## Consequences

- Unmanaged projects (`/api/panel-access` answers 204) behave as before, through the gateway.
- A managed project needs one browser approval per person and environment; the session is
  reused until Biz ends it. The shell shows signed out, waiting, no access, revoked, expired
  and "could not check" states.
- The gateway's browser guard needs no change: it refuses a present foreign `Origin` or a
  cross-site fetch; the helper sends neither.
- Step logs (`/api/dagu/dag-runs/<n>/<id>/steps/<s>/log`) have no capability in Biz's
  policy, so managed members do not get them in Herdr either, exactly as in the panel.
- Over an HTTPS provider (D62) the profile cookie is `__Host-` and Secure; the helper must use
  the public HTTPS panel URL there. Not verified live yet.
