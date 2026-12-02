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

/**
 * The person's own panel session (fyso-ext-biz's `framework_access`), asked in the same browser
 * tab right after the environment's connection, so opening the panel in the app later needs no
 * second trip to the browser. A grant of its own: Biz rotates refresh tokens, so one grant has
 * one owner (the environment's agent, or the person's panel session).
 */
export const PANEL_SCOPE = "framework_access";

export function authorizeUrl(meta: Metadata, clientId: string, redirectUri: string, state: string, challenge: string, scope: string = SCOPE): string {
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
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
  /**
   * After a code arrives, where to send the browser next instead of the page (a redirect), or
   * null for the page. The code is delivered either way; a failure here only shows the page.
   */
  next?: () => Promise<string | null>;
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
      const answer = async () => {
        const next = outcome.kind === "code" && options.next ? await options.next().catch(() => null) : null;
        if (next) {
          res.writeHead(302, { Location: next, "Cache-Control": "no-store", Connection: "close", "Content-Length": 0 });
          return res.end(() => finish(outcome));
        }
        const page = options.page(outcome.kind === "code");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close", "Content-Length": Buffer.byteLength(page) });
        res.end(page, () => finish(outcome));
      };
      void answer();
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
  /** Also ask for the person's panel session (PANEL_SCOPE) in the same tab, right after. */
  readonly panel?: boolean;
};

export type SignedIn = {
  readonly grant: Grant;
  readonly meta: Metadata;
  /**
   * The person's panel session grant, when it was asked and given (null otherwise). It arrives on
   * its own: nothing waits for it but the hand-off to the environment, and the sign-in never
   * fails for it.
   */
  readonly panel: Promise<Grant | null>;
  /** Stops waiting for the panel session's callback. */
  readonly cancelPanel: () => void;
};

/** The whole sign-in: metadata, a new client, the browser, the callback, the code exchange. */
export async function signIn(deps: SignInDeps): Promise<SignedIn> {
  const transport = deps.transport ?? fetch;
  const meta = await metadata(deps.origin, transport);
  const clientId = await register(meta, deps.clientName, transport);
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = pkce();
  // The panel session's authorization, prepared when the first code arrives: the same tab goes
  // on to it, so the person answers both in one trip to the browser.
  let second: { listener: Loopback; state: string; verifier: string } | null = null;
  const next = deps.panel
    ? async () => {
        const panelState = randomBytes(24).toString("base64url");
        const panelPkce = pkce();
        const listener = await loopback({ state: panelState, timeoutMs: deps.timeoutMs, page: deps.page });
        second = { listener, state: panelState, verifier: panelPkce.verifier };
        return authorizeUrl(meta, clientId, listener.redirectUri, panelState, panelPkce.challenge, PANEL_SCOPE);
      }
    : undefined;
  const listener = await loopback({ state, timeoutMs: deps.timeoutMs, page: deps.page, ...(next ? { next } : {}) });
  const url = authorizeUrl(meta, clientId, listener.redirectUri, state, challenge);
  deps.onWaiting?.(listener.cancel, url);
  // A browser that would not open leaves the wait running: "reopen" and the timeout's message apply.
  await deps.open(url).catch(() => {});
  const callback = await listener.result;
  if (callback.kind === "failed") {
    (second as { listener: Loopback } | null)?.listener.cancel();
    throw new BizFailure(callback.reason);
  }
  const grant = await exchange(meta, deps.origin, { clientId, code: callback.code, redirectUri: listener.redirectUri, verifier }, transport);
  const pending = second as { listener: Loopback; verifier: string } | null;
  return {
    grant,
    meta,
    panel: panelGrant(pending, { meta, origin: deps.origin, clientId, transport }),
    cancelPanel: () => pending?.listener.cancel(),
  };
}

/** The panel session's grant from the second callback, or null: refused, cancelled, timed out or not exchanged. */
async function panelGrant(
  second: { listener: Loopback; verifier: string } | null,
  ctx: { meta: Metadata; origin: BizUrl; clientId: string; transport: Fetch },
): Promise<Grant | null> {
  if (!second) return null;
  const callback = await second.listener.result;
  if (callback.kind !== "code") return null;
  try {
    return await exchange(ctx.meta, ctx.origin, { clientId: ctx.clientId, code: callback.code, redirectUri: second.listener.redirectUri, verifier: second.verifier }, ctx.transport);
  } catch {
    return null;
  }
}
