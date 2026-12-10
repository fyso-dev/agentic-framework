// The person's session with one environment, for the Herdr shell (docs/herdr-shell.md,
// "Identity and access"). The same rule as the desktop app's panel window: one authority per
// environment, the one its gateway reports (D115). A local environment uses the web login with the
// project's password; a managed one uses only the Biz panel session, through the extension's claim
// or loopback hand-off in the person's browser, and is never entered with the local password. The sign-in logic is the desktop app's own
// files (./shared, copied from installer/desktop by install.sh); this file only gives them a
// curl cookie jar, a loopback listener and the browser.
//
// Runs under the project's mise environment, in the project folder:
//   node session.mjs status | sign-in | sign-out
// with FYSO_HERDR_HOME (the Herdr app home), FYSO_HERDR_ENV (the environment id) and
// FYSO_HERDR_PANEL (its panel URL). Prints one JSON line; never a cookie or a password.
import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clientFromEnv } from "./gateway.mjs";
import { stopTunnel } from "./tunnel.mjs";
import { discover, forgetGrant, logout, readGrant, signIn as nativeSignIn } from "./native-auth.mjs";
import { accessState, REMOTE_SHELL, remoteScript } from "./lib.js";
import { signInToPanel } from "./shared/panel-sign-in.ts";
import { bizPanelSession, finishBizCallback } from "./shared/panel-biz-session.ts";
import { loopback } from "./shared/loopback.ts";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const BIZ_SIGN_IN_MS = 5 * 60 * 1000;

function strings() {
  const lang = /^en(?:\b|[_-])/i.test(env.LANG ?? "") ? "en" : "es";
  try { return JSON.parse(readFileSync(join(here, "locales", `${lang}.json`), "utf8")); } catch { return {}; }
}

/** The page the browser shows after the hand-off; plain text, no script. */
function returnPage(ok) {
  const s = strings();
  const text = (ok ? s["session.returnOk"] : s["session.returnFailed"]) ?? (ok ? "OK" : "Error");
  const escaped = text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  return `<!doctype html><meta charset="utf-8"><title>Fyso</title><body style="font-family:system-ui;padding:48px">${escaped}</body>`;
}

/**
 * The project's panel password (D64, `mise run web-auth:password`), kept in memory only. On a remote
 * environment it is read on that machine through `hc exec --on`, in its interactive login shell
 * (mise is on the PATH only there); only the command goes in argv, the password comes back on stdout.
 */
function password() {
  const [program, ...args] = remote
    ? ["hc", "exec", "--on", remote.machine, "--timeout", "60", "--", "sh", ...REMOTE_SHELL,
      remoteScript(["mise", "run", "-q", "web-auth:password"], env.FYSO_HERDR_FOLDER)]
    : ["mise", "run", "-q", "web-auth:password"];
  return new Promise((resolve) => {
    execFile(program, args, { timeout: 60_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const text = String(stderr);
        return resolve(text.includes("is not stored") ? { kind: "not-stored" } : /shared (web )?login/.test(text) ? { kind: "shared" } : { kind: "failed" });
      }
      const value = String(stdout).split(/\r?\n/).filter(Boolean).at(-1) ?? "";
      const bytes = Buffer.byteLength(value);
      resolve(bytes > 0 && bytes <= 72 ? { kind: "read", password: value } : { kind: "failed" });
    });
  });
}

function openBrowser(url) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  return new Promise((resolve, reject) => execFile(command, [url], (error) => (error ? reject(error) : resolve())));
}

const client = clientFromEnv(env);
const panel = client.origin;
const remote = client.remote ? JSON.parse(env.FYSO_HERDR_REMOTE) : null;

async function webLogin() {
  return signInToPanel(panel, env.FYSO_ADMIN_USER || "admin", {
    check: async (url) => {
      const answer = await client.url("GET", url, { follow: true });
      return { status: answer.status, url: answer.url };
    },
    password,
    login: async (url, body) => (await client.url("POST", url, { body })).status,
    read: async (url) => {
      const answer = await client.url("GET", url);
      return { status: answer.status, body: answer.body };
    },
  });
}

