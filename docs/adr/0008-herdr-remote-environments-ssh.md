# ADR 0008: Remote environments in the Herdr shell, over SSH, with a credential obtained locally

Status: accepted for a testable beta (2026-12-07, D113); decisions 4 and 6 refined the same day (see them). Extends D110 and D112. Needs a change in fyso-ext-biz (upstream).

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
   a project. A `~/…` folder also records its expansion (`resolved`) while the machine answers, so
   the environment keeps its id, and its grant, jar and state, after the machine leaves `hc`. The
   shell also reads the remote machine's own desktop registry when one exists
   (`readTextFile(…, {on})`). Machines added with `--via` (not SSH) are listed but not operable in
   this phase.
2. **Host operations go through herdr-core, unchanged in meaning.** Every `exec`, file read,
   `knownAgents` and `space.new` the mod already does carries `on: <machine>` for a remote
   environment: stack state from the remote socket, `mise run up|down|logs|doctor`, project agent
   roles, and agent spaces that live on that machine. mise is resolved once per machine through
   the person's login shell, not assumed on `PATH`.
3. **The gateway is reached through one SSH tunnel per environment, kept by the helper.** Herdr
   has no port forwarding, so the Node helper keeps `ssh -N -L <private dir>/s:127.0.0.1:<gateway port>`
   to the machine's SSH target (`BatchMode`, `ExitOnForwardFailure`, keep-alives, its own connection: `ControlMaster=no`, `ControlPath=none`), restarts it when
   it drops, and sends every request to the local end with the environment's `Host`. The local
   end is a Unix socket in a directory only the person can enter (`mkdtemp`, 0700), not a TCP
   port: no other process can listen where a request goes, so a credential cannot reach a process
   that took a released port between a check and the request, and once that ssh drops, a request
   is refused or fails in flight. The caller that starts a supervisor records its pid and identity (`ps`
   start time and command line) under the start lock, so a slow start is waited for instead of
   duplicated, and a late supervisor never overwrites a live one's state. Nothing signals a
   recorded pid whose identity no longer matches (a pid reused after a restart). The gateway routes, the browser guard and the policy stay exactly as in
   ADR 0007.
4. **The credential is obtained locally and used remotely, by the kind of login the project has:**
   - **Own login with a password (unmanaged).** The helper reads the password on the remote through
     `hc exec --on` and streams it into the login POST; it is never stored, printed or put in argv.
     The session cookie goes to the private jar of ADR 0007; because a tunnel is not HTTPS, the
     helper records the `Set-Cookie` values itself for that jar instead of relying on curl's
     `Secure` handling. The jar is used only against the tunnel.
   - **Biz-managed.** The helper signs the person in as a native app, but to **the environment's
     managed-access extension**, not to fyso.biz directly. The extension publishes
     `GET /.well-known/fyso-native-sign-in` (client id of a public native client it registered for
     this environment, scope `framework_access`, its token and logout paths). The helper uses PKCE
     S256 and a one-shot loopback listener on `127.0.0.1:<ephemeral>`, sends the person's system
     browser to fyso.biz's authorization endpoint, and posts `{code, code_verifier, redirect_uri}`
     to the extension's token path over the tunnel. The extension does the code exchange with its own
     client, checks the identity and answers an **opaque, environment-bound token** (plus an opaque
     refresh token). The helper never holds a fyso.biz token. It keeps the grant under the Herdr app
     home (`data/fyso/grants/<env-id>.json`, folder 0700, file 0600, never printed), sends
     `Authorization: Bearer <opaque token>` through the tunnel, refreshes on expiry or 401, and logs
     out through the extension (which revokes at fyso.biz). No web-login cookie, no Biz profile
     cookie, no hand-off. When discovery answers 404 and the project has no password login, the shell
     shows "sign-in not available over SSH".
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
6. **fyso-ext-biz implements both slots (upstream), and issues the token.** `bearer.caddy`
   forwards to the extension, which looks up the opaque token (only its hash is stored), refuses
   unknown, expired or revoked ones and maps the identity of the person (`sub`, `nombre`,
   `organization`) to the identity headers as its Tinyauth provider does; its project-access check
   resolves the person's fyso.biz token from that native session, so capabilities are the person's
   own. `native-sign-in.caddy` serves the discovery document. **Why the extension issues the token
   (refinement of the first draft, which validated a raw fyso.biz token):** fyso.biz has no token
   introspection and its userinfo returns only `sub`, `organization`, `scope` and `nombre`, with no
   `client_id`, so a fyso.biz bearer cannot be bound to one environment. A code is single-use and
   bound to the environment's client at fyso.biz, and an opaque token exists only in the store of
   the environment that issued it: a token of environment A is a 401 on B, even in the same
   organization. Contract details: [extensions contract](../extensions-contract.md#bearer-authorization-and-native-sign-in-slots-d113).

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
- Unknown still to prove: the environment binding of tokens in fyso-ext-biz (its own PR; the shell and the core slots are here).
