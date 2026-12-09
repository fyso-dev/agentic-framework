// One SSH tunnel per remote environment (docs/adr/0008-herdr-remote-environments-ssh.md, decision 3).
// Herdr has no port forwarding, so a small detached supervisor keeps
//   ssh -N -L 127.0.0.1:<ephemeral>:127.0.0.1:<gateway port> <target>
// and restarts it when it drops. The local port is published only once this ssh has bound it (`-v`:
// "Local forwarding listening on 127.0.0.1 port <n>" followed by "Entering interactive session.", see
// `forwardListening`), together with that ssh's pid, and unpublished when it exits, so a probe or a
// request never reaches another process that holds the port. Helper processes are short-lived: they
// call `ensureTunnel`, which reuses the supervisor recorded in `data/fyso/tunnels/<id>.json` or starts
// one. The local end binds loopback only. No credential travels here: ssh authenticates with the person's own keys
// (BatchMode: it never prompts), and the tunnel carries what the gateway's login protects.
//
//   node tunnel.mjs serve <home> <id> <target> <remote port>     (started by ensureTunnel)
//   node tunnel.mjs stop <home> <id>
import { execFileSync, spawn as nodeSpawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { join } from "node:path";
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

/**
 * The ssh argv: loopback-only local end, no prompts, fail when the forward cannot be made, keep-alives,
 * no connection sharing, and `-v` so its stderr says when it listens on the local end (see `forwardListening`).
 */
export function tunnelArgv({ target, localPort, remotePort }) {
  if (!TARGET.test(target ?? "") || target.startsWith("-")) throw new Error("ssh target");
  for (const port of [localPort, remotePort]) if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port");
  return ["-N", "-L", `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`, "-v",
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
 * Resolves true once `child` (ssh -v) holds the listener on 127.0.0.1:<localPort>, not another process
 * that already had the port. OpenSSH logs "Local forwarding listening on …" *before* bind() and listen()
 * (channels.c), so that line alone proves nothing. Only after it, "Entering interactive session." does:
 * ssh logs it from client_loop, which it reaches after setting up every forward, and with
 * ExitOnForwardFailure a failed bind is fatal before that. Resolves false on a bind error or exit.
 */
export function forwardListening(child, localPort) {
  const announced = `Local forwarding listening on 127.0.0.1 port ${localPort}.`;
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
        else if (/\bbind \[?127\.0\.0\.1\]?:/.test(text) || /cannot listen to port/.test(text)) { pending = false; resolve(false); }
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
  reachable: (port) => new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => { socket.destroy(); resolve(true); });
    socket.on("error", () => resolve(false));
    socket.setTimeout(1500, () => { socket.destroy(); resolve(false); });
  }),
  freePort: () => new Promise((resolve, reject) => {
    const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  }),
};

/**
 * The supervisor loop: keep ssh running, restart it with a growing pause, pick a new local port when
 * ssh dies at once (the port was taken), and stop when nobody has asked for the tunnel for IDLE_MS
 * or `stopped()` says so. Returns when it stops.
 */
