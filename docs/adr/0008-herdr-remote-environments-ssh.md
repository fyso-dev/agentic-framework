# ADR 0008: Remote environments in the Herdr shell, over SSH, with a credential obtained locally

Status: proposed (2026-12-07, D113). Extends D110 and D112. Needs a change in fyso-ext-biz (upstream).

## Context

The Herdr shell (D110, [ADR 0007](0007-herdr-shell-gateway-session.md)) operates only environments
on this computer. The person wants to operate environments that run on another machine they reach
over SSH. Decision of the person (2026-12-07): **SSH is the default transport and the common case
has no public URL.** The browser stays on the person's computer: something local obtains the
credential and uses it on the remote machine.

Verified live on 2026-12-07 against `~/Fyso/skalo` on a Mac mini (`hc machine` over Tailscale):

| Piece | Result |
|---|---|
| Herdr 0.1.20 / herdr-core 0.1.21 machines | `hc machine add <ssh target>` copies `hc` to the machine; `space.new {machine, folder}`; the mod API takes `on:` in `exec`, `readTextFile` and `knownAgents`; `terminals()` lists remote terminals with their agent status. No port forwarding in the app or the core schema |
| Stack state | `curl --unix-socket /tmp/fyso-skalo-8500.sock /processes` through `hc exec --on` listed 11 running processes |
| mise | Present at `~/.local/bin/mise` but not on the `PATH` of `hc exec`; with its full path `mise env` gave the engine, domain and scheme |
| Gateway | Caddy binds `127.0.0.1:8500` (plain HTTP, routes by `Host`). `ssh -N -L` plus `Host: panel.<domain>` reached it (401 without a session) |
| Password web login | The project password read on the remote (`mise run -q web-auth:password`) and piped into Tinyauth's `POST /api/user/login`: 200 |
| Cookies over the tunnel | With `FYSO_WEB_SCHEME=https` (a NetBird front), Tinyauth sets the session cookie `Secure`; curl drops it over the plain-HTTP tunnel. Stored by hand without the flag, the gateway accepted it |
| Biz-managed web login | This project's web login is Tinyauth's OAuth with fyso.biz (`extensions/biz/tinyauth.providers.yaml`); local `admin` gets 403 (`resource=panel`) through the tunnel **and** through public HTTPS, and Biz's own routes (`/api/ext/biz/profile/*`) sit behind that login. Tinyauth's OAuth callback is fixed at `auth.<domain>`, which a browser cannot reach without a public URL |

So the transport works; the identity step does not, for Biz-managed projects, without a public URL.

## Decision

1. **A remote environment is a Herdr machine plus a folder on it.** The machine is one of
   `hc machine ls` (an SSH target). The shell keeps the person's list of remote environments
   (`{machine, folder}`) under the Herdr app home (`data/fyso/remote-environments.json`), never in
   a project, and also reads the remote machine's own desktop registry when one exists
   (`readTextFile(…, {on})`). Machines added with `--via` (not SSH) are listed but not operable in
   this phase.
2. **Host operations go through herdr-core, unchanged in meaning.** Every `exec`, file read,
   `knownAgents` and `space.new` the mod already does carries `on: <machine>` for a remote
   environment: stack state from the remote socket, `mise run up|down|logs|doctor`, project agent
   roles, and agent spaces that live on that machine. mise is resolved once per machine through
   the person's login shell, not assumed on `PATH`.
3. **The gateway is reached through one SSH tunnel per environment, kept by the helper.** Herdr
   has no port forwarding, so the Node helper keeps `ssh -N -L 127.0.0.1:<ephemeral>:127.0.0.1:<gateway port>`
   to the machine's SSH target (`BatchMode`, `ExitOnForwardFailure`, keep-alives), restarts it when
   it drops, and sends every request to the local end with the environment's `Host`. The tunnel
   binds loopback only. The gateway routes, the browser guard and the policy stay exactly as in
   ADR 0007.