/** The jar's cookies the panel host receives, in the shape the shared sign-in code reads. Values stay in memory. */
function panelCookies() {
  let text = "";
  try { text = readFileSync(client.files.jar, "utf8"); } catch {}
  const host = new URL(panel).hostname.toLowerCase();
  return text.split(/\r?\n/).flatMap((line) => {
    if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
    else if (!line || line.startsWith("#")) return [];
    const [domain = "", sub, path, , , name, value = ""] = line.split("\t");
    const bare = domain.replace(/^\./, "").toLowerCase();
    const hostOnly = sub !== "TRUE";
    if (!name || !(host === bare || (!hostOnly && host.endsWith(`.${bare}`)))) return [];
    return [{ name, value, path, hostOnly, domain }];
  });
}

/** A bearer session (native sign-in over SSH): the extension's token, no cookies, no Biz profile. */
async function bearerStatus(saved) {
  const access = await client.request("GET", "/api/panel-access");
  let data = null;
  try { data = access.status === 200 ? JSON.parse(access.body) : null; } catch {}
  // A grant the extension no longer honours is gone (revoked or expired for good).
  if (access.status === 401) forgetGrant(client.grant());
  const state = access.status === 401 ? "expired"
    : accessState({ access: { status: access.status, data }, biz: { connected: true }, previous: saved.state, hadBizCookie: false, signedOut: false });
  client.writeState({ ...saved, state, signedOut: false });
  return describe(state, data);
}

function describe(state, data) {
  return {
    state, person: null,
    capabilities: state === "signed-in" ? data.capabilities : [],
    admin: data?.admin === true,
    departments: Array.isArray(data?.departments) ? data.departments.map((d) => ({ name: d.name, role: d.role?.name ?? null })) : [],
    policy: data?.policy?.preset ? { preset: data.policy.preset } : null,
  };
}

async function status() {
  const saved = client.readState();
  const signedOut = saved.signedOut === true;
  if (remote && readGrant(client.grant())) return bearerStatus(saved);
  if (remote && !signedOut && (await discover(client.raw)).kind === "ok") {
    // Native sign-in is how this environment is entered over SSH; nothing silent to try.
    client.writeState({ ...saved, state: "signed-out", signedOut: false });
    return describe("signed-out", null);
  }
  let access = await client.request("GET", "/api/panel-access");
  // The web login expired or never happened: sign in again silently, unless the person signed out.
  // In a managed environment (D115) this signs nobody in: only the person's Biz sign-in can.
  if (!signedOut && (access.status === 401 || (access.status >= 300 && access.status < 400))) {
    await client.writing(webLogin);
    access = await client.request("GET", "/api/panel-access");
  }
  let data = null;
  try { data = access.status === 200 ? JSON.parse(access.body) : null; } catch {}
  let biz = null;
  if (access.status === 200 && !data?.capabilities?.includes?.("app:panel")) {
    const answer = await client.request("GET", "/api/ext/biz/profile/status");
    try { biz = answer.status === 200 ? JSON.parse(answer.body) : null; } catch {}
  }
  const computed = accessState({ access: { status: access.status, data }, biz, previous: saved.state,
    hadBizCookie: saved.bizSession === true, signedOut });
  // Over SSH there is no Biz hand-off: a session the silent password login could not open is just signed out.
  const state = remote && computed === "expired" ? "signed-out" : computed;
  let person = null;
  if (state === "signed-in" || state === "no-access" || state === "revoked") {
    try {
      const auth = (await client.json("GET", "/api/session"))?.auth;
      if (auth?.authenticated) person = { name: auth.name || auth.username, email: auth.email || null, user: auth.username };
    } catch {}
  }
  const bizSession = ["fyso_biz_profile", "__Host-fyso_biz_profile", "__Secure-fyso_biz_profile"].some((name) => client.hasCookie(name));
  client.writeState({ state, signedOut, bizSession: bizSession || (saved.bizSession === true && state !== "signed-out") });
  return { ...describe(state, data), person };
}