export async function supervise({ files, target, remotePort, stopped = () => false, idleMs = IDLE_MS, registerMs = 10_000, onChild = () => {} }, deps = realDeps) {
  // Publish the port only after ensureTunnel has recorded this supervisor (port null): a port written
  // first would be overwritten by that record. A late start never takes over: the state belongs to
  // whoever ensureTunnel recorded, when alive. Without a record in time (its caller died), go on.
  for (let waited = 0; ; waited += 50) {
    const current = readTunnel(files);
    if (current?.pid === process.pid) break;
    if (current && (deps.alive ?? realDeps.alive)(current.pid)) return;
    if (waited >= registerMs || stopped()) break;
    await (deps.sleep ?? realDeps.sleep)(50);
  }
  const identity = (deps.identity ?? (() => null))(process.pid);
  let localPort = await deps.freePort();
  let pause = 1000;
  for (let run = 0; ; run += 1) {
    if (stopped()) return;
    // After the first run, a state file that is not ours means another supervisor owns the tunnel.
    if (run > 0 && !ownsTunnel(files)) return;
    const startedAt = deps.now();
    // The published port carries the pid of the ssh that holds it: callers use it only while that ssh lives.
    const record = (port, ssh) => writeTunnel(files, { pid: process.pid, ...(identity ? { identity } : {}), port,
      ...(port && Number.isInteger(ssh) ? { ssh } : {}), target, remotePort, startedAt });
    // No port until this ssh confirms it listens there.
    record(null);
    const child = deps.spawn("ssh", tunnelArgv({ target, localPort, remotePort }), { stdio: ["ignore", "ignore", "pipe"] });
    onChild(child);
    let gone = false;
    const exited = new Promise((resolve) => { child.once("exit", resolve); child.once("error", resolve); }).then(() => { gone = true; });
    forwardListening(child, localPort).then((listening) => {
      if (listening && !gone && !stopped() && ownsTunnel(files)) record(localPort, child.pid);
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
    // ssh is gone: unpublish its port at once, before another process can take it.
    if (ownsTunnel(files)) record(null);
    if (stopped()) return;
    // ssh died at once: the local port is probably taken; otherwise the network dropped.
    if (deps.now() - startedAt < 3000) {
      pause = Math.min(pause * 2, 30_000);
      localPort = await deps.freePort();
    } else {
      pause = 1000;
    }
    await deps.sleep(pause);
  }
}

/** The local port of this environment's tunnel, starting its supervisor when none is alive. */
export async function ensureTunnel({ home, id, target, remotePort, script = fileURLToPath(import.meta.url), waitMs = 20_000 }, deps = realDeps) {
  const files = tunnelFiles(home, id);
  tunnelArgv({ target, localPort: 1, remotePort }); // validates both
  ensureDir(files.dir);
  // A recorded identity must still match: a reused pid is not the supervisor.
  const usable = (state) => state && state.target === target && state.remotePort === remotePort && deps.alive(state.pid)
    && (!state.identity || isSupervisor(state, deps));
  const touch = () => { try { const t = new Date(); utimesSync(files.state, t, t); } catch {} };
  const ready = async (limit) => {
    for (let waited = 0; waited <= limit; waited += 250) {
      const state = readTunnel(files);
      // The port is bound to the ssh that confirmed it: once that ssh is gone, it is not used.
      if (usable(state) && state.port && (!Number.isInteger(state.ssh) || deps.alive(state.ssh)) && await deps.reachable(state.port)) {
        touch();
        return state.port;
      }
      if (waited < limit) await deps.sleep(250);
    }
    return null;
  };
  const first = readTunnel(files);
  if (usable(first)) {
    // A supervisor between two ssh runs answers within a few seconds.
    const port = await ready(first.port && await deps.reachable(first.port) ? 0 : 6000);
    if (port) return port;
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
        // one. The supervisor keeps this state (same pid) and rewrites it with its port.
        if (Number.isInteger(child.pid)) {
          const identity = deps.identity?.(child.pid);
          writeTunnel(files, { pid: child.pid, ...(identity ? { identity } : {}), port: null, target, remotePort, startedAt: deps.now() });
        }
      }
    } finally {
      try { rmdirSync(files.lock); } catch {}
    }
  }
  const port = await ready(waitMs);
  if (!port) throw Object.assign(new Error("tunnel"), { reason: "ssh" });
  return port;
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
    const quit = () => { stop = true; try { ssh?.kill(); } catch {} releaseTunnel(files); process.exit(0); };
    process.on("SIGTERM", quit);
    process.on("SIGINT", quit);
    await supervise({ files, target, remotePort: Number(remotePort), stopped: () => stop, onChild: (child) => { ssh = child; } });
    releaseTunnel(files);
  } else if (command === "stop") {
    stopTunnel({ home, id });
  }
}
