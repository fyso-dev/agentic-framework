// One SSH tunnel per remote environment (docs/adr/0008-herdr-remote-environments-ssh.md, decision 3).
// Herdr has no port forwarding, so a small detached supervisor keeps
//   ssh -N -L <private dir>/s:127.0.0.1:<gateway port> <target>
// and restarts it when it drops. The local end is a Unix socket, not a TCP port: it lives in a
// directory only this user can enter (`mkdtemp`, 0700), under a parent no other user can replace
// entries of (`trustedDir`), so no other process can listen where a request is sent. Once the ssh that holds it is gone, a connection there is refused instead of reaching a
// process that took a released port, and a request in flight fails with the ssh connection that
// carries it. The socket is published only once this ssh has bound it (`-v`: "Local forwarding
// listening on path <p>" followed by "Entering interactive session.", see `forwardListening`),
// together with that ssh's pid, and unpublished when it exits. Helper processes are short-lived: they
// call `ensureTunnel`, which reuses the supervisor recorded in `data/fyso/tunnels/<id>.json` or starts
// one. No credential travels here: ssh authenticates with the person's own keys (BatchMode: it never
// prompts), and the tunnel carries what the gateway's login protects.
//
//   node tunnel.mjs serve <home> <id> <target> <remote port>     (started by ensureTunnel)
//   node tunnel.mjs stop <home> <id>
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, sep } from "node:path";
import { fileURLToPath } from "node:url";

process.umask(0o077);

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TARGET = /^[A-Za-z0-9_.@:%\[\]-]{1,255}$/;
/** A supervisor nobody asked for in this long exits and takes its ssh with it. */
export const IDLE_MS = 15 * 60 * 1000;

export function tunnelFiles(home, id) {
  if (typeof home !== "string" || !home.startsWith("/") || !ID.test(id ?? "")) throw new Error("tunnel");
  const dir = join(home, "data", "fyso", "tunnels");
  return { dir, state: join(dir, `${id}.json`), lock: join(dir, `${id}.lock`) };
}

/** The socket name inside the supervisor's private directory (`tunnelSocketDir`). */
const SOCKET_NAME = "s";

/**
 * The longest Unix socket path, in bytes, ssh can bind: `sun_path` is 104 bytes on macOS (108 on
 * Linux) including the terminating NUL. A longer `-L` path makes ssh exit 255 before it connects.
 */
export const SOCKET_PATH_MAX = 103;
const SOCKET_PREFIX = "fyso-tunnel-";
/** A short base for the private directory when the system temp dir is too deep for a socket path. */
const SHORT_TMP = "/tmp";

/**
 * Whether ssh can take `socket` as the local end of `-L <socket>:host:port` verbatim: absolute, no `:`
 * (the forward separator), whitespace, `%` (ssh expands `%` tokens in the path and exits 255 on an
 * unknown one) or `\` (ssh drops it as an escape), and short enough for `sun_path`.
 */
function sshSocketPath(socket) {
  return typeof socket === "string" && isAbsolute(socket) && !/[:\s%\\]/.test(socket) && Buffer.byteLength(socket) <= SOCKET_PATH_MAX;
}

/**
 * The real path of `dir` when no other user can replace its entries, or null. Every directory from
 * `/` down must belong to this user or root and be writable by nobody else, or carry the sticky bit
 * (like `/tmp`): in a directory others may write without it, another user can rename the private
 * directory away and put their own (with their own listener) at the same path after it was checked.
 * On macOS none of them may carry an ACL that allows anything (`aclGrants`).
 */
export function trustedDir(dir) {
  try {
    const real = realpathSync(dir);
    const uid = typeof process.getuid === "function" ? process.getuid() : null;
    let current = parse(real).root;
    const chain = [];
    for (const part of ["", ...real.slice(current.length).split(sep).filter(Boolean)]) {
      current = part ? join(current, part) : current;
      const st = lstatSync(current);
      if (!st.isDirectory()) return null;
      if (uid !== null && st.uid !== uid && st.uid !== 0) return null;
      if ((st.mode & 0o022) !== 0 && (st.mode & 0o1000) === 0) return null;
      chain.push(current);
    }
    return aclGrants(chain) ? null : real;
  } catch {
    return null;
  }
}

/**
 * Whether any of `dirs` carries an ACL entry that allows something (macOS only). The mode bits above
 * say nothing about ACLs: an `allow add_file,delete_child` entry lets another user replace entries of
 * a directory whose mode looks private. Any allow entry is refused rather than interpreted; deny-only
 * ACLs (like the home directory's `everyone deny delete`) narrow access and are fine. `ls -e` is the
 * system's own ACL reader; when it cannot answer, the directory is not trusted.
 */