async function signIn() {
  const outcome = await client.writing(establish);
  return outcome.result ? { ...outcome, ...(await status()) } : outcome;
}

/** Over SSH: native sign-in when the environment offers it, else the project's password; else nothing. */
async function establishRemote() {
  const found = await discover(client.raw);
  if (found.kind === "unavailable") return { result: "unreachable" };
  if (found.kind === "ok") {
    const outcome = await nativeSignIn({
      transport: client.raw, doc: found.doc, files: client.grant(), openBrowser,
      loopback: (state) => loopback({ state, timeoutMs: BIZ_SIGN_IN_MS, page: returnPage }),
    });
    client.forget();
    return { result: outcome === "signed-in" ? "signed-in" : outcome === "unavailable" ? "unreachable" : "failed" };
  }
  // No native sign-in (404). A password project still has its web login; a managed one cannot be entered over SSH.
  const web = await webLogin();
  if (web === "unreachable") return { result: "unreachable" };
  if (web === "refused" || web === "no-password" || web === "managed") return { result: "ssh-unavailable" };
  return { result: web };
}

async function establish() {
  const saved = client.readState();
  client.writeState({ ...saved, signedOut: false });
  if (remote) return establishRemote();
  // Managed (D115): straight to the Biz session; the local password is never read.
  const web = await webLogin();
  if (web === "unreachable") return { result: "unreachable" };
  if (web === "refused" || web === "no-password") return { result: web };
  const biz = await bizPanelSession(panel, env.FYSO_BIZ_URL || null, {
    request: async (url, method) => {
      const answer = await client.url(method, url, { follow: true });
      return { status: answer.status, body: answer.body };
    },
    // The browser hand-off ends at the extension's callback, in this jar (written: establish runs in writing()).
    finishCallback: (url) => finishBizCallback(url, panel, web === "managed", {
      cookies: async () => panelCookies(),
      get: async (callback) => (await client.url("GET", callback, { follow: true })).status,
    }),
    loopback: (expected) => loopback({ state: expected, timeoutMs: BIZ_SIGN_IN_MS, page: returnPage }),
    openBrowser,
  // Signing in again from a denied, revoked or expired session is a new login (another account, or
  // renewed consent): the previous Biz session is revoked first and never reused.
  }, { reauthorize: ["no-access", "revoked", "expired"].includes(saved.state) });
  return { result: biz };
}

async function signOut() {
  return client.writing(end);
}

async function end() {
  if (remote && readGrant(client.grant())) await logout({ transport: client.raw, files: client.grant() });
  if (!remote) await client.request("POST", "/api/ext/biz/profile/logout");
  await client.request("POST", "/api/session/logout");
  client.forget();
  client.writeState({ state: "signed-out", signedOut: true, bizSession: false });
  return { result: "signed-out" };
}

/** Removing a remote environment: revoke the grant (best effort), stop its tunnel, delete its jar, state and grant. */
async function forget() {
  if (remote && readGrant(client.grant())) await logout({ transport: client.raw, files: client.grant() });
  forgetGrant(client.grant());
  if (remote) stopTunnel({ home: env.FYSO_HERDR_HOME, id: env.FYSO_HERDR_ENV });
  client.forget();
  rmSync(client.files.state, { force: true });
  return { result: "forgotten" };
}

const commands = { status, "sign-in": signIn, "sign-out": signOut, forget };
try {
  const command = commands[process.argv[2]];
  if (!command) throw new Error("command");
  console.log(JSON.stringify(await command()));
} catch {
  console.log(JSON.stringify({ state: "unreachable", result: "failed" }));
  process.exitCode = 1;
}
