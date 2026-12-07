// The person's session with one environment, for the Herdr shell (docs/herdr-shell.md,
// "Identity and access"). The same two sessions as the desktop app's panel window (D102, D104):
// the web login with the project's password, then the Biz panel session through the extension's
// claim or loopback hand-off in the person's browser. The sign-in logic is the desktop app's own
// files (./shared, copied from installer/desktop by install.sh); this file only gives them a
// curl cookie jar, a loopback listener and the browser.
//
// Runs under the project's mise environment, in the project folder:
//   node session.mjs status | sign-in | sign-out
// with FYSO_HERDR_HOME (the Herdr app home), FYSO_HERDR_ENV (the environment id) and
// FYSO_HERDR_PANEL (its panel URL). Prints one JSON line; never a cookie or a password.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gateway } from "./gateway.mjs";
import { accessState } from "./lib.js";
import { signInToPanel } from "./shared/panel-sign-in.ts";
import { bizPanelSession } from "./shared/panel-biz-session.ts";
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

/** The project's panel password (D64, `mise run web-auth:password`), kept in memory only. */
function password() {
  return new Promise((resolve) => {
    execFile("mise", ["run", "-q", "web-auth:password"], { timeout: 60_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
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

const client = gateway({ home: env.FYSO_HERDR_HOME, id: env.FYSO_HERDR_ENV, panel: env.FYSO_HERDR_PANEL });
const panel = client.origin;

async function webLogin() {
  return signInToPanel(panel, env.FYSO_ADMIN_USER || "admin", {
    check: async (url) => {
      const answer = await client.url("GET", url, { follow: true });
      return { status: answer.status, url: answer.url };
    },
    password,
    login: async (url, body) => (await client.url("POST", url, { body })).status,
  });
}

async function status() {
  const saved = client.readState();
  const signedOut = saved.signedOut === true;
  let access = await client.request("GET", "/api/panel-access");
  // The web login expired or never happened: sign in again silently, unless the person signed out.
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
  const state = accessState({ access: { status: access.status, data }, biz, previous: saved.state,
    hadBizCookie: saved.bizSession === true, signedOut });
  let person = null;
  if (state === "signed-in" || state === "no-access" || state === "revoked") {
    try {
      const auth = (await client.json("GET", "/api/session"))?.auth;
      if (auth?.authenticated) person = { name: auth.name || auth.username, email: auth.email || null, user: auth.username };
    } catch {}
  }
  const bizSession = client.hasCookie("fyso_biz_profile") || client.hasCookie("__Host-fyso_biz_profile");
  client.writeState({ state, signedOut, bizSession: bizSession || (saved.bizSession === true && state !== "signed-out") });
  return {
    state, person,
    capabilities: state === "signed-in" ? data.capabilities : [],
    admin: data?.admin === true,
    departments: Array.isArray(data?.departments) ? data.departments.map((d) => ({ name: d.name, role: d.role?.name ?? null })) : [],
    policy: data?.policy?.preset ? { preset: data.policy.preset } : null,
  };
}

async function signIn() {
  const outcome = await client.writing(establish);
  return outcome.result ? { ...outcome, ...(await status()) } : outcome;
}

async function establish() {
  client.writeState({ ...client.readState(), signedOut: false });
  const web = await webLogin();
  if (web === "unreachable") return { result: "unreachable" };
  if (web === "refused" || web === "no-password") return { result: web };
  const biz = await bizPanelSession(panel, env.FYSO_BIZ_URL || null, {
    request: async (url, method) => {
      const answer = await client.url(method, url, { follow: true });
      return { status: answer.status, body: answer.body };
    },
    loopback: (expected) => loopback({ state: expected, timeoutMs: BIZ_SIGN_IN_MS, page: returnPage }),
    openBrowser,
  });
  return { result: biz };
}

async function signOut() {
  return client.writing(end);
}

async function end() {
  await client.request("POST", "/api/ext/biz/profile/logout");
  await client.request("POST", "/api/session/logout");
  client.forget();
  client.writeState({ state: "signed-out", signedOut: true, bizSession: false });
  return { result: "signed-out" };
}

const commands = { status, "sign-in": signIn, "sign-out": signOut };
try {
  const command = commands[process.argv[2]];
  if (!command) throw new Error("command");
  console.log(JSON.stringify(await command()));
} catch {
  console.log(JSON.stringify({ state: "unreachable", result: "failed" }));
  process.exitCode = 1;
}