export function aclGrants(dirs, platform = process.platform) {
  if (platform !== "darwin" || dirs.length === 0) return false;
  try {
    const out = execFileSync("/bin/ls", ["-lde", "--", ...dirs], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
    return /^\s*\d+: \S+ allow /m.test(out);
  } catch {
    return true;
  }
}

/**
 * A new private directory for one supervisor's local socket: `mkdtemp` creates it (mode 0700, a name
 * nobody can claim first) under the real path of the system temp dir, or under `/tmp` when the temp
 * dir is not trusted (`trustedDir`: another user could replace its entries) or its socket path would
 * be one ssh rejects or rewrites (too long, `:`, whitespace, `%` or `\`). The private directory keeps
 * the isolation either way; with no trusted parent there is no tunnel.
 */
export function tunnelSocketDir(base = tmpdir(), fallback = SHORT_TMP) {
  // mkdtemp appends six characters to the prefix.
  const usable = (dir) => dir && sshSocketPath(join(dir, `${SOCKET_PREFIX}XXXXXX`, SOCKET_NAME));
  let parent = trustedDir(base);
  if (!usable(parent)) parent = trustedDir(fallback);
  if (!usable(parent)) throw new Error("socket parent");
  const socket = join(mkdtempSync(join(parent, SOCKET_PREFIX)), SOCKET_NAME);
  if (!sshSocketPath(socket)) {
    rmSync(dirname(socket), { recursive: true, force: true });
    throw new Error("socket path");
  }
  return socket;
}

/**
 * Whether `socket` is a local end a request may use: an absolute path named like ours, in a
 * directory this user owns and nobody else can enter (no ACL grants either), inside a parent nobody else can replace
 * entries of (`trustedDir`), so only this user's ssh can listen there.
 */
export function privateSocket(socket) {
  if (typeof socket !== "string" || !isAbsolute(socket) || basename(socket) !== SOCKET_NAME) return false;
  try {
    const dir = lstatSync(dirname(socket));
    return dir.isDirectory() && (dir.mode & 0o077) === 0 && (typeof process.getuid !== "function" || dir.uid === process.getuid())
      && trustedDir(dirname(dirname(socket))) !== null && !aclGrants([dirname(socket)]);
  } catch {
    return false;
  }
}

/**
 * The ssh argv: the local end is a Unix socket (a stale one from a previous run is replaced, the new
 * one is 0600), no prompts, fail when the forward cannot be made, keep-alives, no connection sharing,
 * and `-v` so its stderr says when it listens on the local end (see `forwardListening`).
 */
export function tunnelArgv({ target, socket, remotePort }) {
  if (!TARGET.test(target ?? "") || target.startsWith("-")) throw new Error("ssh target");
  if (!sshSocketPath(socket)) throw new Error("socket");
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new Error("port");
  return ["-N", "-L", `${socket}:127.0.0.1:${remotePort}`, "-v",
    "-o", "StreamLocalBindUnlink=yes", "-o", "StreamLocalBindMask=0177",
    "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "StrictHostKeyChecking=accept-new",
    // A dedicated ssh, never a multiplexed one: with `ControlMaster auto` and a live master, ssh hands
    // the forward to that master and never logs the readiness lines `forwardListening` waits for. The
    // alias and the rest of its ssh_config still apply.
    "-o", "ControlMaster=no", "-o", "ControlPath=none",
    "--", target];
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function readTunnel(files) {
  try { return JSON.parse(readFileSync(files.state, "utf8")); } catch { return null; }
}

function writeTunnel(files, state) {
  ensureDir(files.dir);
  writeFileSync(files.state, JSON.stringify(state) + "\n", { mode: 0o600 });
}

/** Whether the state file is this supervisor's: only its owner rewrites or deletes it. */
export function ownsTunnel(files, pid = process.pid) {
  return readTunnel(files)?.pid === pid;
}

/** Deletes the state file only when `pid` owns it (another supervisor may have taken over). */
export function releaseTunnel(files, pid = process.pid) {
  if (ownsTunnel(files, pid)) rmSync(files.state, { force: true });
}

/**
 * A process's start time and command line (`ps`), or null when it is gone. Recorded with the
 * supervisor's pid, it tells a reused pid apart from the supervisor before anything signals it.
 */
export function processIdentity(pid) {
  if (!Number.isInteger(pid) || pid < 1) return null;
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-o", "command=", "-p", String(pid)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim();
    return out || null;
  } catch {
    return null;
  }
}

/** Whether `state.pid` is still the supervisor that recorded it: same start time and command line. */
function isSupervisor(state, deps) {
  return Boolean(state?.identity) && Number.isInteger(state.pid) && (deps.identity ?? processIdentity)(state.pid) === state.identity;
}

/** Sends SIGTERM to the recorded supervisor only after checking it is that supervisor. */
function signalSupervisor(state, deps = realDeps) {
  if (!isSupervisor(state, deps)) return false;
  try { process.kill(state.pid, "SIGTERM"); return true; } catch { return false; }
}

/**
 * Resolves true once `child` (ssh -v) listens on its local socket. The "Local forwarding listening on
 * path …" line alone proves nothing; "Entering interactive session." after it does: ssh logs it from
 * client_loop, which it reaches after setting up every forward, and with ExitOnForwardFailure a failed
 * bind is fatal before that. Resolves false on a bind error or exit.
 */
export function forwardListening(child, socket) {
  const announced = `Local forwarding listening on path ${socket}.`;
  return new Promise((resolve) => {
    let buffer = "";
    let pending = false;
    child.stderr?.on("data", (chunk) => {
      buffer = (buffer + chunk).slice(-4096);
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const raw of lines) {
        const text = raw.trim();
        if (text.endsWith(announced)) pending = true;
        else if (/cannot listen on path|cannot listen to port|Could not request local forwarding/.test(text)) { pending = false; resolve(false); }
        else if (pending && text.endsWith("Entering interactive session.")) resolve(true);
      }
    });
    child.once("exit", () => resolve(false));
    child.once("error", () => resolve(false));
  });
}

