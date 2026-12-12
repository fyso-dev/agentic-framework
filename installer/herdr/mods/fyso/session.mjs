// The person's session with one environment, for the Herdr shell (docs/herdr-shell.md,
// "Identity and access"). The same rule as the desktop app's panel window: one authority per
// environment, the one its gateway reports (D117). A local environment uses the web login with the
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
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clientFromEnv, sessionFiles } from "./gateway.mjs";
import { ensureTunnel, stopTunnel } from "./tunnel.mjs";
import { discover, forgetGrant, grantFiles, logout, markPending, readGrant, revoke, signIn as nativeSignIn, withGrantLock } from "./native-auth.mjs";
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

/** The project's admin user name, as copier.yml validates it. */
const ADMIN_USER = /^[a-zA-Z][a-zA-Z0-9_.-]{1,63}$/;
/** On a remote environment, the admin user read on that machine together with its password. */
let remoteUser = null;

/**
 * The project's panel password (D64, `mise run web-auth:password`), kept in memory only. On a remote
 * environment it is read on that machine through `hc exec --on`, in its interactive login shell
 * (mise is on the PATH only there), together with that project's `FYSO_ADMIN_USER`: the pair belongs
 * to the remote project, not to this computer. Only the command goes in argv; the values come back on stdout.
 */
function password() {
  if (cancelled()) return Promise.resolve({ kind: "failed" });
  const script = 'printf "%s\\n" "$FYSO_ADMIN_USER"; exec mise run -q web-auth:password';
  const [program, ...args] = remote
    ? ["hc", "exec", "--on", remote.machine, "--timeout", "60", "--", "sh", ...REMOTE_SHELL,
      remoteScript(["mise", "exec", "--", "sh", "-c", script], env.FYSO_HERDR_FOLDER)]
    : ["mise", "run", "-q", "web-auth:password"];
  return new Promise((resolve) => {
    execFile(program, args, { timeout: 60_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const text = String(stderr);
        return resolve(text.includes("is not stored") ? { kind: "not-stored" } : /shared (web )?login/.test(text) ? { kind: "shared" } : { kind: "failed" });
      }
      // An interactive remote shell may print its own noise first: the values are the last lines.
      const lines = String(stdout).split(/\r?\n/).filter(Boolean);
      const value = lines.at(-1) ?? "";
      const bytes = Buffer.byteLength(value);
      if (remote) {
        const user = lines.at(-2) ?? "";
        if (!ADMIN_USER.test(user)) return resolve({ kind: "failed" });
        remoteUser = user;
      }
      resolve(bytes > 0 && bytes <= 72 ? { kind: "read", password: value } : { kind: "failed" });
    });
  });
}

function openBrowser(url) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  return new Promise((resolve, reject) => execFile(command, [url], (error) => (error ? reject(error) : resolve())));
}

/**
 * The pending mark (native-auth.mjs `markPending`) of this helper's work on a remote environment:
 * a sign-in, and the status read it is followed by or that runs on its own. `forget` and sign-out
 * delete every mark of the environment, so once it is gone this process opens no tunnel, reads no
 * password and persists nothing more for the environment.
 */
let attempt = null;
const cancelled = () => attempt !== null && !existsSync(attempt);

/**
 * The session's generation (`epoch` in the environment's state file). Every sign-in, sign-out and
 * removal replaces it: a sign-in and a sign-out write a new random one, a removal deletes the state
 * with it. Random, not a counter, so a state deleted and created again never repeats a value an old
 * operation still holds. An operation takes it once when it starts (`capture`) and writes state,
 * jar or grant only while it is still the same (`current`), under the grant lock; a result that
 * comes back after it changed is dropped, even a successful one. `null`: this process was cancelled.
 */
let epoch;
const newEpoch = () => randomBytes(12).toString("hex");
const stale = () => retired() || (epoch !== undefined && (epoch === null || cancelled() || client.readState().epoch !== epoch));

/**
 * The environment was removed (`forget` writes `<id>.removed` before it revokes anything) and not
 * added again since: main.js deletes the mark when the person adds it again, and so does an explicit
 * sign-in requested after the removal (never one requested before it, see `advance`). Until then a
 * status read opens no tunnel and writes no state, whenever it started. `forget` itself still
 * revokes through the tunnel after writing the mark (gateway.mjs `revoker`).
 */
const retired = () => process.argv[2] !== "forget" && client !== null && existsSync(client.files.removed);

