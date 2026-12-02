// A stand-in Fyso Business on 127.0.0.1: OAuth metadata, dynamic registration, the PKCE code
// exchange (the verifier is checked), RFC 7009 revocation and the MCP tool call, plus a
// `browser` that plays the person's browser: it follows the authorization URL to the app's
// loopback redirect the way Biz's consent page does.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BizUrl } from "../../src/biz/origin.ts";

/** How the person's browser answers an authorization: approve, deny (error=access_denied), wrong-state, or ignore. */
export type Mode = "approve" | "deny" | "wrong-state" | "ignore";

export type Answer = { value?: unknown; result?: unknown; status?: number };

export const ADMIN_INFO = "Sos admin de la organización Acme SA (texto de prueba).";

export type FakeBiz = {
  origin: BizUrl;
  registered: string[];
  revoked: string[];
  scopes: string[];
  /**
   * The tools Biz offers (`tools/list`) and what each answers: a value (sent as text content),
   * a raw MCP result, or an HTTP status.
   */
  tools: Record<string, Answer>;
  /** Biz refuses the grant: every request answers this JSON-RPC error inside a 200. */
  refuse: string | null;
  /** Plays the browser (approve by default); `then` answers a second authorization the app chains in the same tab. */
  browser: (url: string, mode?: Mode, then?: Mode) => Promise<void>;
  close: () => Promise<void>;
};

export async function fakeBiz(): Promise<FakeBiz> {
  const codes = new Map<string, { challenge: string; clientId: string }>();
  const live = new Set<string>();
  const state: Omit<FakeBiz, "origin" | "browser" | "close"> = {
    registered: [],
    revoked: [],
    scopes: [],
    tools: { departamentos_framework: { value: { organizacion: "acme", departamentos: [] } }, contexto: { value: { info: ADMIN_INFO, organizacion: "Acme SA" } } },
    refuse: null,
  };
  let origin = "";
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", origin);
      const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "Content-Type": "application/json", ...headers });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return json(200, {
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          revocation_endpoint: `${origin}/oauth/token`,
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (url.pathname === "/oauth/register" && req.method === "POST") {
        const id = `client-${state.registered.length + 1}`;
        state.registered.push(id);
        return json(201, { client_id: id, ...JSON.parse(raw) });
      }
      if (url.pathname === "/oauth/token" && req.method === "POST") {
        const form = new URLSearchParams(raw);
        if (form.get("token")) {
          state.revoked.push(form.get("token")!);
          live.delete(form.get("token")!);
          return json(200, {});
        }
        const code = codes.get(form.get("code") ?? "");
        const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
        if (!code || code.challenge !== challenge || code.clientId !== form.get("client_id")) return json(400, { error: "invalid_grant" });
        codes.delete(form.get("code")!);
        const access = `at-${randomBytes(6).toString("hex")}`;
        const refresh = `rt-${randomBytes(6).toString("hex")}`;
        live.add(access).add(refresh);
        return json(200, { access_token: access, refresh_token: refresh, token_type: "bearer", expires_in: 3600, scope: "mcp" });
      }
      if (url.pathname === "/mcp" && req.method === "POST") {
        const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
        if (!live.has(bearer)) return json(401, { error: "invalid_token" });
        const body = JSON.parse(raw) as { id?: number; method: string; params?: { name?: string } };
        if (body.method === "notifications/initialized") return void (res.writeHead(202), res.end());
        if (state.refuse !== null) return json(200, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: state.refuse } });
        if (body.method === "initialize") return json(200, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }, { "Mcp-Session-Id": "s1" });
        if (body.method === "tools/list") return json(200, { jsonrpc: "2.0", id: body.id, result: { tools: Object.keys(state.tools).map((name) => ({ name })) } });
        const answer = state.tools[body.params?.name ?? ""] ?? { result: { isError: true, content: [{ type: "text", text: `MCP error -32602: Tool ${body.params?.name} not found` }] } };
        if (answer.status) return json(answer.status, { error: "nope" });
        const result = answer.result ?? { content: [{ type: "text", text: JSON.stringify(answer.value) }] };
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`);
      }
      json(404, { error: "not_found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const browser: FakeBiz["browser"] = async (authorize, mode = "approve", then = mode) => {
    if (mode === "ignore") return;
    const q = new URL(authorize).searchParams;
    state.scopes.push(q.get("scope") ?? "");
    const back = new URL(q.get("redirect_uri")!);
    if (mode === "deny") {
      back.search = new URLSearchParams({ error: "access_denied", state: q.get("state")! }).toString();
    } else {
      const code = randomBytes(8).toString("hex");
      codes.set(code, { challenge: q.get("code_challenge")!, clientId: q.get("client_id")! });
      back.search = new URLSearchParams({ code, state: mode === "wrong-state" ? "forged" : q.get("state")! }).toString();
    }
    // The app may send the same tab on to a second authorization (the person's panel session).
    const answer = await fetch(back, { redirect: "manual" });
    await answer.text();
    const next = answer.status === 302 ? answer.headers.get("location") : null;
    if (next?.startsWith(`${origin}/oauth/authorize?`)) await browser(next, then);
  };
  return Object.assign(state, {
    origin: origin as BizUrl,
    browser,
    close: () => new Promise<void>((r) => server.close(() => r())),
  });
}
