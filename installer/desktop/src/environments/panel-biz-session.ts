// A panel with Fyso Business-managed access needs a second session besides the web login's: the
// Biz extension's panel session, which a person opens by signing in to Fyso Business. The app's
// window has no Biz session; the person's browser has it (and their SSO). So the window asks the
// extension for the sign-in address with a loopback redirect (RFC 8252), the browser signs in
// there, the code comes back to the app's one-shot listener and the window brings it to the
// extension's own callback, which holds the PKCE verifier and checks the binding cookie the
// window received (fyso-ext-biz docs/integration.md, "Fyso desktop app"). Before that, the window
// claims the grant the person gave in the create's browser tab, when the app left one: the first
// open of a new environment needs no browser at all.
// Shared: the Herdr shell's session helper (installer/herdr/mods/fyso/session.mjs) runs this same
// file. Keep it dependency-free: Node built-ins and type-only imports, nothing else.

export type BizPanelSession =
  /** The window already had a panel session. */
  | "already"
  /** Signed in with the grant the person gave when the environment was created. */
  | "claimed"
  /** Signed in just now through the browser. */
  | "signed-in"
  /** This panel has no Biz-managed access, or its extension predates the handoff. */
  | "unsupported"
  /** The browser sign-in was refused, cancelled or timed out. */
  | "cancelled"
  /** The extension answered something unexpected, or the callback refused the code. */
  | "failed"
  /** The panel did not answer. */
  | "unreachable"
  /** A new sign-in needed the previous session ended, and the extension did not confirm it: nothing started. */
  | "logout-failed";

export type LoopbackListener = {
  readonly redirectUri: string;
  readonly result: Promise<{ readonly kind: "code"; readonly code: string } | { readonly kind: "failed"; readonly reason: string }>;
  readonly cancel: () => void;
};

export type BizSessionDeps = {
  /** A request in the panel window's session (its cookies kept). */
  readonly request: (url: string, method: "GET" | "POST", options?: {
    readonly headers?: Readonly<Record<string, string>>;
    /** Reject redirects when sending a local secret. */
    readonly noRedirect?: boolean;
  }) => Promise<{ readonly status: number; readonly body: string }>;
  /** Read the per-grant secret from this environment's private local panel-grant file. */
  readonly claimSecret?: () => Promise<string | null>;
  /** Complete the callback in Electron and check that it replaced the panel session cookie. */
  readonly finishCallback: (url: string) => Promise<{ readonly status: number; readonly cookieChanged: boolean }>;
  /** A one-shot listener on 127.0.0.1 that accepts the callback carrying the state `expected()` returns. */
  readonly loopback: (expected: () => string | null) => Promise<LoopbackListener>;
  readonly openBrowser: (url: string) => Promise<void>;
};

const ok = (status: number) => status >= 200 && status < 300;

/** Only a known panel-origin URL is eligible to receive a local, per-grant claim secret. */
function trustedPanelUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && url.hostname.toLowerCase().startsWith("panel.")
      && !url.username && !url.password ? url : null;
  } catch { return null; }
}

/** A cookie the panel origin receives, as the window's session lists it (Electron's, or a curl jar line). */
export type PanelCookie = {
  readonly name: string;
  readonly value: string;
  readonly path?: string;
  readonly hostOnly?: boolean;
  readonly domain?: string;
};

/**
 * The extension's panel session cookie among those the panel origin receives: host-only on the
 * panel (`__Host-` over https). A managed environment's session (D115) covers every host of the
 * environment, so OpenMausBot gets it too: a cookie for the environment's domain (`__Secure-` over
 * https) counts as well.
 */
export function bizSessionCookie(cookies: readonly PanelCookie[], panelUrl: string, managed: boolean): string | undefined {
  const panel = new URL(panelUrl);
  const name = panel.protocol === "https:" ? "__Host-fyso_biz_profile" : "fyso_biz_profile";
  const names = managed ? [name, name.replace(/^__Host-/, "__Secure-")] : [name];
  const domain = panel.hostname.slice("panel.".length);
  return cookies.find((cookie) => names.includes(cookie.name) && cookie.path === "/"
    && (cookie.hostOnly || (managed && cookie.domain?.replace(/^\./, "") === domain)))?.value;
}