// A remote environment whose machine is gone from `hc` has no SSH target: only `forget` works then.
let client = null;
try {
  client = clientFromEnv(env, { tunnel: (options) => (cancelled() || retired() || stale() ? Promise.reject(new Error("cancelled")) : ensureTunnel(options)) });
} catch {}
const panel = client?.origin;
const remote = client?.remote ? JSON.parse(env.FYSO_HERDR_REMOTE) : null;

async function webLogin() {
  return signInToPanel(panel, env.FYSO_ADMIN_USER || "admin", {
    check: async (url) => {
      const answer = await client.url("GET", url, { follow: true });
      return { status: answer.status, url: answer.url };
    },
    password,
    // Over SSH the user is the remote project's own, read with its password (see `password`).
    login: async (url, body) => {
      const sent = remoteUser ? JSON.stringify({ ...JSON.parse(body), username: remoteUser }) : body;
      return (await client.url("POST", url, { body: sent })).status;
    },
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

/** The creation grant's one-use secret stays in the project's private local file. */
function panelGrantClaimSecret() {
  try {
    const saved = JSON.parse(readFileSync(join(process.cwd(), ".data", "ext", "biz", "panel-grant.json"), "utf8"));
    return typeof saved?.claimSecret === "string" && /^[A-Za-z0-9_-]{43}$/.test(saved.claimSecret) ? saved.claimSecret : null;
  } catch { return null; }
}

/** A bearer session (native sign-in over SSH): the extension's token, no cookies, no Biz profile. */
async function bearerStatus(saved) {
  const access = await client.request("GET", "/api/panel-access");
  let data = null;
  try { data = access.status === 200 ? JSON.parse(access.body) : null; } catch {}
  // A grant the extension no longer honours is gone (revoked or expired for good).
  if (access.status === 401) await withGrantLock(client.grant(), async () => { if (!stale()) forgetGrant(client.grant()); });
  const state = access.status === 401 ? "expired"
    : accessState({ access: { status: access.status, data }, biz: { connected: true }, previous: saved.state, hadBizCookie: false, signedOut: false });
  await saveState({ ...saved, state, signedOut: false });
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

/**
 * Takes the session's generation when an operation starts (once per process: the status read that
 * follows a sign-in keeps the sign-in's). A state without one gets one, so a removal that deletes
 * the state afterwards still changes it.
 */
async function capture() {
  if (epoch !== undefined) return;
  await withGrantLock(client.grant(), async () => {
    if (cancelled() || retired()) { epoch = null; return; }
    const saved = client.readState();
    if (typeof saved.epoch !== "string") { saved.epoch = newEpoch(); client.writeState(saved); }
    epoch = saved.epoch;
  });
}

/**
 * A sign-in as it was requested, before it waited for the jar lock (`signIn`): whether the
 * environment was already removed then, and its lifetime (`life`, gateway.mjs `writeState`).
 */
let requested = null;

/**
 * A sign-in or sign-out: a new generation, so every operation already running drops its result.
 * A sign-in (`revive`) requested after a removal is the person adding the environment back: only
 * it may delete the removed mark. A sign-in requested before a removal (the mark appeared, the
 * lifetime changed or its pending mark was cancelled while it waited), a sign-out of a removed
 * environment, or a sign-in a removal already cancelled writes nothing.
 */
async function advance(state, { revive = false } = {}) {
  await withGrantLock(client.grant(), async () => {
    const removedSince = requested !== null && ((!requested.removed && retired())
      || (requested.life !== undefined && client.readState().life !== requested.life));
    if (cancelled() || removedSince || (retired() && !(revive && requested?.removed))) { epoch = null; return; }
    rmSync(client.files.removed, { force: true });
    epoch = newEpoch();
    client.writeState({ ...state(client.readState()), epoch });
  });
}

/**
 * Writes the environment's state only while the generation this process took is still the current
 * one (and its remote work was not cancelled). Under the grant lock, so a sign-in, sign-out or
 * `forget` either changed it first (nothing is written) or replaces or deletes this state after.
 */
async function saveState(state) {
  await withGrantLock(client.grant(), async () => { if (!stale()) client.writeState({ ...state, epoch }); });
}

/**
 * A status read whose generation changed (a sign-in, sign-out or `forget` meanwhile). Every request
 * it sent has finished, so whatever they left is on disk now. `forget` deletes the state before the
 * jar and the tunnel: a state still there means its own cleanup has not run yet (or it was a sign-in
 * or sign-out, which own the jar); a state gone means it may have, so the jar and tunnel a late
 * request brought back are removed here.
 */
function dropped() {
  if (remote && !existsSync(client.files.state)) {
    client.forget();
    stopTunnel({ home: env.FYSO_HERDR_HOME, id: env.FYSO_HERDR_ENV });
  }
  return describe("signed-out", null);
}

async function status() {
  // Checked before the pending mark too, so a read that starts while `forget` runs takes none.
  if (retired()) return dropped();
  if (remote) attempt ??= markPending(client.grant());
  await capture();
  if (stale()) return dropped();
  const answer = await readStatus();
  return stale() ? dropped() : answer;
}

async function readStatus() {
  const saved = client.readState();
  let signedOut = saved.signedOut === true;
  if (remote && readGrant(client.grant())) return bearerStatus(saved);
  if (remote && !signedOut && (await discover(client.raw)).kind === "ok") {
    // Native sign-in is how this environment is entered over SSH; nothing silent to try.
    await saveState({ ...saved, state: "signed-out", signedOut: false });
    return describe("signed-out", null);
  }
  let access = await client.request("GET", "/api/panel-access");
  // The web login expired or never happened: sign in again silently, unless the person signed out.
  // In a managed environment (D117) this signs nobody in: only the person's Biz sign-in can.
  if (!signedOut && (access.status === 401 || (access.status >= 300 && access.status < 400))) {
    // A sign-out that started before this read holds the jar lock until it has written its state:
    // read the state again under the lock, so this read never signs back in after it.
    const relogged = await client.writing(async () => {
      if (stale() || client.readState().signedOut === true) return false;
      await webLogin();
      return true;
    });
    if (relogged) access = await client.request("GET", "/api/panel-access");
    else signedOut = true;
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
  const bizSession = ["fyso_biz_profile", "__Host-fyso_biz_profile", "__Secure-fyso_biz_profile"]
    .some((name) => client.hasCookie(name));
  await saveState({ state, signedOut, bizSession: bizSession || (saved.bizSession === true && state !== "signed-out") });
  return { ...describe(state, data), person };
}

/**
 * The attempt (its pending mark, on a remote environment) and its generation are registered before
 * the jar lock is awaited: a removal while the sign-in waits for another one's browser cancels it,
 * and `advance` checks both once the lock is taken, before anything is enabled.
 */
async function signIn() {
  if (remote) attempt = markPending(client.grant());
  await withGrantLock(client.grant(), async () => {
    requested = { removed: existsSync(client.files.removed), life: client.readState().life };
  });
  const outcome = await client.writing(establish);
  // A removed environment gets no status: it would write its state and open its tunnel again. The
  // status that follows a sign-in keeps the sign-in's pending mark, so a removal in between cancels it too.
  return outcome.result && outcome.result !== "removed" ? { ...outcome, ...(await status()) } : outcome;
}

/**
 * Over SSH: native sign-in when the environment offers it, else the project's password; else nothing.
 * The pending mark is taken before the first request, so a `forget` (or sign-out) at any point
 * cancels this attempt: no browser, no grant, no jar or state, no tunnel left for the environment.
 * It is removed when the helper exits, after the status read that follows.
 *
 * A cancelled or superseded attempt drops its result and cleans up only what is its own: the jar
 * and tunnel a late request brought back once `forget` deleted the state (as `dropped` does). A
 * state still there belongs to another generation (a sign-out, or the same environment added
 * again and read meanwhile) or to a `forget` whose own cleanup has not run yet: it is left alone.
 * Under the grant lock, so a new generation's state is either seen here or written after.
 */
async function establishRemote() {
  const mark = attempt ??= markPending(client.grant());
  const removed = async () => {
    if (existsSync(mark) && !stale()) return null;
    await withGrantLock(client.grant(), async () => {
      if (existsSync(client.files.state)) return;
      client.forget();
      stopTunnel({ home: env.FYSO_HERDR_HOME, id: env.FYSO_HERDR_ENV });
    });
    return { result: "removed" };
  };
  await advance((saved) => ({ ...saved, signedOut: false }), { revive: true });
  const found = await discover(client.raw);
  const early = await removed();
  if (early) return early;
  if (found.kind === "unavailable") return { result: "unreachable" };
  if (found.kind === "ok") {
    const outcome = await nativeSignIn({
      transport: client.raw, doc: found.doc, files: client.grant(), openBrowser, mark, current: () => !stale(),
      loopback: (state) => loopback({ state, timeoutMs: BIZ_SIGN_IN_MS, page: returnPage }),
    });
    const gone = await removed();
    if (gone) return gone;
    client.forget();
    return { result: outcome === "signed-in" ? "signed-in" : outcome === "unavailable" ? "unreachable" : "failed" };
  }
  // No native sign-in (404). A password project still has its web login; a managed one cannot be entered over SSH.
  const web = await webLogin();
  const gone = await removed();
  if (gone) return gone;
  if (web === "unreachable") return { result: "unreachable" };
  if (web === "refused" || web === "no-password" || web === "managed") return { result: "ssh-unavailable" };
  return { result: web };
}

async function establish() {
  const saved = client.readState();
  if (remote) return establishRemote();
  await advance((saved) => ({ ...saved, signedOut: false }), { revive: true });
  if (epoch === null) return { result: "removed" };
  // Managed (D117): straight to the Biz session; the local password is never read.
  const web = await webLogin();
  if (web === "unreachable") return { result: "unreachable" };
  if (web === "refused" || web === "no-password") return { result: web };
  const biz = await bizPanelSession(panel, env.FYSO_BIZ_URL || null, {
    claimSecret: async () => panelGrantClaimSecret(),
    request: async (url, method, options) => {
      const answer = await client.url(method, url, { follow: !options?.noRedirect, headers: options?.headers });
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

/**
 * The signed-out state and its new generation come first: a status read already in flight drops
 * whatever it gets back (a late 204 included), and one that starts later reads `signedOut` and sends
 * no login. Over SSH, `logout` also runs for every environment, with or without a grant: under the
 * grant lock it deletes the pending marks of the sign-ins and reads in flight.
 */
async function end() {
  await advance(() => ({ state: "signed-out", signedOut: true, bizSession: false }));
  if (remote) await logout({ transport: client.raw, files: client.grant() });
  if (!remote) await client.request("POST", "/api/ext/biz/profile/logout");
  await client.request("POST", "/api/session/logout");
  client.forget();
  return { result: "signed-out" };
}

/**
 * Removing a remote environment: mark it removed, revoke the grant (best effort, only with a
 * reachable target), stop its tunnel, delete its jar, state and grant. The local cleanup needs no
 * SSH target, so a machine no longer in `hc` can still be forgotten. "forgotten" only when the files
 * are really gone.
 *
 * The removed mark comes first and stays (see `retired`): a status read that starts while the
 * revocation is still pending, after its pending marks were cancelled, finds it and writes nothing.
 * It is written again under the grant lock, which is held from the revocation to the state's
 * deletion, so a sign-in that cleared it just before is cancelled by the revocation.
 */
async function forget() {
  const home = env.FYSO_HERDR_HOME;
  const id = env.FYSO_HERDR_ENV;
  const grant = grantFiles(home, id);
  const session = sessionFiles(home, id);
  const retire = () => {
    mkdirSync(session.dir, { recursive: true, mode: 0o700 });
    writeFileSync(session.removed, "", { mode: 0o600 });
  };
  retire();
  // Under the grant lock, so a renewal in flight cannot write the grant back after it is gone, and a
  // sign-in still waiting for the browser (another process) discards its grant when it completes.
  // State first (and with it the generation), then jar and tunnel: a status read cancelled meanwhile
  // relies on this order (`dropped`).
  const clear = async () => {
    retire();
    // The only use of the tunnel the removed mark allows (gateway.mjs `revoker`).
    try { await revoke({ transport: remote ? client.revoker : null, files: grant }); } catch { forgetGrant(grant); }
    rmSync(session.state, { force: true });
  };
  try { await withGrantLock(grant, clear); } catch { forgetGrant(grant); rmSync(session.state, { force: true }); }
  rmSync(session.jar, { force: true });
  if (env.FYSO_HERDR_REMOTE) stopTunnel({ home, id });
  const left = [grant.file, session.jar, session.state].some((file) => existsSync(file));
  return { result: left ? "failed" : "forgotten" };
}

const commands = { status, "sign-in": signIn, "sign-out": signOut, forget };
try {
  const command = commands[process.argv[2]];
  if (!command || (!client && command !== forget)) throw new Error("command");
  console.log(JSON.stringify(await command()));
} catch {
  console.log(JSON.stringify({ state: "unreachable", result: "failed" }));
  process.exitCode = 1;
} finally {
  if (attempt) rmSync(attempt, { force: true });
}
