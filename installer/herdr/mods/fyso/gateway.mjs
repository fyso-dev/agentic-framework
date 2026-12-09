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

// Files curl and this helper create are private to the person.
process.umask(0o077);

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MARK = "\n<<fyso-gateway>>";

/** Where this environment's jar lives; refuses an app home that is not given explicitly. */
export function sessionFiles(home, id) {
  if (typeof home !== "string" || !home.startsWith("/") || !ID.test(id ?? "")) throw new Error("session");
  const dir = join(home, "data", "fyso", "sessions");
  return { dir, jar: join(dir, `${id}.cookies`), state: join(dir, `${id}.state.json`) };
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
 * A client of one environment's gateway. `request(method, path, options)` answers
 * `{status, body, url}`; status 0 when the gateway did not answer. No Origin header is sent:
 * the browser guard refuses only a foreign Origin or a cross-site fetch.
 */
export function gateway({ home, id, panel, curl = "curl" }) {
  const files = sessionFiles(home, id);
  const origin = hostUrl(panel);
  // curl writes the whole jar when it exits, from what it read when it started: two writers at
  // once lose each other's cookies. So ordinary requests only read the jar, and the few that
  // establish or end a session write it inside `writing()`, one process at a time.
  let persist = false;

  function run(method, url, { body, follow = false, timeout = 15 } = {}) {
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

  return {
    files,
    origin,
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
    hasCookie(name) {
      try { return readFileSync(files.jar, "utf8").split("\n").some((line) => line.split("\t")[5] === name); } catch { return false; }
    },
    forget() {
      rmSync(files.jar, { force: true });
    },
    readState() {
      try { return JSON.parse(readFileSync(files.state, "utf8")); } catch { return {}; }
    },
    writeState(state) {
      ensureDir(files.dir);
      writeFileSync(files.state, JSON.stringify(state) + "\n", { mode: 0o600 });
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

/**
 * A loopback forwarder to one gateway host, for programs that only speak Bearer (the
 * `openmausbot` CLI): it accepts only `Authorization: Bearer <token>` (a fresh random one),
 * drops it and any cookie, adds the session's cookies read from the jar on each request and
 * streams the answer back without Set-Cookie. Listens on 127.0.0.1 only.
 */
export function forward({ target, jar }) {
  const upstream = new URL(target);
  const token = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const send = upstream.protocol === "https:" ? httpsRequest : httpRequest;
  // *.localhost names resolve to ::1 on some systems; the gateway listens on 127.0.0.1.
  const address = upstream.hostname.endsWith(".localhost") || upstream.hostname === "localhost" ? "127.0.0.1" : upstream.hostname;
  const server = createServer((req, res) => {
    const given = Buffer.from(String(req.headers.authorization ?? ""));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"unauthorized"}');
      return;
    }
    const headers = { ...req.headers };
    for (const key of ["authorization", "cookie", "host", "origin", "connection"]) delete headers[key];
    headers.host = upstream.host;
    let text = "";
    try { text = readFileSync(jar, "utf8"); } catch {}
    const cookies = cookieHeader(text, upstream.origin + (req.url ?? "/"));
    if (cookies) headers.cookie = cookies;
    const out = send({ host: address, port: upstream.port || (upstream.protocol === "https:" ? 443 : 80),
      servername: upstream.hostname, method: req.method, path: req.url, headers }, (answer) => {
      const back = { ...answer.headers };
      delete back["set-cookie"];
      res.writeHead(answer.statusCode ?? 502, back);
      answer.pipe(res);
    });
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
