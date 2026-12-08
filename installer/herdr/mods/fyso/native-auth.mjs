// Native sign-in to a remote environment (docs/adr/0008-herdr-remote-environments-ssh.md,
// decision 4, and the bearer slot of docs/extensions-contract.md). The managed-access extension of
// the environment publishes `GET /.well-known/fyso-native-sign-in`; this file signs the person in
// to the identity provider it names with PKCE S256 and a one-shot loopback redirect in the system
// browser, then trades the code, at the extension, for an opaque token bound to THIS environment.
// The helper never holds a token of the identity provider itself.
//
// Everything that touches the network goes through an injected `transport(method, path, {body,
// headers}) -> {status, body}` (the environment's gateway through its SSH tunnel), so a request
// body (the code, the verifier, a refresh token) is never in argv. The grant is one file per
// environment under the Herdr app home: `data/fyso/grants/<env-id>.json`, folder 0700, file 0600.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const DISCOVERY_PATH = "/.well-known/fyso-native-sign-in";
const REFRESH_SKEW_MS = 30_000;

export function grantFiles(home, id) {
  if (typeof home !== "string" || !home.startsWith("/") || !ID.test(id ?? "")) throw new Error("grant");
  const dir = join(home, "data", "fyso", "grants");
  return { dir, file: join(dir, `${id}.json`) };
}

export function readGrant(files) {
  try {
    const grant = JSON.parse(readFileSync(files.file, "utf8"));
    return typeof grant?.access_token === "string" && grant.access_token ? grant : null;
  } catch {
    return null;
  }
}