const realDeps = {
  spawn: nodeSpawn,
  identity: processIdentity,
  alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  reachable: (path) => new Promise((resolve) => {
    const socket = connect({ path }, () => { socket.destroy(); resolve(true); });
    socket.on("error", () => resolve(false));
    socket.setTimeout(1500, () => { socket.destroy(); resolve(false); });
  }),
  socket: tunnelSocketDir,
  /** Removes the private directory of a socket made by `tunnelSocketDir`, and nothing else. */
  dropSocket(socket) {
    if (privateSocket(socket) && basename(dirname(socket)).startsWith(SOCKET_PREFIX)) rmSync(dirname(socket), { recursive: true, force: true });
  },
};

/**
 * The supervisor loop: keep ssh running on one private local socket, restart it with a pause that
 * grows while ssh keeps dying at once, and stop when nobody has asked for the tunnel for IDLE_MS or
 * `stopped()` says so. Returns when it stops, after removing the socket's directory.
 */
export async function supervise({ files, target, remotePort, stopped = () => false, idleMs = IDLE_MS, registerMs = 10_000, onChild = () => {}, onSocket = () => {} }, deps = realDeps) {
  // Publish the socket only after ensureTunnel has recorded this supervisor (socket null): a socket
  // written first would be overwritten by that record. A late start never takes over: the state belongs to
  // whoever ensureTunnel recorded, when alive. Without a record in time (its caller died), go on.
  for (let waited = 0; ; waited += 50) {
    const current = readTunnel(files);
    if (current?.pid === process.pid) break;
    if (current && (deps.alive ?? realDeps.alive)(current.pid)) return;
    if (waited >= registerMs || stopped()) break;
    await (deps.sleep ?? realDeps.sleep)(50);
  }
  const identity = (deps.identity ?? (() => null))(process.pid);
  const socket = await deps.socket();
  onSocket(socket);
  try {
    let pause = 1000;
    for (let run = 0; ; run += 1) {
      if (stopped()) return;
      // After the first run, a state file that is not ours means another supervisor owns the tunnel.
      if (run > 0 && !ownsTunnel(files)) return;
      const startedAt = deps.now();
      // The published socket carries the pid of the ssh that holds it: callers use it only while that ssh lives.
      const record = (published, ssh) => writeTunnel(files, { pid: process.pid, ...(identity ? { identity } : {}), socket: published,
        ...(published && Number.isInteger(ssh) ? { ssh } : {}), target, remotePort, startedAt });
      // No socket until this ssh confirms it listens there.
      record(null);
      const child = deps.spawn("ssh", tunnelArgv({ target, socket, remotePort }), { stdio: ["ignore", "ignore", "pipe"] });
      onChild(child);
      let gone = false;
      const exited = new Promise((resolve) => { child.once("exit", resolve); child.once("error", resolve); }).then(() => { gone = true; });
      forwardListening(child, socket).then((listening) => {
        if (listening && !gone && !stopped() && ownsTunnel(files)) record(socket, child.pid);
      });
      let idle = false;
      const watch = (async () => {
        for (;;) {
          await deps.sleep(10_000);
          let touched = startedAt;
          try { touched = statSync(files.state).mtimeMs; } catch { return true; }
          if (stopped() || !ownsTunnel(files) || deps.now() - touched > idleMs) { idle = true; return true; }
        }
      })();
      const result = await Promise.race([exited.then(() => "exit"), watch.then(() => "idle")]);
      if (result === "idle" || idle) { child.kill?.(); return; }
      // ssh is gone: unpublish its socket at once (a connection there is refused until the next ssh).
      if (ownsTunnel(files)) record(null);
      if (stopped()) return;
      // ssh died at once (refused, unreachable): back off; otherwise the network dropped after a while.
      pause = deps.now() - startedAt < 3000 ? Math.min(pause * 2, 30_000) : 1000;
      await deps.sleep(pause);
    }
  } finally {
    deps.dropSocket?.(socket);
  }
}

