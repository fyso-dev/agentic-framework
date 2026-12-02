// Signing in to Fyso Business as a native app (RFC 8252): dynamic client registration, PKCE S256
// and a one-shot loopback redirect, the mechanism Biz already offers and the Swift app uses.
// The person types their password in their own browser; the app only receives a code.
//
// One new public client per environment brought (ADR 0005), so each environment holds an
// independent connection that is renewed and revoked on its own. The grant this produces is the
// environment's own connection: the app reads the person's access with it, then hands it to the
// project and keeps nothing.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { BizUrl } from "./origin.ts";

export type Fetch = typeof fetch;

export type BizError =
  | "unreachable"
  | "oauth_not_supported"
  | "registration_failed"
  | "timeout"
  | "denied"
  | "invalid_callback"
  | "token_failed"
  | "cancelled";

export class BizFailure extends Error {
  readonly reason: BizError;
  constructor(reason: BizError) {
    super(reason);
    this.reason = reason;
  }
}

export type Metadata = {
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly registration_endpoint: string;
  readonly revocation_endpoint: string | null;
};

/**
 * The grant in fyso-ext-biz's own file format (`.data/ext/biz/oauth.json`, read by its
 * auth.cjs): `origin` must equal the extension's `biz_url` origin byte for byte.
 */
export type Grant = {
  readonly origin: BizUrl;
  readonly clientId: string;
  readonly accessToken: string;
  readonly refreshToken: string | null;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
  readonly connectedAt: string;
};

const TIMEOUT = 15_000;

async function request(url: string, init: RequestInit, transport: Fetch): Promise<Response> {
  try {
    return await transport(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    throw new BizFailure("unreachable");
  }
}

async function body(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await response.json();
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Biz's authorization server metadata; every endpoint must belong to the Biz origin. */
export async function metadata(origin: BizUrl, transport: Fetch = fetch): Promise<Metadata> {
  const response = await request(`${origin}/.well-known/oauth-authorization-server`, {}, transport);
  const meta = response.ok ? await body(response) : null;
  const methods = meta?.code_challenge_methods_supported;
  if (!meta || !Array.isArray(methods) || !methods.includes("S256")) throw new BizFailure("oauth_not_supported");
  const sameOrigin = (key: string): string => {
    const value = meta[key];
    let ok = false;
    try {
      ok = typeof value === "string" && new URL(value).origin === origin;
    } catch {
      ok = false;
    }
    if (!ok) throw new BizFailure("oauth_not_supported");
    return value as string;
  };
  let revocation: string | null = null;
  try {
    revocation = meta.revocation_endpoint === undefined ? null : sameOrigin("revocation_endpoint");
  } catch {
    revocation = null; // revocation is best effort; a foreign endpoint is simply not used
  }
  return {
    authorization_endpoint: sameOrigin("authorization_endpoint"),
    token_endpoint: sameOrigin("token_endpoint"),
    registration_endpoint: sameOrigin("registration_endpoint"),
    revocation_endpoint: revocation,
  };
}

/** Registered without a port: RFC 8252 lets the client use any port on 127.0.0.1 at runtime. */
export const REDIRECT_URI = "http://127.0.0.1/callback";

export async function register(meta: Metadata, clientName: string, transport: Fetch = fetch): Promise<string> {
  const response = await request(
    meta.registration_endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [REDIRECT_URI],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
    transport,
  );
  const clientId = response.ok ? (await body(response))?.client_id : null;
  if (typeof clientId !== "string" || !clientId) throw new BizFailure("registration_failed");
  return clientId;
}

export type Pkce = { readonly verifier: string; readonly challenge: string };

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/** The environment's connection is the extension's agent scope, `mcp`, and nothing more. */
export const SCOPE = "mcp";

export function authorizeUrl(meta: Metadata, clientId: string, redirectUri: string, state: string, challenge: string): string {
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export type Callback = { readonly kind: "code"; readonly code: string } | { readonly kind: "failed"; readonly reason: BizError };

export type Loopback = {
  readonly redirectUri: string;
  /** Settles once: the first GET /callback, the timeout, or cancel. The listener is closed by then. */
  readonly result: Promise<Callback>;
  readonly cancel: () => void;
};

/**
 * A listener on 127.0.0.1 at an ephemeral port that accepts exactly one GET /callback, checks
 * its `state`, answers with a short page and closes. Anything else gets 404 and changes nothing.
 */
export function loopback(options: {
  /** The state to accept; a function when it is known only after the listener has its address. */
  state: string | (() => string | null);
  timeoutMs: number;
  page: (ok: boolean) => string;
}): Promise<Loopback> {
  return new Promise((resolve, reject) => {
    let settle!: (value: Callback) => void;
    const result = new Promise<Callback>((r) => (settle = r));
    let done = false;
    let accepted = false;
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (accepted || req.method !== "GET" || url.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain", Connection: "close" });
        res.end("Not found");
        return;
      }
      accepted = true; // exactly one callback, even if a second arrives before this one is answered
      const q = url.searchParams;
      const code = q.get("code");
      const outcome: Callback =
        q.get("state") !== (typeof options.state === "function" ? options.state() : options.state) || !q.get("state")
          ? { kind: "failed", reason: "invalid_callback" }
          : q.get("error")
            ? { kind: "failed", reason: "denied" }
            : code && code.length < 2000
              ? { kind: "code", code }
              : { kind: "failed", reason: "invalid_callback" };
      const page = options.page(outcome.kind === "code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close", "Content-Length": Buffer.byteLength(page) });
      res.end(page, () => finish(outcome));
    });
    const timer = setTimeout(() => finish({ kind: "failed", reason: "timeout" }), options.timeoutMs);
    function finish(outcome: Callback): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      settle(outcome);
    }
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ redirectUri: `http://127.0.0.1:${port}/callback`, result, cancel: () => finish({ kind: "failed", reason: "cancelled" }) });
    });
  });
}