export function writeGrant(files, grant) {
  mkdirSync(files.dir, { recursive: true, mode: 0o700 });
  chmodSync(files.dir, 0o700);
  const temp = `${files.file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(grant) + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, files.file);
}

export function forgetGrant(files) {
  rmSync(files.file, { force: true });
}

/** PKCE (RFC 7636) S256 verifier, challenge and an OAuth state. */
export function pkce(random = randomBytes) {
  const verifier = random(48).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: random(24).toString("base64url"),
  };
}

const safePath = (value) => typeof value === "string" && /^\/[A-Za-z0-9._~\/-]*$/.test(value) && !value.startsWith("//") && !value.includes("..");
const loopbackHost = (host) => host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost");

/** The discovery document, or null when it is not one this client accepts (wrong version, foreign endpoint, odd paths). */
export function validDiscovery(doc) {
  if (!doc || typeof doc !== "object" || doc.version !== 1) return null;
  let issuer;
  let endpoint;
  try {
    issuer = new URL(doc.issuer);
    endpoint = new URL(doc.authorization_endpoint);
  } catch {
    return null;
  }
  // The browser goes to the identity provider only: https, or a loopback host for development.
  if (!(issuer.protocol === "https:" || (issuer.protocol === "http:" && loopbackHost(issuer.hostname)))) return null;
  if (endpoint.origin !== issuer.origin) return null;
  if (typeof doc.client_id !== "string" || !/^[\x21-\x7e]{1,200}$/.test(doc.client_id)) return null;
  if (typeof doc.scope !== "string" || !/^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/.test(doc.scope) || doc.scope.length > 200) return null;
  if (!safePath(doc.token_path) || !safePath(doc.logout_path)) return null;
  const organization = doc.organization === undefined ? null : doc.organization;
  if (organization !== null && !(typeof organization === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(organization))) return null;
  return {
    organization,
    issuer: issuer.origin, authorization_endpoint: endpoint.href, client_id: doc.client_id,
    scope: doc.scope, token_path: doc.token_path, logout_path: doc.logout_path,
  };
}

/** `none` (404: no native sign-in here), `ok` with the document, or `unavailable` (anything else). */
export async function discover(transport) {
  const answer = await transport("GET", DISCOVERY_PATH, {}).catch(() => ({ status: 0, body: "" }));
  if (answer.status === 404) return { kind: "none" };
  if (answer.status !== 200) return { kind: "unavailable" };
  let doc = null;
  try { doc = validDiscovery(JSON.parse(answer.body)); } catch {}
  return doc ? { kind: "ok", doc } : { kind: "unavailable" };
}

export function authorizeUrl(doc, { redirectUri, state, challenge }) {
  const url = new URL(doc.authorization_endpoint);
  for (const [key, value] of Object.entries({
    response_type: "code", client_id: doc.client_id, redirect_uri: redirectUri, scope: doc.scope,
    state, code_challenge: challenge, code_challenge_method: "S256",
  })) url.searchParams.set(key, value);
  // fyso.biz asks for the organization on the authorization request of framework_access.
  if (doc.organization) url.searchParams.set("organization", doc.organization);
  return url.href;
}

function tokens(answer, previous, now) {
  if (answer.status < 200 || answer.status >= 300) return null;
  let data;
  try { data = JSON.parse(answer.body); } catch { return null; }
  if (typeof data?.access_token !== "string" || !data.access_token || data.token_type?.toLowerCase?.() !== "bearer") return null;
  const seconds = Number(data.expires_in);
  return {
    ...previous,
    access_token: data.access_token,
    refresh_token: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : previous?.refresh_token ?? null,
    expires_at: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000,
  };
}

/**
 * The whole sign-in: loopback listener, system browser, code, token at the extension, grant file.
 * `loopback({state})` is shared/loopback.ts; `openBrowser(url)` opens the system browser.
 * Returns "signed-in" | "unavailable" | "failed" | "denied" | "timeout" | "cancelled".
 */
export async function signIn({ transport, doc, files, loopback, openBrowser, now = Date.now, random = randomBytes }) {
  const secrets = pkce(random);
  const listener = await loopback(() => secrets.state);
  let outcome;
  try {
    await openBrowser(authorizeUrl(doc, { redirectUri: listener.redirectUri, state: secrets.state, challenge: secrets.challenge }));
    outcome = await listener.result;
  } catch {
    listener.cancel();
    return "failed";
  }
  if (outcome.kind !== "code") return { denied: "denied", timeout: "timeout", cancelled: "cancelled" }[outcome.reason] ?? "failed";
  const answer = await transport("POST", doc.token_path, {
    body: JSON.stringify({ code: outcome.code, code_verifier: secrets.verifier, redirect_uri: listener.redirectUri }),
  }).catch(() => ({ status: 0, body: "" }));
  const grant = tokens(answer, { token_path: doc.token_path, logout_path: doc.logout_path }, now());
  if (!grant) return answer.status === 0 ? "unavailable" : "failed";
  writeGrant(files, grant);
  return "signed-in";
}

/** Trades the refresh token for a new pair; the old grant is kept when the extension refuses for another reason than "invalid". */
export async function refresh({ transport, files, now = Date.now }) {
  const grant = readGrant(files);
  if (!grant?.refresh_token || !safePath(grant.token_path)) return null;
  const answer = await transport("POST", grant.token_path, {
    body: JSON.stringify({ grant_type: "refresh_token", refresh_token: grant.refresh_token }),
  }).catch(() => ({ status: 0, body: "" }));
  const next = tokens(answer, grant, now());
  if (next) { writeGrant(files, next); return next; }
  if (answer.status === 400 || answer.status === 401 || answer.status === 403) forgetGrant(files);
  return null;
}

/** The access token to send, refreshed first when it expires within the skew; null without a usable grant. */
export async function accessToken({ transport, files, now = Date.now }) {
  const grant = readGrant(files);
  if (!grant) return null;
  if (!grant.expires_at || grant.expires_at - REFRESH_SKEW_MS > now()) return grant.access_token;
  return (await refresh({ transport, files, now }))?.access_token ?? null;
}

/** Revokes the token at the extension (best effort) and deletes the grant. */
export async function logout({ transport, files }) {
  const grant = readGrant(files);
  if (grant && safePath(grant.logout_path)) {
    await transport("POST", grant.logout_path, { headers: { Authorization: `Bearer ${grant.access_token}` }, body: "{}" }).catch(() => null);
  }
  forgetGrant(files);
}
