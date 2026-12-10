// The Herdr shell's only road to a project's services: the project's own gateway (Caddy), with
// this person's session, exactly as the web panel (docs/herdr-shell.md, "Identity and access").
// The gateway's login and the Biz policy (`authorize.caddy`) decide every request; this file
// only carries cookies. curl keeps the cookie jar (Netscape format, the same file herdr-chat
// reads); Herdr's own fetch cannot see Set-Cookie.
//
// The jar is per environment, under the Herdr app home (`data/fyso/sessions/<id>.cookies`,
// folder 0700, file 0600), never in a project. Nothing here prints a cookie, a password or a body.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { accessToken, grantFiles, readGrant, refresh, withGrantLock } from "./native-auth.mjs";
import { ensureTunnel, stopTunnel } from "./tunnel.mjs";

// Files curl and this helper create are private to the person.
process.umask(0o077);

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MARK = "\n<<fyso-gateway>>";

/** Where this environment's jar lives; refuses an app home that is not given explicitly. */
export function sessionFiles(home, id) {
  if (typeof home !== "string" || !home.startsWith("/") || !ID.test(id ?? "")) throw new Error("session");
  const dir = join(home, "data", "fyso", "sessions");
  // `removed`: the environment was removed (session.mjs `forget`) and not added again since.
  return { dir, jar: join(dir, `${id}.cookies`), state: join(dir, `${id}.state.json`), removed: join(dir, `${id}.removed`) };
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/** `panel.<domain>` of the panel URL, swapped for another host of the same gateway. */
export function hostUrl(panelUrl, host = "panel") {
  const url = new URL(panelUrl);
  if (!url.hostname.startsWith("panel.")) throw new Error("panel url");
  if (host !== "panel") url.hostname = `${host}.${url.hostname.slice("panel.".length)}`;
  return url.origin;
}

/**
 * The jar text after a response's Set-Cookie headers, in curl's Netscape format. Used for remote
 * environments, whose gateway is reached over a plain-HTTP tunnel: curl would drop a `Secure`
 * cookie there (Tinyauth sets it when the project's public scheme is https), so the helper records
 * the values itself and `cookieHeader` is asked for the public https address. `Max-Age<=0` or a past
 * `Expires` removes the cookie. Values are never printed.
 */
export function recordCookies(jarText, host, setCookies, now = Date.now()) {
  const lines = String(jarText ?? "").split(/\r?\n/).filter(Boolean);
  const key = (line) => {
    const [domain, , path, , , name] = (line.startsWith("#HttpOnly_") ? line.slice(10) : line).split("\t");
    return `${domain}\t${path}\t${name}`;
  };
  const kept = new Map(lines.filter((line) => !line.startsWith("#") || line.startsWith("#HttpOnly_")).map((line) => [key(line), line]));
  const header = lines.filter((line) => line.startsWith("# ") || line === "#");
  for (const raw of setCookies ?? []) {
    const parts = String(raw).split(";").map((part) => part.trim());
    const eq = parts[0].indexOf("=");
    if (eq <= 0) continue;
    const name = parts[0].slice(0, eq);
    const value = parts[0].slice(eq + 1);
    let domain = host.toLowerCase();
    let sub = "FALSE";
    let path = "/";
    let secure = "FALSE";
    let httpOnly = false;
    let expires = 0;
    let drop = false;
    for (const attribute of parts.slice(1)) {
      const [rawName, ...rest] = attribute.split("=");
      const field = rawName.toLowerCase();
      const given = rest.join("=");
      if (field === "domain" && given) { domain = `.${given.replace(/^\./, "").toLowerCase()}`; sub = "TRUE"; }
      else if (field === "path" && given.startsWith("/")) path = given;
      else if (field === "secure") secure = "TRUE";
      else if (field === "httponly") httpOnly = true;
      else if (field === "max-age" && /^-?\d+$/.test(given)) {
        if (Number(given) <= 0) drop = true; else expires = Math.floor(now / 1000) + Number(given);
      } else if (field === "expires" && !expires) {
        const time = Date.parse(given);
        if (Number.isFinite(time)) { if (time <= now) drop = true; else expires = Math.floor(time / 1000); }
      }
    }
    const line = `${httpOnly ? "#HttpOnly_" : ""}${domain}\t${sub}\t${path}\t${secure}\t${expires}\t${name}\t${value}`;
    if (drop) kept.delete(key(line)); else kept.set(key(line), line);
  }
  return [...header, ...kept.values()].join("\n") + "\n";
}

/**
 * `url` (resolved against `base`) as a URL of the gateway whose panel is `panelOrigin`: http(s), no
 * credentials, and `<domain>` or one of its hosts (`panel.`, `auth.`, `omb.`…). Anything else: null.
 */
export function gatewaySite(url, panelOrigin, base = undefined) {
  if (typeof url !== "string" || /[\\\u0000-\u001f\u007f]/.test(url)) return null;
  let address;
  try { address = new URL(url, base); } catch { return null; }
  const domain = new URL(panelOrigin).hostname.slice("panel.".length).toLowerCase();
  const host = address.hostname.toLowerCase();
  if (!["http:", "https:"].includes(address.protocol) || address.username || address.password) return null;
  return domain && (host === domain || host.endsWith(`.${domain}`)) ? address : null;
}

/**
 * A client of one environment's gateway. `request(method, path, options)` answers
 * `{status, body, url}`; status 0 when the gateway did not answer. No Origin header is sent:
 * the browser guard refuses only a foreign Origin or a cross-site fetch.
 */
function sendTunnelRequest(options, payload, saveCookies) {
  return new Promise((resolve) => {
    const failed = () => resolve({ status: 0, body: "" });
    const request = httpRequest(options, (answer) => {
      const chunks = [];
      answer.on("data", (chunk) => chunks.push(chunk));
      answer.once("error", failed);
      answer.once("end", async () => {
        await saveCookies(answer.headers["set-cookie"]);
        resolve({
          status: answer.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
          location: answer.headers.location,
        });
      });
    });
    request.once("timeout", () => request.destroy());
    request.once("error", failed);
    request.end(payload);
  });
}

/** The bytes a request sends: a POST always has a body (empty when none is given); JSON unless already text. */
function requestPayload(method, body) {
  if (body === undefined) return method === "POST" ? "" : undefined;
  return typeof body === "string" ? body : JSON.stringify(body);
}

export function gateway({ home, id, panel, curl = "curl", remote = null, tunnel = ensureTunnel }) {
  const files = sessionFiles(home, id);
  const origin = hostUrl(panel);
  // curl writes the whole jar when it exits, from what it read when it started: two writers at
  // once lose each other's cookies. So ordinary requests only read the jar, and the few that
  // establish or end a session write it inside `writing()`, one process at a time.
  let persist = false;
  const lifeOf = () => { try { return JSON.parse(readFileSync(files.state, "utf8")).life; } catch { return undefined; } };
  /**
   * The environment's lifetime when this client was made (`life` in its state file, see
   * `writeState`): kept across sign-ins and sign-outs, gone when `forget` deletes the state, new
   * when the environment is added again. An operation that started before a removal is refused
   * even after the environment was added back.
   */
  const born = lifeOf();
  /**
   * Whether this client may still open the tunnel or write the jar: the environment was not
   * removed (`<id>.removed`, written by session.mjs `forget` before it revokes anything) and is the
   * same one it was when the client was made.
   */
  const admitted = () => !existsSync(files.removed) && (born === undefined || lifeOf() === born);
  /**
   * The shared way to this environment's tunnel (sessions and services alike). A removed (or
   * re-added) environment opens none; only `forget`'s own revocation (`revoking`) may use the
   * tunnel after the removed mark is written. Checked again once the tunnel is up: `forget` writes
   * its mark before it stops the tunnel, so a tunnel started after that stop is seen here and, once
   * the state is gone (past the revocation), stopped.
   */
  async function openTunnel({ revoking = false } = {}) {
    if (!remote) throw new Error("remote");
    if (!revoking && !admitted()) throw new Error("removed");
    const port = await tunnel({ home, id, target: remote.target, remotePort: remote.port });
    if (!revoking && !admitted()) {
      if (!existsSync(files.state)) stopTunnel({ home, id });
      throw new Error("removed");
    }
    return port;
  }

  function run(method, url, options = {}) {
    if (remote) return viaTunnel(method, url, options);
    return runCurl(method, url, options);
  }

  function runCurl(method, url, { body, follow = false, timeout = 15 } = {}) {
    ensureDir(files.dir);
    const args = ["-sS", "--max-time", String(timeout), "-b", files.jar, ...(persist ? ["-c", files.jar] : []), "-o", "-",
      "-w", `${MARK}%{http_code} %{url_effective}`, "-H", "Accept: application/json"];
    if (follow) args.push("-L", "--max-redirs", "5");
    if (body !== undefined || method === "POST") {
      args.push("--data-binary", "@-");
      if (body !== undefined) args.push("-H", "Content-Type: application/json");
    }
    if (!["GET", "POST"].includes(method)) args.push("-X", method);
    args.push("--", url);
    return new Promise((resolve) => {
      const child = spawn(curl, args, { stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
      child.on("error", () => resolve({ status: 0, body: "", url }));
      child.on("close", () => {
        try { if (existsSync(files.jar)) chmodSync(files.jar, 0o600); } catch {}
        const at = out.lastIndexOf(MARK);
        if (at < 0) return resolve({ status: 0, body: "", url });
        const [code, effective] = out.slice(at + MARK.length).split(" ");
        resolve({ status: Number(code) || 0, body: out.slice(0, at), url: effective || url });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
    });
  }

  function persistTunnelCookies(hostname, setCookie) {
    // Use the grant lock so a response arriving after removal cannot recreate the jar.
    return withGrantLock(grantFiles(home, id), async () => {
      if (!admitted()) return;
      ensureDir(files.dir);
      let text = "";
      try { text = readFileSync(files.jar, "utf8"); } catch {}
      writeFileSync(files.jar, recordCookies(text, hostname, setCookie), { mode: 0o600 });
      try { chmodSync(files.jar, 0o600); } catch {}
    }).catch(() => null);
  }

  /** The tunnel request for `address`: loopback connection, the public address in the Host header. */
  function tunnelOptions(method, address, state, local, { timeout, headers, plain }) {
    const out = { host: "127.0.0.1", port: local, method, path: address.pathname + address.search,
      headers: { Host: address.host, Accept: "application/json", ...headers }, timeout: timeout * 1000 };
    if (state.token) out.headers.Authorization = `Bearer ${state.token}`;
    else if (!plain) {
      let text = "";
      try { text = readFileSync(files.jar, "utf8"); } catch {}
      // The gateway is plain HTTP behind the tunnel; the browser's address is the public one.
      const cookies = cookieHeader(text, `https://${address.host}${address.pathname}`);
      if (cookies) out.headers.Cookie = cookies;
    }
    if (state.payload !== undefined) {
      out.headers["Content-Type"] ??= "application/json";
      out.headers["Content-Length"] = Buffer.byteLength(state.payload);
    }
    return out;
  }

  /**
   * One request over the tunnel. Every request (the first, a retry after a 401, one after a renewal)
   * is checked right before it leaves: a removal that starts meanwhile sends nothing more. Only
   * `forget`'s revocation passes. The tunnel's port is asked for again each time too: after a
   * reconnect the supervisor publishes a new one, and the old one may by then belong to another
   * process that must not get a credential.
   */
  async function tunnelOnce(method, address, state, options) {
    let local;
    try { local = await openTunnel({ revoking: options.revoking }); } catch { return { status: 0, body: "" }; }
    if (!options.revoking && !admitted()) return { status: 0, body: "" };
    const saveCookies = (setCookie) =>
      persist && !state.token && !options.plain && setCookie ? persistTunnelCookies(address.hostname, setCookie) : null;
    return sendTunnelRequest(tunnelOptions(method, address, state, local, options), state.payload, saveCookies);
  }

  /** `tunnelOnce`, sent again once with a renewed token when the bearer grant's token is refused. */
  async function tunnelAuthorized(method, address, state, grant, options) {
    const answer = await tunnelOnce(method, address, state, options);
    if (!grant || answer.status !== 401 || !state.token) return answer;
    const renewed = await refresh({ transport: raw, files: grant, rejected: state.token });
    if (!renewed) return answer;
    state.token = renewed.access_token;
    return tunnelOnce(method, address, state, options);
  }

  /**
   * A remote environment (D113): the same request over this environment's SSH tunnel. The address
   * the person's browser would use stays in the URL and the Host header; only the connection goes to
   * the tunnel's loopback end. A bearer grant (native sign-in) replaces the cookie session. Only this
   * gateway's site is ever addressed: a URL or a redirect to another site is neither sent nor followed.
   */
  async function viaTunnel(method, url, { body, follow = false, timeout = 15, headers = {}, plain = false, revoking = false } = {}) {
    let address = gatewaySite(url, origin);
    if (!address) return { status: 0, body: "", url };
    const options = { timeout, headers, plain, revoking };
    const payload = requestPayload(method, body);
    const grant = !plain && readGrant(grantFiles(home, id)) ? grantFiles(home, id) : null;
    const state = { payload, token: grant ? await accessToken({ transport: raw, files: grant }) : null };
    for (let hops = 0; ; hops += 1) {
      const answer = await tunnelAuthorized(method, address, state, grant, options);
      const redirect = follow && hops < 5 && answer.status >= 300 && answer.status < 400;
      const next = redirect ? gatewaySite(answer.location, origin, address) : null;
      if (!next) return { status: answer.status, body: answer.body, url: address.href };
      address = next;
    }
  }

  /** The transport of native-auth.mjs: this gateway's panel host, no session of its own. */
  function raw(method, path, { body, headers } = {}) {
    return viaTunnel(method, origin + path, { body, headers, plain: true });
  }

  /** `raw` for session.mjs `forget` only: its revocation still reaches the extension after the removed mark. */
  function revoker(method, path, { body, headers } = {}) {
    return viaTunnel(method, origin + path, { body, headers, plain: true, revoking: true });
  }

  return {
    files,
    origin,
    remote: remote !== null,
    raw,
    revoker,
    admitted,
    /**
     * Whether this is still the environment of an established lifetime, the one the client was made
     * for: a client made before any state existed (or after a removal) has none to hold, so it refuses.
     */
    current: () => born !== undefined && admitted(),
    grant: () => grantFiles(home, id),
    async bearer() { const token = await accessToken({ transport: raw, files: grantFiles(home, id) }); return token; },
    tunnelPort: () => openTunnel(),
    /** `path` on the panel host, or on `host` (omb, dagu) of the same gateway. */
    request(method, path, options = {}) {
      const base = options.host ? hostUrl(panel, options.host) : origin;
      return run(method, base + path, options);
    },
    /** An absolute URL of this gateway's site (the web login, an OAuth callback). */
    url(method, url, options = {}) {
      return run(method, url, options);
    },
    async json(method, path, options = {}) {
      const answer = await this.request(method, path, options);
      if (answer.status < 200 || answer.status >= 300) {
        throw Object.assign(new Error("gateway"), { status: answer.status });
      }
      if (!answer.body) return null;
      return JSON.parse(answer.body);
    },
    /** Runs `job` with this process allowed to write the jar, holding the jar's lock. */
    async writing(job) {
      ensureDir(files.dir);
      const lock = `${files.jar}.lock`;
      for (let waited = 0; ; waited += 200) {
        try {
          mkdirSync(lock, { mode: 0o700 });
          break;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          // A sign-in waits at most five minutes for the browser; an older lock is left over.
          try { if (Date.now() - statSync(lock).mtimeMs > 6 * 60 * 1000) rmdirSync(lock); } catch {}
          if (waited > 7 * 60 * 1000) throw new Error("session busy");
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
      persist = true;
      try {
        return await job();
      } finally {
        persist = false;
        try { rmdirSync(lock); } catch {}
      }
    },
    profileCookie() {
      const panel = new URL(origin);
      const name = panel.protocol === "https:" ? "__Host-fyso_biz_profile" : "fyso_biz_profile";
      try {
        return readFileSync(files.jar, "utf8").split("\n").map((line) => line.split("\t"))
          .find(([host, subdomains, path, , , key]) => host.replace(/^#HttpOnly_/, "") === panel.hostname
            && subdomains === "FALSE" && path === "/" && key === name)?.[6];
      } catch { return undefined; }
    },
    hasCookie(name) {
      try { return readFileSync(files.jar, "utf8").split("\n").some((line) => line.split("\t")[5] === name); } catch { return false; }
    },
    forget() {
      rmSync(files.jar, { force: true });
    },
    readState() {
      try { return JSON.parse(readFileSync(files.state, "utf8")); } catch { return {}; }
    },
    /** Keeps the environment's `life` (see `born`); a state written where none exists starts a new one. */
    writeState(state) {
      ensureDir(files.dir);
      const life = lifeOf() ?? randomBytes(12).toString("hex");
      writeFileSync(files.state, JSON.stringify({ ...state, life }) + "\n", { mode: 0o600 });
    },
  };
}

/** The Cookie header a Netscape cookie jar (curl -c) sends to `url`; expired and foreign cookies left out. */
export function cookieHeader(jarText, url, now = Date.now()) {
  const target = new URL(url);
  const host = target.hostname.toLowerCase();
  const pairs = [];
  for (let line of String(jarText ?? "").split(/\r?\n/)) {
    if (line.startsWith("#HttpOnly_")) line = line.slice("#HttpOnly_".length);
    else if (!line || line.startsWith("#")) continue;
    const [domain, sub, path, secure, expires, name, value = ""] = line.split("\t");
    if (!domain || !name) continue;
    const bare = domain.replace(/^\./, "").toLowerCase();
    const matches = host === bare || (sub === "TRUE" && host.endsWith(`.${bare}`));
    if (!matches || !target.pathname.startsWith(path || "/")) continue;
    if (secure === "TRUE" && target.protocol !== "https:" && host !== "localhost" && !host.endsWith(".localhost")) continue;
    if (Number(expires) > 0 && Number(expires) * 1000 <= now) continue;
    pairs.push(`${name}=${value}`);
  }
  return pairs.join("; ");
}

function relayHeaders(source, upstream, cookieUrl, jar, token) {
  const headers = { ...source };
  for (const key of ["authorization", "cookie", "host", "origin", "connection"]) delete headers[key];
  headers.host = upstream.host;
  if (token) {
    headers.authorization = `Bearer ${token}`;
  } else {
    let text = "";
    try { text = readFileSync(jar, "utf8"); } catch {}
    const cookies = cookieHeader(text, cookieUrl);
    if (cookies) headers.cookie = cookies;
  }
  return headers;
}

function relayFailure(response, status, error) {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ error }));
}

/** The upstream answer's headers without Set-Cookie and Location (Location is validated apart). */
function relayedHeaders(source) {
  const headers = {};
  for (const [name, value] of Object.entries(source)) {
    if (name !== "set-cookie" && name !== "location") headers[name] = value;
  }
  return headers;
}

function relayResponse(answer, response, requestUrl) {
  const headers = relayedHeaders(answer.headers);
  if (answer.headers.location !== undefined) {
    const allowed = relayRedirect(answer.headers.location, requestUrl);
    // Only a path on the relay itself is handed back: never another origin, never a scheme-relative one.
    if (!isRelayPath(allowed)) {
      answer.resume();
      relayFailure(response, 502, "upstream_redirect");
      return;
    }
    headers.location = allowed;
  }
  response.writeHead(answer.statusCode ?? 502, headers);
  answer.pipe(response);
}

/** Whether `value` is a path of the relay's own origin: one leading "/", no backslash, no control character. */
function isRelayPath(value) {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") &&
    !/[\\\u0000-\u001f\u007f]/.test(value);
}

/**
 * The Location the relay may hand back for an upstream redirect: only an HTTP(S) URL of the
 * upstream's origin, resolved against the upstream URL of the request (so "next" and "?page=2"
 * keep their meaning) and always returned as a normalized path on the relay. Anything else: null.
 */
export function relayRedirect(location, base) {
  if (typeof location !== "string" || location === "" || /[\\\u0000-\u001f\u007f]/.test(location)) return null;
  let redirect;
  try { redirect = new URL(location, base); } catch { return null; }
  if (!["http:", "https:"].includes(redirect.protocol) || redirect.origin !== base.origin ||
    redirect.username || redirect.password || redirect.pathname.startsWith("//")) return null;
  return redirect.pathname + redirect.search + redirect.hash;
}

/** The upstream URL a relay request path names: a path of the upstream's own origin, or null. */
export function relayTarget(requestPath, upstream) {
  if (typeof requestPath !== "string" || !requestPath.startsWith("/") || requestPath.startsWith("//") ||
    /[\\\u0000-\u001f\u007f]/.test(requestPath)) return null;
  let address;
  try { address = new URL(requestPath, upstream); } catch { return null; }
  return address.origin === upstream.origin ? address : null;
}

/**
 * A loopback forwarder to one gateway host, for programs that only speak Bearer (the
 * `openmausbot` CLI): it accepts only `Authorization: Bearer <token>` (a fresh random one),
 * drops it and any cookie, adds the session's cookies read from the jar on each request and
 * streams the answer back without Set-Cookie. Listens on 127.0.0.1 only. `admit`, asked before
 * each request, refuses every request once it answers false. `connect.port` (a remote
 * environment's tunnel) is a function asked before each request: a reconnected tunnel listens on
 * a new port, and the old one may belong to another process by then.
 */
export function forward({ target, jar, connect = null, bearer = null, admit = () => true }) {
  const upstream = new URL(target);
  const token = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  // A remote environment (D113) is reached through its SSH tunnel: plain HTTP to the tunnel's loopback end.
  const send = connect || upstream.protocol !== "https:" ? httpRequest : httpsRequest;
  // *.localhost names resolve to ::1 on some systems; the gateway listens on 127.0.0.1.
  const address = connect ? "127.0.0.1" : upstream.hostname.endsWith(".localhost") || upstream.hostname === "localhost" ? "127.0.0.1" : upstream.hostname;
  const gatewayPort = upstream.port || (upstream.protocol === "https:" ? 443 : 80);
  const server = createServer(async (req, res) => {
    const given = Buffer.from(String(req.headers.authorization ?? ""));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"unauthorized"}');
      return;
    }
    // Checked on every request: the environment removed (or added again) meanwhile sends nothing.
    if (!admit()) {
      res.writeHead(410, { "Content-Type": "application/json" }).end('{"error":"removed"}');
      return;
    }
    // Only a path of the configured upstream leaves; host and port below are the configured ones.
    const requestUrl = relayTarget(req.url ?? "/", upstream);
    if (!requestUrl) {
      res.writeHead(400, { "Content-Type": "application/json" }).end('{"error":"invalid_path"}');
      return;
    }
    const requestPath = requestUrl.pathname + requestUrl.search;
    if (!isRelayPath(requestPath)) {
      res.writeHead(400, { "Content-Type": "application/json" }).end('{"error":"invalid_path"}');
      return;
    }
    const token = bearer ? await bearer().catch(() => null) : null;
    // Asked again after the token wait: a removal that started meanwhile sends nothing either.
    if (!admit()) {
      res.writeHead(410, { "Content-Type": "application/json" }).end('{"error":"removed"}');
      return;
    }
    const cookieUrl = `${connect ? "https:" : upstream.protocol}//${upstream.host}${requestPath}`;
    const headers = relayHeaders(req.headers, upstream, cookieUrl, jar, token);
    let port = null;
    if (connect) {
      try { port = await connect.port(); } catch {}
      if (!Number.isInteger(port) || !admit()) {
        res.writeHead(502, { "Content-Type": "application/json" }).end('{"error":"tunnel"}');
        return;
      }
    }
    const destinationPort = connect ? port : gatewayPort;
    const out = send({
      host: address, port: destinationPort, servername: upstream.hostname,
      method: req.method, path: requestPath, headers,
    }, (answer) => relayResponse(answer, res, requestUrl));
    out.on("error", () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
    req.pipe(out);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, token, close: () => { server.closeAllConnections?.(); server.close(); } });
    });
  });
}

/** The client a helper process uses: this environment's gateway, over its SSH tunnel when FYSO_HERDR_REMOTE says so. */
export function clientFromEnv(env = process.env, { tunnel = ensureTunnel } = {}) {
  let remote = null;
  if (env.FYSO_HERDR_REMOTE) {
    const value = JSON.parse(env.FYSO_HERDR_REMOTE);
    if (typeof value?.target !== "string" || !Number.isInteger(value.port)) throw new Error("remote");
    remote = { machine: typeof value.machine === "string" ? value.machine : null, target: value.target, port: value.port };
  }
  return gateway({ home: env.FYSO_HERDR_HOME, id: env.FYSO_HERDR_ENV, panel: env.FYSO_HERDR_PANEL, remote, tunnel });
}