4. **The credential is obtained locally and used remotely, by the kind of login the project has:**
   - **Own login with a password (unmanaged).** The helper reads the password on the remote through
     `hc exec --on` and streams it into the login POST; it is never stored, printed or put in argv.
     The session cookie goes to the private jar of ADR 0007; because a tunnel is not HTTPS, the
     helper records the `Set-Cookie` values itself for that jar instead of relying on curl's
     `Secure` handling. The jar is used only against the tunnel.
   - **Biz-managed.** The helper signs the person in to Fyso Business as a native app, the
     mechanism the desktop app already uses (`installer/desktop/src/biz/oauth.ts`: dynamic client
     registration, PKCE S256, one-shot loopback redirect, scope `framework_access`). The browser
     goes only to fyso.biz and `127.0.0.1`. The helper keeps the grant under the Herdr app home
     (one file per environment, folder 0700, file 0600, never printed) and sends
     `Authorization: Bearer <access token>` through the tunnel. No web-login cookie, no Biz
     profile cookie, no hand-off.
5. **New core contract: bearer authorization by the managed-access extension (`bearer.caddy`).**
   Today `fyso_login` strips `Authorization` and asks Tinyauth. With the slot, a request that
   carries `Authorization: Bearer` is decided by the managed-access extension's
   `extensions/<ext>/bearer.caddy` (a `forward_auth` to the extension's socket) **instead of**
   Tinyauth; it must answer 2xx with the same identity headers Tinyauth copies (`Remote-User`,
   `Remote-Name`, `Remote-Email`, `Remote-Groups`), or refuse. Without such an extension a bearer
   request is refused, as now. The existing `authorize.caddy` policy runs after it unchanged, so
   the person gets exactly the panel's permissions. `framework/panel/access-api.json` goes to
   version 3 so the extension can require the slot at install, as the managed access
   compatibility rule asks. `/mcp` keeps its own route.
6. **fyso-ext-biz implements the slot (upstream).** It validates the token with fyso.biz
   (userinfo; a short cache), requires the project's organization, maps `sub`/`nombre`/
   `organization` to the identity headers as its Tinyauth provider does, and refuses revoked or
   expired tokens. **A token is bound to this environment:** the extension accepts only tokens
   issued to a client registered for this project (the helper registers it through the extension,
   as the desktop hand-off registers its client), so a token given to one project cannot be
   replayed against another of the same organization.

## Alternatives considered

- **The public URL for the browser step only.** Rejected as the default: the common case has no
  public URL. Still works where one exists.
- **A local relay on the remote gateway's port** so the OAuth callback to
  `auth.<slug>-<port>.localhost:<port>` lands in the tunnel. No upstream change, but it works only
  for `*.localhost` domains, collides when two environments share a port, and captures cookies meant
  for the browser. Kept as a possible way to open the remote **panel** in the local browser later.
- **Tinyauth's OIDC for MCP (D90) as the token issuer.** Its authorization page lives at
  `auth.<domain>`, so it needs the same unreachable browser trip.

## Consequences

- Password projects and the whole host side work with no project or template change.
- Biz-managed projects need the core slot (template) and the extension change before the shell
  can read anything; until then the shell shows them as "sign-in not available over SSH".
- The Panel button of a remote environment opens only where a public URL exists.
- Agents in a remote space run on that machine with that user's access, as local ones do.
- Proven on 2026-12-07: fyso.biz issues `framework_access` to a helper-registered public client
  (PKCE, loopback) and its userinfo names `sub`, `organization`, `scope` and `nombre`; the
  organization matched the group the project's login requires.
- Proven on 2026-12-07: a space created with `machine` and a remote folder runs Claude Code there
  and reports `app: claude-code` and its status like a local one; Herdr runs remote argv inside the
  remote `$SHELL -lic`. mise was found only by an interactive shell (`$SHELL -ilc`), so the mod's
  `exec` on a machine uses that.
- Unknown still to prove: the environment binding of tokens in fyso-ext-biz.
