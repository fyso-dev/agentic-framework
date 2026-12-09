// The smallest Fyso Business the app and fyso-ext-biz need for a live check where no real account
// can be used (CI): OAuth 2.1 with dynamic registration and PKCE, auto-approving the authorization
// (there is no person to click), the MCP tools the app and the extension call, and the access
// report the panel sign-in reads. Shapes come from the public code that parses them:
// src/biz/oauth.ts and src/biz/reading.ts here, and fyso-ext-biz's auth.cjs, biz.cjs,
// project-access.cjs and managed-teams.cjs. Every request is logged; an unknown one answers 404
// and is listed in `unknown`, so a missing route is loud.
//
//   import { startFakeBiz } from "./fake-biz.ts";
//   const biz = await startFakeBiz({ organization: "acme" });   // biz.url, biz.requests, biz.close()
//
// Run alone (`node driver/fake-biz.ts`), it listens on FAKE_BIZ_PORT (default 0) and prints its URL.
import assert from "node:assert/strict";
import type { BizTarget } from "./biz-flow.ts";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeBizOptions = {
  readonly organization?: string;
  readonly organizationName?: string;
  readonly subject?: string;
  readonly port?: number;
  /**
   * The model of the bot in the department's one Biz team (an `omb-team/1` package the extension's
   * managed teams deliver, as OpenMausBot names it: `<engine>/<model>`); null: no team.
   */
  readonly teamModel?: string | null;
};

/** The department team the fake offers: its id, name and only bot. */
export const FAKE_TEAM = { id: "e1", name: "Prospeccion", bot: "Prospector" } as const;

export type FakeBiz = {
  readonly url: string;
  /** "METHOD path" (tools as "mcp:<tool>"), in order; never a token. */
  readonly requests: string[];
  readonly unknown: string[];
  /** Grants handed out by scope, and the ones revoked. */
  readonly granted: { mcp: number; framework_access: number };
  readonly revoked: number;
  readonly close: () => Promise<void>;
};

type Code = { clientId: string; redirectUri: string; challenge: string; scope: string };
type Token = { scope: string; clientId: string };

const ADMIN_CAPABILITIES = [
  "app:panel",
  "app:mcp",
  "framework:extensions:catalog",
  "framework:extensions:any",
  "framework:mcp_servers:catalog",
  "framework:mcp_servers:any",
  "framework:bots:create",
  "framework:machine:read",
  "framework:machine:write",
  "framework:shell",
  "framework:publish",
  "framework:ai:standard",
  "framework:ai:high",
];

