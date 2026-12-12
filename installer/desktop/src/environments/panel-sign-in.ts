// The panel opens inside the app, already signed in. Each environment's panel window keeps its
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
  | "unreachable";

export type SignInDeps = {
  /** A GET in the panel window's session, redirects followed: its status and where it ended. */
  readonly check: (url: string) => Promise<{ readonly status: number; readonly url: string }>;
  readonly password: () => Promise<PasswordRead>;
  /** HTTP status of the login POST in the panel window's session (which keeps its cookie). */
  readonly login: (url: string, body: string) => Promise<number>;
};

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

const ok = (status: number) => status >= 200 && status < 300;

function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

export async function signInToPanel(panelUrl: string, user: string, deps: SignInDeps): Promise<PanelSignIn> {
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