export async function exchange(
  meta: Metadata,
  origin: BizUrl,
  params: { clientId: string; code: string; redirectUri: string; verifier: string },
  transport: Fetch = fetch,
  now: () => number = Date.now,
): Promise<Grant> {
  const response = await request(
    meta.token_endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: params.code,
        redirect_uri: params.redirectUri,
        client_id: params.clientId,
        code_verifier: params.verifier,
      }).toString(),
    },
    transport,
  );
  const token = response.ok ? await body(response) : null;
  if (!token || typeof token.access_token !== "string" || String(token.token_type).toLowerCase() !== "bearer") throw new BizFailure("token_failed");
  const at = now();
  return {
    origin,
    clientId: params.clientId,
    accessToken: token.access_token,
    refreshToken: typeof token.refresh_token === "string" ? token.refresh_token : null,
    expiresAt: at + Math.max(60, Number(token.expires_in) || 3600) * 1000,
    connectedAt: new Date(at).toISOString(),
  };
}

/** RFC 7009 revocation of a grant nobody will use. Best effort: false when it did not happen. */
export async function revoke(meta: Metadata, grant: Grant, transport: Fetch = fetch): Promise<boolean> {
  if (!meta.revocation_endpoint) return false;
  const token = grant.refreshToken ?? grant.accessToken;
  const hint = grant.refreshToken ? "refresh_token" : "access_token";
  try {
    const response = await request(
      meta.revocation_endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, token_type_hint: hint, client_id: grant.clientId }).toString(),
      },
      transport,
    );
    return response.ok;
  } catch {
    return false;
  }
}

export type SignInDeps = {
  readonly origin: BizUrl;
  readonly clientName: string;
  readonly timeoutMs: number;
  /** Hands the authorization URL to the system browser. */
  readonly open: (url: string) => Promise<void>;
  readonly page: (ok: boolean) => string;
  readonly transport?: Fetch;
  /** Called once the listener exists, so the caller can cancel the wait. */
  readonly onWaiting?: (cancel: () => void, url: string) => void;
};

/** The whole sign-in: metadata, a new client, the browser, the callback, the code exchange. */
export async function signIn(deps: SignInDeps): Promise<{ grant: Grant; meta: Metadata }> {
  const transport = deps.transport ?? fetch;
  const meta = await metadata(deps.origin, transport);
  const clientId = await register(meta, deps.clientName, transport);
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = pkce();
  const listener = await loopback({ state, timeoutMs: deps.timeoutMs, page: deps.page });
  const url = authorizeUrl(meta, clientId, listener.redirectUri, state, challenge);
  deps.onWaiting?.(listener.cancel, url);
  // A browser that would not open leaves the wait running: "reopen" and the timeout's message apply.
  await deps.open(url).catch(() => {});
  const callback = await listener.result;
  if (callback.kind === "failed") throw new BizFailure(callback.reason);
  const grant = await exchange(meta, deps.origin, { clientId, code: callback.code, redirectUri: listener.redirectUri, verifier }, transport);
  return { grant, meta };
}