/**
 * The local socket of this environment's tunnel (a path for `socketPath`), starting its supervisor
 * when none is alive. A request sent there reaches only this tunnel's ssh, or nothing.
 */
export async function ensureTunnel({ home, id, target, remotePort, script = fileURLToPath(import.meta.url), waitMs = 20_000 }, deps = realDeps) {
  const files = tunnelFiles(home, id);
  tunnelArgv({ target, socket: "/s", remotePort }); // validates both
  ensureDir(files.dir);
  // A recorded identity must still match: a reused pid is not the supervisor.
  const usable = (state) => state && state.target === target && state.remotePort === remotePort && deps.alive(state.pid)
    && (!state.identity || isSupervisor(state, deps));
  const touch = () => { try { const t = new Date(); utimesSync(files.state, t, t); } catch {} };
  const ready = async (limit) => {
    for (let waited = 0; waited <= limit; waited += 250) {
      const state = readTunnel(files);
      // The socket is bound to the ssh that confirmed it: once that ssh is gone, it is not used.
      if (usable(state) && (deps.private ?? privateSocket)(state.socket) && (!Number.isInteger(state.ssh) || deps.alive(state.ssh))
        && await deps.reachable(state.socket)) {
        touch();
        return state.socket;
      }
      if (waited < limit) await deps.sleep(250);
    }
    return null;
  };
  const first = readTunnel(files);
  if (usable(first)) {
    // A supervisor between two ssh runs answers within a few seconds.
    const socket = await ready(first.socket && await deps.reachable(first.socket) ? 0 : 6000);
    if (socket) return socket;
  }
  // One caller starts the supervisor; the others wait for it.
  let owner = false;
  try {
    mkdirSync(files.lock, { mode: 0o700 });
    owner = true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    try { if (deps.now() - statSync(files.lock).mtimeMs > 60_000) rmdirSync(files.lock); } catch {}
  }
  if (owner) {
    try {
      const again = readTunnel(files);
      if (!usable(again)) {
        if (again) signalSupervisor(again, deps);
        rmSync(files.state, { force: true });
        const child = deps.spawn(process.execPath, [script, "serve", home, id, target, String(remotePort)],
          { detached: true, stdio: "ignore", env: { ...process.env, NODE_NO_WARNINGS: "1" } });
        child.unref?.();
        // Record the new supervisor under the lock, before releasing it: a caller arriving now sees
        // it alive and waits for it however long it takes to start, instead of starting a second
        // one. The supervisor keeps this state (same pid) and rewrites it with its socket.
        if (Number.isInteger(child.pid)) {
          const identity = deps.identity?.(child.pid);
          writeTunnel(files, { pid: child.pid, ...(identity ? { identity } : {}), socket: null, target, remotePort, startedAt: deps.now() });
        }
      }
    } finally {
      try { rmdirSync(files.lock); } catch {}
    }
  }
  const socket = await ready(waitMs);
  if (!socket) throw Object.assign(new Error("tunnel"), { reason: "ssh" });
  return socket;
}

export function stopTunnel({ home, id }, deps = realDeps) {
  const files = tunnelFiles(home, id);
  const state = readTunnel(files);
  rmSync(files.state, { force: true });
  // Only the supervisor that wrote the state is signalled: a pid reused after a restart is left alone.
  if (state) signalSupervisor(state, deps);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, home, id, target, remotePort] = process.argv.slice(2);
  if (command === "serve") {
    const files = tunnelFiles(home, id);
    let stop = false;
    let ssh = null;
    let socket = null;
    const quit = () => { stop = true; try { ssh?.kill(); } catch {} releaseTunnel(files); realDeps.dropSocket(socket); process.exit(0); };
    process.on("SIGTERM", quit);
    process.on("SIGINT", quit);
    await supervise({ files, target, remotePort: Number(remotePort), stopped: () => stop,
      onChild: (child) => { ssh = child; }, onSocket: (path) => { socket = path; } });
    releaseTunnel(files);
  } else if (command === "stop") {
    stopTunnel({ home, id });
  }
}
