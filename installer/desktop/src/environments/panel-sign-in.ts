// The panel opens inside the app, already signed in. Each environment has one authority (D115),
// which its gateway reports at /.well-known/fyso-auth: the local web login, or the managed-access
// extension (Fyso Business). Only a local environment is signed in with the project's password; a
// managed one is never, and its session comes from panel-biz-session.ts.
// Each environment's panel window keeps its
// own cookie session; before loading it, the app asks the panel whether that session is signed
// in and, if not, signs in through the web login's own API (Tinyauth's POST /api/user/login)
// with the password the project keeps (D64, the same read as "Copy password"). The password
// stays in memory: it is never logged, shown or written.
// Shared: the Herdr shell's session helper (installer/herdr/mods/fyso/session.mjs) runs this same
// file. Keep it dependency-free: Node built-ins and type-only imports, nothing else.
import type { PasswordRead } from "./password.ts";

export type PanelSignIn =
  /** The session was already signed in. */
  | "already"
  /** Signed in just now. */
  | "signed-in"
  /** No password to sign in with (shared login, none stored, unreadable): the login page shows. */
  | "no-password"
  /** The web login refused the password. */
  | "refused"
  /** The panel or the web login did not answer. */
  | "unreachable"
  /** The environment's access is managed (D115): no local sign-in, its own sign-in applies. */
  | "managed";

export type AuthMode = "local" | "managed";

export type SignInDeps = {
  /** A GET in the panel window's session, redirects followed: its status and where it ended. */
  readonly check: (url: string) => Promise<{ readonly status: number; readonly url: string }>;
  readonly password: () => Promise<PasswordRead>;
  /** HTTP status of the login POST in the panel window's session (which keeps its cookie). */
  readonly login: (url: string, body: string) => Promise<number>;
  /** A GET without redirects in the same session: status and body (the gateway's sign-in mode). */
  readonly read: (url: string) => Promise<{ readonly status: number; readonly body: string }>;
};

/** A page, not the gateway's JSON: the panel's own HTML. */
const htmlPage = (body: string) => /^\s*(<!doctype html|<html[\s>])/i.test(body);

/**
 * The environment's authority, as its gateway reports it (D115). A gateway older than D115 has only
 * the local login and no route of its own here, so the path falls through to the web login: 404,
 * a redirect that ends on the web login's page (signed out; `check` follows it), or the panel's own
 * HTML (signed in). Anything else unexpected is not a mode: null, and nothing signs in.
 */
export async function authMode(
  panelUrl: string, read: SignInDeps["read"], check?: SignInDeps["check"],
): Promise<AuthMode | null> {
  let url: string;
  try {
    url = new URL("/.well-known/fyso-auth", panelUrl).href;
  } catch {
    return null;
  }
  const answer = await read(url).catch(() => null);
  if (!answer) return null;
  if (answer.status === 404) return "local";
  // A redirect (or the opaque answer a client gives for one): local only if it lands on the web login.
  if (answer.status === 0 || (answer.status >= 300 && answer.status < 400)) {
    const auth = authOrigin(panelUrl);
    const landed = auth && check ? await check(url).catch(() => null) : null;
    if (!landed || !ok(landed.status)) return null;
    try {
      const at = new URL(landed.url);
      return at.origin === auth && at.pathname === "/login" ? "local" : null;
    } catch {
      return null;
    }
  }
  if (answer.status !== 200) return null;
  if (htmlPage(answer.body)) return "local";
  try {
    const mode: unknown = (JSON.parse(answer.body) as { mode?: unknown }).mode;
    return mode === "local" || mode === "managed" ? mode : null;
  } catch {
    return null;
  }
}

/** The web login next to the panel: http://panel.<domain>:<port> → http://auth.<domain>:<port>. */
export function authOrigin(panelUrl: string): string | null {
  try {
    const url = new URL(panelUrl);
    if (!url.hostname.startsWith("panel.")) return null;
    url.hostname = `auth.${url.hostname.slice("panel.".length)}`;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Whether `url` belongs to this environment's own site: the panel, the web login and the apps
 * behind the same gateway (Dagu, OMB, extensions), same scheme and port. Anything else opens in
 * the person's browser.
 */
export function inPanelSite(url: string, panelUrl: string): boolean {
  try {
    const target = new URL(url);
    const panel = new URL(panelUrl);
    if (!panel.hostname.startsWith("panel.")) return target.origin === panel.origin;
    const domain = panel.hostname.slice("panel.".length);
    return target.protocol === panel.protocol && target.port === panel.port && target.hostname.endsWith(`.${domain}`);
  } catch {
    return false;
  }
}

/** Start the Biz connection in the browser that will receive its callback cookie. */
export function isBizConnectionLogin(url: string, panelUrl: string): boolean {
  if (!inPanelSite(url, panelUrl)) return false;
  const panel = new URL(panelUrl);
  if (!panel.hostname.startsWith("panel.")) return false;
  const target = new URL(url);
  return target.hostname === `biz.${panel.hostname.slice("panel.".length)}` && target.pathname === "/login";
}

/**
 * Where the panel's window goes after a Biz sign-in that was asked to return somewhere: only inside
 * the environment's site, and never back to a sign-in route. Null otherwise.
 */
export function bizReturnTarget(returnTo: string | null, panelUrl: string): string | null {
  if (!returnTo || !URL.canParse(returnTo, panelUrl)) return null;
  const target = new URL(returnTo, panelUrl);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) return null;
  if (!inPanelSite(target.href, panelUrl) || isBizConnectionLogin(target.href, panelUrl)) return null;
  return /^\/(api\/ext|extensions)\/biz\//.test(target.pathname) ? null : target.href;
}

const ok = (status: number) => status >= 200 && status < 300;

function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

export async function signInToPanel(panelUrl: string, user: string, deps: SignInDeps): Promise<PanelSignIn> {
  // The mode comes first: a managed environment must never be entered with the local password.
  const mode = await authMode(panelUrl, deps.read, deps.check);
  if (!mode) return "unreachable";
  if (mode === "managed") return "managed";
  const before = await deps.check(panelUrl).catch(() => null);
  if (!before || before.status === 0) return "unreachable";
  // Signed out, the gateway sends the page to the web login, which answers 200 itself.
  if (ok(before.status) && sameHost(before.url, panelUrl)) return "already";
  const auth = authOrigin(panelUrl);
  if (!auth) return "no-password";
  const read = await deps.password().catch((): PasswordRead => ({ kind: "failed" }));
  if (read.kind !== "read") return "no-password";
  const status = await deps.login(`${auth}/api/user/login`, JSON.stringify({ username: user, password: read.password })).catch(() => 0);
  if (status === 0) return "unreachable";
  return ok(status) ? "signed-in" : "refused";
}