export async function startFakeBiz(options: FakeBizOptions = {}): Promise<FakeBiz> {
  const organization = options.organization ?? "acme";
  const organizationName = options.organizationName ?? "Acme";
  const subject = options.subject ?? "fake-person-1";
  const requests: string[] = [];
  const unknown: string[] = [];
  const granted = { mcp: 0, framework_access: 0 };
  let revoked = 0;
  const clients = new Set<string>();
  const codes = new Map<string, Code>();
  const tokens = new Map<string, Token>();
  const refreshes = new Map<string, Token>();
  const teamModel = options.teamModel === undefined ? null : options.teamModel;
  const departments = [{ departamento_id: "d0", nombre: "Operaciones", rol: { name: "Líder" }, equipos: teamModel ? [{ equipo_id: FAKE_TEAM.id, nombre: FAKE_TEAM.name }] : [] }];
  const teamYaml = [
    "version: 1",
    "teams:",
    `  - name: ${FAKE_TEAM.name}`,
    "    brief: Prospección de clientes",
    "bots:",
    `  - name: ${FAKE_TEAM.bot}`,
    `    team: ${FAKE_TEAM.name}`,
    `    model: ${teamModel ?? ""}`,
    "    soul: Buscás clientes nuevos para la organización.",
    "    approval: ask",
    '    computer: "off"',
    "rooms: []",
    "",
  ].join("\n");
  let origin = "";

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
    res.end(JSON.stringify(body));
  };
  const read = async (req: IncomingMessage): Promise<string> => {
    let text = "";
    for await (const chunk of req) text += chunk;
    return text;
  };
  const bearer = (req: IncomingMessage): Token | null => {
    const value = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    return (value && tokens.get(value)) || null;
  };
  const issue = (grant: Token) => {
    const access = `fake_at_${randomBytes(18).toString("base64url")}`;
    const refresh = `fake_rt_${randomBytes(18).toString("base64url")}`;
    tokens.set(access, grant);
    refreshes.set(refresh, grant);
    if (grant.scope === "mcp" || grant.scope === "framework_access") granted[grant.scope]++;
    return { access_token: access, token_type: "Bearer", expires_in: 3600, refresh_token: refresh, scope: grant.scope };
  };

  /** One MCP tool's answer, as Biz gives it (structured content plus the same JSON as text). */
  const tool = (name: string, args: Record<string, unknown>): unknown => {
    switch (name) {
      case "departamentos_framework":
        return { organizacion: organization, departamentos: departments };
      case "contexto":
        return { organizacion: organizationName, info: `Sos admin de la organización ${organizationName}.`, departamentos: departments.map((d) => ({ id: d.departamento_id, nombre: d.nombre })) };
      case "listar_equipos":
        return { equipos: teamModel ? [{ id: FAKE_TEAM.id, nombre: FAKE_TEAM.name, version: 1 }] : [] };
      case "exportar_equipo":
        if (!teamModel || String(args.equipo_id) !== FAKE_TEAM.id) return { equipo: null, paquete: null };
        return { equipo: { id: FAKE_TEAM.id, nombre: FAKE_TEAM.name, version: 1 }, paquete: { formato: "omb-team/1", departamento: FAKE_TEAM.name, team: teamYaml, skills: [] } };
      default:
        return undefined;
    }
  };
  const TOOLS = ["departamentos_framework", "contexto", "listar_equipos", "exportar_equipo"];

  async function mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const grant = bearer(req);
    if (!grant || grant.scope !== "mcp") return json(res, 401, { error: "invalid_token" }, { "WWW-Authenticate": 'Bearer realm="OAuth", error="invalid_token", scope="mcp"' });
    const message = JSON.parse((await read(req)) || "{}") as { id?: number; method?: string; params?: Record<string, unknown> };
    const session = { "Mcp-Session-Id": "fake-session" };
    if (message.id === undefined) {
      res.writeHead(202, session).end();
      return;
    }
    const answer = (result: unknown) => json(res, 200, { jsonrpc: "2.0", id: message.id, result }, session);
    switch (message.method) {
      case "initialize":
        return answer({ protocolVersion: String(message.params?.protocolVersion ?? "2025-03-26"), capabilities: { tools: {} }, serverInfo: { name: "fake-fyso-biz", version: "0" } });
      case "tools/list":
        return answer({ tools: TOOLS.map((name) => ({ name, description: name, inputSchema: { type: "object" } })) });
      case "tools/call": {
        const name = String(message.params?.name ?? "");
        requests.push(`mcp:${name}`);
        const value = tool(name, (message.params?.arguments ?? {}) as Record<string, unknown>);
        if (value === undefined) {
          unknown.push(`mcp:${name}`);
          return answer({ isError: true, content: [{ type: "text", text: `unknown_tool: ${name}` }] });
        }
        return answer({ structuredContent: value, content: [{ type: "text", text: JSON.stringify(value) }] });
      }
      default:
        unknown.push(`mcp ${message.method}`);
        return json(res, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "method_not_found" } }, session);
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", origin);
    const route = `${req.method} ${url.pathname}`;
    requests.push(route);
    switch (route) {
      case "GET /.well-known/oauth-authorization-server":
        return json(res, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          revocation_endpoint: `${origin}/oauth/revoke`,
          userinfo_endpoint: `${origin}/oauth/userinfo`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["mcp", "framework_access", "perfil"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      case "POST /oauth/register": {
        const body = JSON.parse((await read(req)) || "{}") as { redirect_uris?: unknown };
        if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.length) return json(res, 400, { error: "invalid_redirect_uri" });
        const clientId = `fake_client_${randomBytes(9).toString("base64url")}`;
        clients.add(clientId);
        return json(res, 201, { client_id: clientId, redirect_uris: body.redirect_uris, token_endpoint_auth_method: "none" });
      }
      case "GET /oauth/authorize": {
        // The person would sign in and press "Autorizar" here; the fake approves at once.
        const q = url.searchParams;
        const clientId = q.get("client_id") ?? "";
        const redirectUri = q.get("redirect_uri") ?? "";
        if (!clients.has(clientId) || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !/^https?:\/\//.test(redirectUri)) {
          return json(res, 400, { error: "invalid_request" });
        }
        const code = `fake_code_${randomBytes(18).toString("base64url")}`;
        codes.set(code, { clientId, redirectUri, challenge: q.get("code_challenge") ?? "", scope: q.get("scope") ?? "" });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        back.searchParams.set("state", q.get("state") ?? "");
        res.writeHead(302, { Location: back.toString(), "Cache-Control": "no-store" }).end();
        return;
      }
      case "POST /oauth/token": {
        const form = new URLSearchParams(await read(req));
        if (form.get("grant_type") === "authorization_code") {
          const entry = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const verifier = form.get("code_verifier") ?? "";
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (!entry || entry.clientId !== form.get("client_id") || entry.redirectUri !== form.get("redirect_uri") || entry.challenge !== challenge) {
            return json(res, 400, { error: "invalid_grant" });
          }
          return json(res, 200, issue({ scope: entry.scope, clientId: entry.clientId }));
        }
        if (form.get("grant_type") === "refresh_token") {
          const grant = refreshes.get(form.get("refresh_token") ?? "");
          refreshes.delete(form.get("refresh_token") ?? "");
          if (!grant || grant.clientId !== form.get("client_id")) return json(res, 400, { error: "invalid_grant" });
          return json(res, 200, issue(grant));
        }
        return json(res, 400, { error: "unsupported_grant_type" });
      }
      case "POST /oauth/revoke": {
        const form = new URLSearchParams(await read(req));
        const token = form.get("token") ?? "";
        if (tokens.delete(token) || refreshes.delete(token)) revoked++;
        res.writeHead(200).end();
        return;
      }
      case "GET /oauth/userinfo": {
        const grant = bearer(req);
        if (!grant) return json(res, 401, { error: "invalid_token" });
        return json(res, 200, { sub: subject, scope: grant.scope, organization, email: "person@example.invalid", nombre: "Fake Person" });
      }
      case "GET /oauth/framework-access": {
        const grant = bearer(req);
        if (!grant || grant.scope !== "framework_access") return json(res, 401, { error: "invalid_token" });
        if (url.searchParams.get("organization") !== organization) return json(res, 403, { error: "access_denied" });
        if (url.searchParams.has("capability")) return json(res, 200, { allowed: ADMIN_CAPABILITIES.includes(url.searchParams.get("capability") ?? "") });
        return json(res, 200, {
          capabilities: ADMIN_CAPABILITIES,
          admin: true,
          departments: [{ id: "d0", name: "Operaciones", role: { id: "lider", name: "Líder", custom: false, levels: { objetivos: 2, agentes: 2, fuentes: 2 } }, teams: [] }],
          policy: { preset: "libre", extensions: 2, mcp_servers: 2, bots: 1, read: 1, write: 2, shell: 2, publish: 1, ai: 2 },
          frozen: false,
        });
      }
      case "GET /agent-mail/pending":
        // The extension's mail receiver polls with the agent grant; no mail is waiting.
        if (bearer(req)?.scope !== "mcp") return json(res, 401, { error: "invalid_token" });
        return json(res, 200, null);
      case "POST /mcp":
        return mcp(req, res);
      default:
        unknown.push(route);
        return json(res, 404, { error: "not_found" });
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: Error) => {
      unknown.push(`error ${req.method} ${req.url?.split("?")[0]}: ${error.message}`);
      if (!res.headersSent) json(res, 500, { error: "fake_failed" });
      else res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: origin,
    requests,
    unknown,
    granted,
    get revoked() {
      return revoked;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

if (import.meta.main) {
  const biz = await startFakeBiz({ port: Number(process.env.FAKE_BIZ_PORT) || 0 });
  console.log(biz.url);
  process.on("SIGINT", () => void biz.close().then(() => process.exit(0)));
  process.on("SIGTERM", () => void biz.close().then(() => process.exit(0)));
}

/** The fake exercises the same browser handoff in CI and in the workbench. */
export async function fakeBizTarget(pi: boolean): Promise<BizTarget & Pick<FakeBiz, "close">> {
  const biz = await startFakeBiz({
    organization: "acme", organizationName: "Acme",
    teamModel: pi ? "pi/openai-codex/gpt-6-luna" : "claude/claude-sonnet-5",
  });
  return {
    url: biz.url,
    expectedTeam: FAKE_TEAM,
    land: async (url) => (await fetch(url)).status,
    authorize: async (url) => {
      const response = await fetch(url, { redirect: "manual" });
      return { status: response.status, location: response.headers.get("location") ?? "" };
    },
    evidence: () => ({
      bizRequests: biz.requests, bizUnknown: biz.unknown, bizGranted: biz.granted, bizRevoked: biz.revoked,
    }),
    verify: () => assert.deepEqual(biz.unknown, [], "the fake Biz got requests it does not know"),
    close: biz.close,
  };
}