/**
 * The `finishCallback` of BizSessionDeps for a client that lists its cookies: completes the
 * extension's callback in the panel session and checks that it replaced the session cookie.
 * Shared by the desktop panel window and the Herdr shell's cookie jar.
 */
export async function finishBizCallback(
  url: string, panelUrl: string, managed: boolean,
  deps: { readonly cookies: () => Promise<readonly PanelCookie[]>; readonly get: (url: string) => Promise<number> },
): Promise<{ readonly status: number; readonly cookieChanged: boolean }> {
  const before = bizSessionCookie(await deps.cookies(), panelUrl, managed);
  const status = await deps.get(url);
  const after = ok(status) ? bizSessionCookie(await deps.cookies(), panelUrl, managed) : undefined;
  return { status, cookieChanged: Boolean(after && after !== before) };
}

/** What a form of the extension's sign-in page asks for. */
export type BizSignInForm = {
  /**
   * Biz must show its consent screen: a renewal, or another account. Without it Biz approves the
   * desktop's loopback redirect on the browser's live session, handing back the same account.
   */
  readonly consent: boolean;
  /** Where the person was sent from, not validated (panel-sign-in.ts `bizReturnTarget`). */
  readonly returnTo: string | null;
};

/**
 * The sign-in page's forms (sign in, renew, use another account) target these routes on the panel's
 * own origin. Null for any other address, or a query the app would not carry to the browser sign-in.
 */
export function bizSignInForm(url: string, panelUrl: string): BizSignInForm | null {
  if (!URL.canParse(url)) return null;
  const target = new URL(url);
  const route = /^\/api\/ext\/biz\/profile\/(login|switch-account)$/.exec(target.pathname)?.[1];
  if (!route || target.origin !== new URL(panelUrl).origin) return null;
  for (const [name, value] of target.searchParams) {
    if (name !== "return_to" && !(name === "consent" && value === "1" && route === "login")) return null;
  }
  const consent = route === "switch-account" || target.searchParams.get("consent") === "1";
  return { consent, returnTo: target.searchParams.get("return_to") };
}

/**
 * The extension's own web sign-in heading to Biz (its callback is the panel's): the sign-in page
 * redirects there by itself in a managed environment. Inside the app's window it is a dead end,
 * since Google refuses embedded browsers. The web login's authorization has another callback.
 */
export function isBizWebAuthorization(url: string, panelUrl: string, bizUrl: string | null): boolean {
  const page = authorizePage(url, bizUrl);
  return !!page && new URL(page).searchParams.get("redirect_uri") === `${new URL(panelUrl).origin}/extensions/biz/oauth/callback`;
}

/** The extension's sign-in page, held on its button: with an `error` it never goes on to Biz by itself. */
export function bizSignInPage(panelUrl: string, returnTo: string | null): string {
  const page = new URL("/extensions/biz/sign-in?error=desktop_sign_in", panelUrl);
  if (returnTo) page.searchParams.set("return_to", returnTo);
  return page.href;
}

function json(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The Biz authorization page the extension answered, only on Biz's own origin when the app knows it. */
function authorizePage(value: unknown, bizUrl: string | null): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.pathname !== "/oauth/authorize") return null;
    if (bizUrl) return url.origin === new URL(bizUrl).origin ? url.href : null;
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

type BrowserHandoff = { state: string; code: string } |
  { failure: "failed" | "unsupported" | "unreachable" | "cancelled" };

async function browserHandoff(origin: string, bizUrl: string | null, deps: BizSessionDeps, consent: boolean): Promise<BrowserHandoff> {
  let expected: string | null = null;
  const listener = await deps.loopback(() => expected).catch(() => null);
  if (!listener) return { failure: "failed" };
  const started = await deps.request(`${origin}/api/ext/biz/profile/handoff?redirect_uri=${encodeURIComponent(listener.redirectUri)}`, "POST").catch(() => null);
  const answer = started && ok(started.status) ? json(started.body) : null;
  const page = authorizePage(answer?.url, bizUrl);
  if (!started || !page || typeof answer?.state !== "string" || !answer.state) {
    listener.cancel();
    // An extension without the handoff answers its unknown route with 404 or 405.
    if (!started || started.status === 0) return { failure: "unreachable" };
    return { failure: [404, 405].includes(started.status) ? "unsupported" : "failed" };
  }
  expected = answer.state;
  // The hand-off takes no consent parameter: the app adds what the extension adds to its own redirect.
  const destination = new URL(page);
  if (consent) destination.searchParams.set("prompt", "consent");
  await deps.openBrowser(destination.href).catch(() => listener.cancel());
  const result = await listener.result;
  return result.kind === "code" ? { state: answer.state, code: result.code } : { failure: "cancelled" };
}

export async function bizPanelSession(
  panelUrl: string, bizUrl: string | null, deps: BizSessionDeps, { reauthorize = false, consent = false } = {},
): Promise<BizPanelSession> {
  let origin: string;
  try {
    origin = new URL(panelUrl).origin;
  } catch {
    return "unsupported";
  }
  const readStatus = () => deps.request(`${origin}/api/ext/biz/profile/status`, "GET").catch(() => null);
  const connected = (reply: Awaited<ReturnType<typeof readStatus>>) =>
    !!reply && ok(reply.status) && json(reply.body)?.connected === true;
  const status = await readStatus();
  if (!status || status.status === 0) return "unreachable";
  // 404: no Biz-managed access here (the extension answers the status route only with it).
  if (!ok(status.status)) return status.status === 404 ? "unsupported" : "failed";
  if (connected(status)) {
    // A session whose consent Biz asks to renew is not a session: it needs a new authorization.
    const access = await deps.request(`${origin}/api/panel-access`, "GET").catch(() => null);
    const renew = !!access && ok(access.status) && json(access.body)?.reauthorizeRequired === true;
    if (!reauthorize && !renew) return "already";
    // A new sign-in never keeps the previous identity: the callback refuses another subject while
    // the old session is there, and a denied account must not outlive the switch (D115). Only a
    // confirmed logout lets the new sign-in start: otherwise no browser opens and the person retries.
    const logout = await deps.request(`${origin}/api/ext/biz/profile/logout`, "POST").catch(() => null);
    // Only a successful status that says `connected: false` confirms it: an error is not a logout.
    const after = await readStatus();
    const signedOut = !!after && ok(after.status) && json(after.body)?.connected === false;
    if (!logout || !ok(logout.status) || !signedOut) return "logout-failed";
  } else if (!reauthorize) {
    // The grant the person gave in the create's browser tab, left for the extension: no browser now.
    const trustedPanel = trustedPanelUrl(panelUrl);
    const secret = trustedPanel?.origin === origin ? await deps.claimSecret?.().catch(() => null) : null;
    const claimUrl = trustedPanel?.origin === origin ? `${origin}/api/ext/biz/profile/handoff/claim` : "";
    const validSecret = typeof secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(secret);
    const claimed = validSecret
      ? await deps.request(claimUrl, "POST", {
        headers: { "X-Fyso-Grant-Claim": secret },
        noRedirect: true,
      }).catch(() => null)
      : null;
    if (claimed?.status === 204 && connected(await readStatus())) return "claimed";
  }

  const handoff = await browserHandoff(origin, bizUrl, deps, consent);
  if ("failure" in handoff) return handoff.failure;
  const query = new URLSearchParams({ state: handoff.state, code: handoff.code }).toString();
  const finished = await deps.finishCallback(`${origin}/extensions/biz/oauth/callback?${query}`).catch(() => null);
  if (!finished || finished.status === 0) return "unreachable";
  if (!ok(finished.status) || !finished.cookieChanged) return "failed";
  return connected(await readStatus()) ? "signed-in" : "failed";
}
