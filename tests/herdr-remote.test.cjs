// Remote environments over SSH in the Herdr shell (D113, docs/adr/0008-herdr-remote-environments-ssh.md):
// tunnel argv and lifecycle, cookie recording, native sign-in (PKCE, discovery, grant files), and that
// no secret reaches an argv. No ssh, no browser and no machine is involved: spawn, transport and the
// loopback listener are injected.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const modDir = path.join(__dirname, "..", "installer", "herdr", "mods", "fyso");
const load = (file) => import(pathToFileURL(path.join(modDir, file)).href);
const mode = (file) => fs.statSync(file).mode & 0o777;
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), "fyso-remote-"));
const finish = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// ---- tunnel ---------------------------------------------------------------------------------

test("tunnel argv: a Unix-socket local end, no prompts, fail on forward error, keep-alives, target after --", async () => {
  const { tunnelArgv } = await load("tunnel.mjs");
  const argv = tunnelArgv({ target: "skalo@mac-mini.tail.ts.net", socket: "/tmp/fyso-tunnel-abc/s", remotePort: 8500 });
  assert.deepEqual(argv.slice(0, 3), ["-N", "-L", "/tmp/fyso-tunnel-abc/s:127.0.0.1:8500"]);
  for (const option of ["BatchMode=yes", "ExitOnForwardFailure=yes", "ServerAliveInterval=15", "ControlMaster=no", "ControlPath=none",
    "StreamLocalBindUnlink=yes", "StreamLocalBindMask=0177"]) assert.ok(argv.includes(option), option);
  assert.deepEqual(argv.slice(-2), ["--", "skalo@mac-mini.tail.ts.net"]);
  assert.throws(() => tunnelArgv({ target: "-oProxyCommand=x", socket: "/s", remotePort: 2 }));
  assert.throws(() => tunnelArgv({ target: "a b", socket: "/s", remotePort: 2 }));
  assert.throws(() => tunnelArgv({ target: "host", socket: "/s", remotePort: 0 }));
  // No TCP port and no relative or ambiguous path as the local end.
  for (const socket of [50123, "s", "/a:b/s", "/a b/s", "/a%20b/s", "/a\\b/s", undefined]) assert.throws(() => tunnelArgv({ target: "host", socket, remotePort: 2 }));
  assert.ok(!argv.some((word) => /password|token|secret/i.test(word)));
});

test("the tunnel's local socket lives in a fresh directory only this user can enter", async () => {
  const { tunnelSocketDir, privateSocket } = await load("tunnel.mjs");
  const socket = tunnelSocketDir();
  try {
    assert.equal(path.basename(socket), "s");
    assert.ok(Buffer.byteLength(socket) < 100, socket);
    assert.equal(mode(path.dirname(socket)), 0o700);
    assert.equal(privateSocket(socket), true);
    // Another directory of the same name, readable by others, is not a private local end.
    fs.chmodSync(path.dirname(socket), 0o755);
    assert.equal(privateSocket(socket), false);
    for (const other of [null, 51000, "s", path.join(path.dirname(socket), "x")]) assert.equal(privateSocket(other), false);
  } finally {
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
  }
});

test("a TMPDIR whose entries another user could replace is not a parent for the socket", async () => {
  const { tunnelSocketDir, privateSocket, trustedDir } = await load("tunnel.mjs");
  const base = home();
  const shared = path.join(base, "shared");
  const sticky = path.join(base, "sticky");
  fs.mkdirSync(shared);
  fs.mkdirSync(sticky);
  fs.chmodSync(shared, 0o777); // writable by others, no sticky bit: entries can be renamed away
  fs.chmodSync(sticky, 0o1777); // like /tmp
  const made = [];
  try {
    assert.equal(trustedDir(shared), null);
    assert.equal(trustedDir(path.join(shared, ".")), null);
    assert.equal(trustedDir(sticky), fs.realpathSync(sticky));
    // The untrusted TMPDIR falls back to the trusted one.
    const socket = tunnelSocketDir(shared, sticky);
    made.push(path.dirname(socket));
    assert.ok(socket.startsWith(fs.realpathSync(sticky) + path.sep), socket);
    assert.equal(privateSocket(socket), true);
    // With no trusted parent there is no socket.
    assert.throws(() => tunnelSocketDir(shared, shared));
    // A private directory under the shared parent is not a local end a request may use.
    const planted = fs.mkdtempSync(path.join(shared, "fyso-tunnel-"));
    made.push(planted);
    assert.equal(privateSocket(path.join(planted, "s")), false);
    // Nor is one under a trusted dir reached through the shared one.
    const nested = path.join(shared, "inner");
    fs.mkdirSync(nested, { mode: 0o700 });
    assert.equal(trustedDir(nested), null);
  } finally {
    for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
    finish(base);
  }
});

test("on macOS a directory with a restrictive mode but an ACL that lets others replace its entries is not trusted", { skip: process.platform !== "darwin" }, async () => {
  const { tunnelSocketDir, privateSocket, trustedDir, aclGrants } = await load("tunnel.mjs");
  const { execFileSync } = require("node:child_process");
  const allowOthers = (dir) => execFileSync("/bin/chmod", ["+a", "everyone allow add_file,add_subdirectory,delete_child", dir]);
  const base = home();
  const parent = path.join(base, "acl");
  fs.mkdirSync(parent, { mode: 0o700 });
  try {
    assert.equal(trustedDir(parent), fs.realpathSync(parent));
    // A deny entry narrows access and keeps the directory trusted.
    execFileSync("/bin/chmod", ["+a", "everyone deny delete", parent]);
    assert.equal(trustedDir(parent), fs.realpathSync(parent));
    // Same 0700 mode, but an ACL lets anyone add and remove entries: not trusted, nor anything below it.
    allowOthers(parent);
    assert.equal(mode(parent), 0o700);
    assert.equal(aclGrants([parent]), true);
    assert.equal(trustedDir(parent), null);
    const inner = path.join(parent, "inner");
    fs.mkdirSync(inner, { mode: 0o700 });
    assert.equal(trustedDir(inner), null);
    assert.throws(() => tunnelSocketDir(parent, parent));
    // The private socket directory itself carrying such an ACL is not a local end either.
    const socket = tunnelSocketDir(base, base);
    assert.equal(privateSocket(socket), true);
    allowOthers(path.dirname(socket));
    assert.equal(mode(path.dirname(socket)), 0o700);
    assert.equal(privateSocket(socket), false);
  } finally {
    execFileSync("/bin/chmod", ["-R", "-N", base]);
    finish(base);
  }
});

test("a long TMPDIR still yields a private socket path ssh can bind", async () => {
  const { tunnelSocketDir, privateSocket, tunnelArgv, SOCKET_PATH_MAX } = await load("tunnel.mjs");
  const deep = path.join(home(), "x".repeat(60), "y".repeat(60));
  fs.mkdirSync(deep, { recursive: true });
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = deep;
  let socket;
  try {
    assert.equal(os.tmpdir(), deep);
    socket = tunnelSocketDir();
    assert.ok(Buffer.byteLength(socket) <= SOCKET_PATH_MAX, socket);
    assert.ok(!socket.startsWith(deep), socket);
    assert.equal(mode(path.dirname(socket)), 0o700);
    assert.equal(privateSocket(socket), true);
    assert.doesNotThrow(() => tunnelArgv({ target: "host", socket, remotePort: 2 }));
    // A path past the limit never reaches ssh.
    assert.throws(() => tunnelArgv({ target: "host", socket: path.join(deep, "fyso-tunnel-abcdef", "s"), remotePort: 2 }));
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
    if (socket) fs.rmSync(path.dirname(socket), { recursive: true, force: true });
    finish(path.dirname(path.dirname(deep)));
  }
});

// The local end OpenSSH itself reads from an argv (`ssh -G` resolves the options and connects nowhere),
// or null when ssh rejects it; undefined when no ssh is installed.
function sshLocalForward(argv) {
  const result = require("node:child_process").spawnSync("ssh", ["-G", "-F", "/dev/null", ...argv.filter((word) => word !== "-N" && word !== "-v")], { encoding: "utf8" });
  if (result.error) return undefined;
  if (result.status !== 0) return null;
  const line = result.stdout.split("\n").find((l) => l.startsWith("localforward "));
  return line ? line.split(" ")[1] : null;
}

test("a short TMPDIR with a space, ':', '%' or '\\' still yields a socket path ssh accepts verbatim", async () => {
  const { tunnelSocketDir, privateSocket, tunnelArgv } = await load("tunnel.mjs");
  for (const name of ["a b", "a:b", "a%20b", "a%%b", "a\\b"]) {
    const base = home();
    const odd = path.join(base, name);
    fs.mkdirSync(odd);
    let socket;
    try {
      assert.throws(() => tunnelArgv({ target: "host", socket: path.join(odd, "fyso-tunnel-abcdef", "s"), remotePort: 2 }));
      socket = tunnelSocketDir(odd);
      assert.ok(!socket.startsWith(odd), socket);
      assert.equal(privateSocket(socket), true);
      const forwarded = sshLocalForward(tunnelArgv({ target: "host", socket, remotePort: 2 }));
      if (forwarded !== undefined) assert.equal(forwarded, socket, `ssh reads ${forwarded}`);
    } finally {
      if (socket) fs.rmSync(path.dirname(socket), { recursive: true, force: true });
      finish(base);
    }
  }
});

function fakeSsh() {
  const children = [];
  const spawned = [];
  return {
    children, spawned,
    spawn(command, argv) {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.killed = false;
      child.kill = () => { child.killed = true; child.emit("exit", null); };
      children.push(child);
      spawned.push([command, argv]);
      return child;
    },
  };
}

// What `ssh -v` prints when it sets up the local socket (before it is known to listen).
const announced = (child, socket) => child.stderr.emit("data", Buffer.from(`debug1: Local forwarding listening on path ${socket}.\r\n`));
// What `ssh -v` prints once its own local end listens: the line above, then the session starts.
const listening = (child, socket) => { announced(child, socket); child.stderr.emit("data", Buffer.from("debug1: channel 0: new port-listener [port listener]\r\ndebug1: Entering interactive session.\r\n")); };
// What `ssh -v` prints when it cannot listen on the socket.
const bindFails = (child, socket) => { announced(child, socket); child.stderr.emit("data", Buffer.from(`unix_listener: cannot bind to path ${socket}: Address already in use\r\nchannel_setup_fwd_listener_streamlocal: cannot listen on path ${socket}: Address already in use\r\nCould not request local forwarding.\r\n`)); };
// A private local end for a test: what `tunnelSocketDir` makes, under the test's home.
const privateSocketIn = (dir) => path.join(fs.mkdtempSync(path.join(dir, "sock-")), "s");

const until = async (condition) => { for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((r) => setImmediate(r)); assert.ok(condition(), "condition"); };

test("tunnel supervisor: restarts ssh on the same private socket, backs off when it dies at once, stops idle", async () => {
  const { supervise, tunnelFiles, readTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-1");
    fs.mkdirSync(files.dir, { recursive: true });
    const ssh = fakeSsh();
    let clock = Date.now();
    let release;
    const socket = privateSocketIn(dir);
    const dropped = [];
    const pauses = [];
    const deps = {
      spawn: ssh.spawn, now: () => clock, socket: async () => socket, dropSocket: (given) => dropped.push(given),
      // the idle watcher sleeps 10 s; backoff pauses return at once
      sleep: (ms) => ms === 10000 ? new Promise((resolve) => { release = resolve; }) : (pauses.push(ms), new Promise((r) => setImmediate(r))),
    };
    let stop = false;
    const done = supervise({ files, target: "u@h", remotePort: 8500, stopped: () => stop }, deps);
    await until(() => ssh.children.length === 1);
    assert.equal(readTunnel(files).socket, null);
    assert.equal(readTunnel(files).port, undefined);
    listening(ssh.children[0], socket);
    await until(() => readTunnel(files).socket === socket);
    assert.equal(mode(files.state), 0o600);
    // The connection drops after a long run: same socket, ssh started again after a short pause.
    clock += 60_000;
    ssh.children[0].emit("exit", 255);
    await until(() => ssh.children.length === 2);
    assert.equal(ssh.spawned[1][0], "ssh");
    assert.ok(ssh.spawned[1][1].includes(`${socket}:127.0.0.1:8500`));
    listening(ssh.children[1], socket);
    await until(() => readTunnel(files).socket === socket);
    // ssh dies immediately (refused, unreachable): a longer pause, same socket.
    clock += 1000;
    ssh.children[1].emit("exit", 255);
    await until(() => ssh.children.length === 3);
    assert.ok(pauses.at(-1) > pauses.at(-2));
    assert.ok(ssh.spawned[2][1].includes(`${socket}:127.0.0.1:8500`));
    listening(ssh.children[2], socket);
    await until(() => readTunnel(files).socket === socket);
    // Nobody asked for the tunnel for a long time: ssh is killed, the supervisor ends and drops its socket.
    clock += 3 * 60 * 60 * 1000;
    release();
    await done;
    assert.ok(ssh.children[2].killed);
    assert.deepEqual(dropped, [socket]);
    stop = true;
  } finally {
    finish(dir);
  }
});

test("a supervisor that starts before ensureTunnel records it publishes its socket only after that record", async () => {
  const { supervise, tunnelFiles, readTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-7");
    fs.mkdirSync(files.dir, { recursive: true });
    const ssh = fakeSsh();
    let ticks = 0;
    const socket = privateSocketIn(dir);
    const deps = { spawn: ssh.spawn, now: () => Date.now(), socket: async () => socket,
      sleep: (ms) => ms === 10000 ? new Promise(() => {}) : new Promise((r) => { ticks += 1; setImmediate(r); }) };
    let stop = false;
    const done = supervise({ files, target: "u@h", remotePort: 8500, stopped: () => stop }, deps);
    // The supervisor is up first: it neither starts ssh nor writes a socket while unrecorded.
    await until(() => ticks >= 5);
    assert.equal(ssh.children.length, 0);
    assert.equal(readTunnel(files), null);
    // ensureTunnel records it now (socket null), as the parent does after spawning.
    fs.writeFileSync(files.state, JSON.stringify({ pid: process.pid, socket: null, target: "u@h", remotePort: 8500, startedAt: Date.now() }));
    await until(() => ssh.children.length === 1);
    listening(ssh.children[0], socket);
    await until(() => readTunnel(files).socket === socket);
    stop = true;
    ssh.children[0].emit("exit", 255);
    await done;
  } finally {
    finish(dir);
  }
});

test("tunnel supervisor: a socket ssh did not confirm, or could not bind, is never published", async () => {
  const { supervise, tunnelFiles, readTunnel, ensureTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-8");
    fs.mkdirSync(files.dir, { recursive: true });
    const ssh = fakeSsh();
    const socket = privateSocketIn(dir);
    let stop = false;
    const deps = { spawn: ssh.spawn, now: () => Date.now(), socket: async () => socket,
      sleep: (ms) => ms === 10000 ? new Promise(() => {}) : new Promise((r) => setImmediate(r)) };
    const done = supervise({ files, target: "u@h", remotePort: 8500, stopped: () => stop }, deps);
    await until(() => ssh.children.length === 1);
    assert.equal(readTunnel(files).socket, null);
    // A line about another path is not a confirmation.
    listening(ssh.children[0], `${socket}x`);
    await new Promise((r) => setImmediate(r));
    assert.equal(readTunnel(files).socket, null);
    // ssh announces the socket, then cannot listen there: still nothing published.
    bindFails(ssh.children[0], socket);
    await new Promise((r) => setImmediate(r));
    assert.equal(readTunnel(files).socket, null);
    const probe = { alive: (pid) => pid === process.pid, identity: () => null, sleep: async () => {}, now: () => Date.now(),
      reachable: async () => true, spawn: () => assert.fail("no second supervisor") };
    await assert.rejects(ensureTunnel({ home: dir, id: "env-8", target: "u@h", remotePort: 8500, waitMs: 250 }, probe), { reason: "ssh" });
    // ExitOnForwardFailure: ssh exits without listening; the next one is confirmed.
    ssh.children[0].emit("exit", 255);
    await until(() => ssh.children.length === 2);
    assert.equal(readTunnel(files).socket, null);
    listening(ssh.children[1], socket);
    await until(() => readTunnel(files).socket === socket);
    stop = true;
    ssh.children[1].emit("exit", 255);
    await done;
  } finally {
    finish(dir);
  }
});

test("tunnel supervisor: on reconnect the socket is unpublished at once", async () => {
  const { supervise, tunnelFiles, readTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-9");
    fs.mkdirSync(files.dir, { recursive: true });
    const ssh = fakeSsh();
    let clock = Date.now();
    const socket = privateSocketIn(dir);
    let stop = false;
    let pauses = 0;
    let resume;
    const deps = { spawn: ssh.spawn, now: () => clock, socket: async () => socket,
      sleep: (ms) => ms === 10000 ? new Promise(() => {}) : ms < 1000 ? new Promise((r) => setImmediate(r)) : new Promise((r) => { pauses += 1; resume = r; }) };
    const done = supervise({ files, target: "u@h", remotePort: 8500, stopped: () => stop }, deps);
    await until(() => ssh.children.length === 1);
    listening(ssh.children[0], socket);
    await until(() => readTunnel(files).socket === socket);
    // The connection drops: during the pause nothing is published.
    clock += 60_000;
    ssh.children[0].emit("exit", 255);
    await until(() => pauses === 1);
    assert.equal(readTunnel(files).socket, null);
    resume();
    await until(() => ssh.children.length === 2);
    assert.equal(readTunnel(files).socket, null);
    listening(ssh.children[1], socket);
    await until(() => readTunnel(files).socket === socket);
    stop = true;
    ssh.children[1].emit("exit", 255);
    await done;
  } finally {
    finish(dir);
  }
});

test("a published socket is bound to the ssh that confirmed it and to a private directory", async () => {
  const { supervise, ensureTunnel, tunnelFiles, readTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-10");
    fs.mkdirSync(files.dir, { recursive: true });
    const ssh = fakeSsh();
    const spawn = (...args) => Object.assign(ssh.spawn(...args), { pid: 6100 + ssh.children.length });
    const socket = privateSocketIn(dir);
    let stop = false;
    const deps = { spawn, now: () => Date.now(), socket: async () => socket,
      sleep: (ms) => ms === 10000 ? new Promise(() => {}) : new Promise((r) => setImmediate(r)) };
    const done = supervise({ files, target: "u@h", remotePort: 8500, stopped: () => stop }, deps);
    await until(() => ssh.children.length === 1);
    listening(ssh.children[0], socket);
    await until(() => readTunnel(files).socket === socket);
    assert.equal(readTunnel(files).ssh, 6101);
    // A caller uses the socket only while that ssh lives.
    let sshAlive = true;
    const probe = { alive: (pid) => pid === process.pid || (pid === 6101 && sshAlive), identity: () => null, sleep: async () => {},
      now: () => Date.now(), reachable: async () => true, spawn: () => assert.fail("no second supervisor") };
    const base = { home: dir, id: "env-10", target: "u@h", remotePort: 8500, waitMs: 250 };
    assert.equal(await ensureTunnel(base, probe), socket);
    // A directory others can enter is not used, even with ssh alive.
    fs.chmodSync(path.dirname(socket), 0o755);
    await assert.rejects(ensureTunnel(base, probe), { reason: "ssh" });
    fs.chmodSync(path.dirname(socket), 0o700);
    sshAlive = false;
    await assert.rejects(ensureTunnel(base, probe), { reason: "ssh" });
    stop = true;
    ssh.children[0].emit("exit", 255);
    await done;
  } finally {
    finish(dir);
  }
});

test("once the tunnel's ssh is gone its socket refuses: no request reaches another listener", async () => {
  const net = require("node:net");
  const { ensureTunnel, tunnelFiles } = await load("tunnel.mjs");
  const { gateway } = await load("gateway.mjs");
  const dir = home();
  const socket = privateSocketIn(dir);
  // The ssh stand-in: a listener on the tunnel's socket.
  const seen = [];
  const ssh = http.createServer((req, res) => { seen.push(req.headers.authorization); res.end("{}"); });
  await new Promise((resolve) => ssh.listen(socket, resolve));
  try {
    const files = tunnelFiles(dir, "env-11");
    fs.mkdirSync(files.dir, { recursive: true });
    fs.writeFileSync(files.state, JSON.stringify({ pid: process.pid, socket, ssh: process.pid, target: "u@h", remotePort: 8500 }));
    const real = { alive: () => true, identity: () => null, sleep: async () => {}, now: () => Date.now(),
      reachable: (p) => new Promise((resolve) => { const c = net.connect({ path: p }, () => { c.destroy(); resolve(true); }); c.on("error", () => resolve(false)); }),
      spawn: () => ({ unref() {} }) };
    const base = { home: dir, id: "env-11", target: "u@h", remotePort: 8500, waitMs: 0 };
    assert.equal(await ensureTunnel(base, real), socket);
    const client = gateway({ home: dir, id: "env-11", panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: () => ensureTunnel(base, real) });
    assert.equal((await client.request("GET", "/api/x", { headers: { Authorization: "Bearer t" } })).status, 200);
    // ssh drops: the socket file stays, but nothing listens there and nobody else can.
    await new Promise((resolve) => ssh.close(resolve));
    await assert.rejects(ensureTunnel(base, real), { reason: "ssh" });
    assert.equal((await client.request("GET", "/api/x", { headers: { Authorization: "Bearer t" } })).status, 0);
    // Even a stale socket handed over directly refuses the connection.
    const stale = gateway({ home: dir, id: "env-11", panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: async () => socket });
    assert.equal((await stale.request("GET", "/api/x", { headers: { Authorization: "Bearer t" } })).status, 0);
    assert.deepEqual(seen, ["Bearer t"]);
  } finally {
    ssh.close();
    finish(dir);
  }
});

test("a request in flight fails when the tunnel's ssh connection drops", async () => {
  const { gateway } = await load("gateway.mjs");
  const dir = home();
  const socket = privateSocketIn(dir);
  // The ssh connection carrying the request is lost before any answer.
  const ssh = require("node:net").createServer((connection) => connection.once("data", () => connection.destroy()));
  await new Promise((resolve) => ssh.listen(socket, resolve));
  try {
    const client = gateway({ home: dir, id: "env-12", panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: async () => socket });
    assert.deepEqual(await client.request("POST", "/api/x", { body: { a: 1 } }), { status: 0, body: "", url: "https://panel.skalo.example/api/x" });
  } finally {
    ssh.close();
    finish(dir);
  }
});

test("ensureTunnel reuses a live supervisor, starts a detached one otherwise, and reports failure", async () => {
  const { ensureTunnel, tunnelFiles } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-2");
    fs.mkdirSync(files.dir, { recursive: true });
    const base = { home: dir, id: "env-2", target: "u@h", remotePort: 8500, script: "/x/tunnel.mjs" };
    const spawns = [];
    const socket = privateSocketIn(dir);
    const deps = {
      spawn: (command, argv, options) => { spawns.push({ command, argv, options }); return { unref() {} }; },
      alive: (pid) => pid === 4242, sleep: async () => {}, now: () => Date.now(), reachable: async (given) => given === socket,
    };
    // A supervisor is already running for this target: nothing is spawned.
    fs.writeFileSync(files.state, JSON.stringify({ pid: 4242, socket, target: "u@h", remotePort: 8500 }));
    assert.equal(await ensureTunnel(base, deps), socket);
    assert.equal(spawns.length, 0);
    // The target changed: a new supervisor starts, detached, with the values in argv and no secrets.
    await assert.rejects(ensureTunnel({ ...base, target: "other@h", waitMs: 250 }, deps), { reason: "ssh" });
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].options.detached, true);
    assert.deepEqual(spawns[0].argv.slice(1), ["serve", dir, "env-2", "other@h", "8500"]);
    assert.equal(mode(files.dir), 0o700);
  } finally {
    finish(dir);
  }
});

// ---- cookies and the gateway over the tunnel -------------------------------------------------

test("Set-Cookie values are recorded into the jar, Secure included, and removed by Max-Age=0", async () => {
  const { recordCookies, cookieHeader } = await load("gateway.mjs");
  const now = Date.UTC(2026, 11, 7);
  let jar = recordCookies("", "panel.skalo.example", [
    "tinyauth-session-abc=VALUE1; Path=/; Domain=skalo.example; Secure; HttpOnly; Max-Age=3600; SameSite=Lax",
    "other=1; Path=/",
  ], now);
  assert.match(jar, /^#HttpOnly_\.skalo\.example\tTRUE\t\/\tTRUE\t\d+\ttinyauth-session-abc\tVALUE1$/m);
  // curl would not send a Secure cookie to a plain-HTTP tunnel; the helper asks for the public address.
  assert.equal(cookieHeader(jar, "https://panel.skalo.example/api/session", now), "tinyauth-session-abc=VALUE1; other=1");
  jar = recordCookies(jar, "panel.skalo.example", ["tinyauth-session-abc=VALUE2; Path=/; Domain=skalo.example; Secure; HttpOnly; Max-Age=3600"], now);
  assert.equal(cookieHeader(jar, "https://panel.skalo.example/", now), "tinyauth-session-abc=VALUE2; other=1");
  jar = recordCookies(jar, "panel.skalo.example", ["tinyauth-session-abc=; Path=/; Domain=skalo.example; Max-Age=0"], now);
  assert.equal(cookieHeader(jar, "https://panel.skalo.example/", now), "other=1");
});

function listen(handler) {
  return new Promise((resolve) => { const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(server)); });
}

/** A fake gateway behind a tunnel's local end: a Unix socket in a private directory, as `tunnelSocketDir` makes. */
function listenSocket(handler) {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fyso-tunnel-")), "s");
  return new Promise((resolve) => {
    const server = http.createServer(handler).listen(socket, () => resolve(server));
    server.once("close", () => fs.rmSync(path.dirname(socket), { recursive: true, force: true }));
  });
}

test("remote gateway: password login cookie lands in a 0600 jar and is sent back; Host is the public one", async () => {
  const { gateway } = await load("gateway.mjs");
  const dir = home();
  const seen = [];
  const server = await listenSocket((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, cookie: req.headers.cookie, authorization: req.headers.authorization, body });
      if (req.url === "/api/user/login") res.writeHead(200, { "Set-Cookie": "tinyauth-session-x=SECRETVALUE; Path=/; Domain=skalo.example; Secure; HttpOnly" }).end("{}");
      else res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
    });
  });
  try {
    const client = gateway({ home: dir, id: "env-3", panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: async (options) => { assert.equal(options.target, "u@h"); assert.equal(options.remotePort, 8500); return server.address(); } });
    assert.equal(client.remote, true);
    const login = await client.writing(() => client.url("POST", "https://auth.skalo.example/api/user/login", { body: JSON.stringify({ username: "admin", password: "pw-in-body" }) }));
    assert.equal(login.status, 200);
    assert.equal(mode(client.files.jar), 0o600);
    assert.equal(mode(client.files.dir), 0o700);
    const answer = await client.request("GET", "/api/session");
    assert.equal(answer.status, 200);
    assert.equal(seen[0].host, "auth.skalo.example");
    assert.equal(seen[0].body, JSON.stringify({ username: "admin", password: "pw-in-body" }));
    assert.equal(seen[1].host, "panel.skalo.example");
    assert.equal(seen[1].cookie, "tinyauth-session-x=SECRETVALUE");
    assert.equal(seen[1].authorization, undefined);
  } finally {
    server.close();
    finish(dir);
  }
});

test("remote gateway: a bearer grant replaces cookies, refreshes on 401 and keeps files private", async () => {
  const { gateway } = await load("gateway.mjs");
  const { grantFiles, writeGrant, readGrant } = await load("native-auth.mjs");
  const dir = home();
  const seen = [];
  const server = await listenSocket((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      seen.push({ url: req.url, host: req.headers.host, cookie: req.headers.cookie, authorization: req.headers.authorization, body });
      if (req.url === "/extensions/biz/native/token") {
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ access_token: "new-access", token_type: "Bearer", expires_in: 3600, refresh_token: "new-refresh" }));
      }
      if (req.headers.authorization === "Bearer new-access") return res.writeHead(200, { "Content-Type": "application/json" }).end('{"capabilities":["app:panel"]}');
      res.writeHead(401).end();
    });
  });
  try {
    const files = grantFiles(dir, "env-4");
    writeGrant(files, { access_token: "old-access", refresh_token: "old-refresh", expires_at: Date.now() + 3600_000,
      token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout" });
    assert.equal(mode(files.file), 0o600);
    assert.equal(mode(files.dir), 0o700);
    const client = gateway({ home: dir, id: "env-4", panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: async () => server.address() });
    const answer = await client.request("GET", "/api/panel-access");
    assert.equal(answer.status, 200);
    assert.deepEqual(seen.map((s) => [s.url, s.authorization]), [
      ["/api/panel-access", "Bearer old-access"],
      ["/extensions/biz/native/token", undefined],
      ["/api/panel-access", "Bearer new-access"],
    ]);
    assert.ok(seen.every((s) => s.cookie === undefined && s.host === "panel.skalo.example"));
    // The refresh token travelled in the body, not in a header or the URL.
    assert.deepEqual(JSON.parse(seen[1].body), { grant_type: "refresh_token", refresh_token: "old-refresh" });
    assert.equal(readGrant(files).access_token, "new-access");
    assert.equal(readGrant(files).refresh_token, "new-refresh");
    assert.equal(mode(files.file), 0o600);
  } finally {
    server.close();
    finish(dir);
  }
});

test("remote gateway: the tunnel's current socket is asked for before every send, a retry after renewal included", async () => {
  const { gateway } = await load("gateway.mjs");
  const { grantFiles, writeGrant } = await load("native-auth.mjs");
  const dir = home();
  const seen = [];
  const handler = (name) => (req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push([name, req.url, req.headers.authorization]);
      if (req.url === "/extensions/biz/native/token") {
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ access_token: "new-access", token_type: "Bearer", expires_in: 3600, refresh_token: "new-refresh" }));
      }
      res.writeHead(req.headers.authorization === "Bearer new-access" ? 200 : 401).end("{}");
    });
  };
  const before = await listenSocket(handler("before"));
  const after = await listenSocket(handler("after"));
  try {
    writeGrant(grantFiles(dir, "env-p"), { access_token: "old-access", refresh_token: "old-refresh", expires_at: Date.now() + 3600_000,
      token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout" });
    // The tunnel is answered by another ssh right after the first request.
    const sockets = [before.address()];
    const client = gateway({ home: dir, id: "env-p", panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: async () => sockets.shift() ?? after.address() });
    assert.equal((await client.request("GET", "/api/panel-access")).status, 200);
    assert.deepEqual(seen, [
      ["before", "/api/panel-access", "Bearer old-access"],
      ["after", "/extensions/biz/native/token", undefined],
      ["after", "/api/panel-access", "Bearer new-access"],
    ]);
  } finally {
    before.close();
    after.close();
    finish(dir);
  }
});

test("remote forwarder: the tunnel's socket is asked for on every request; none means no request leaves", async () => {
  const { forward } = await load("gateway.mjs");
  const dir = home();
  const seen = [];
  const handler = (name) => (req, res) => { req.resume(); req.on("end", () => { seen.push([name, req.headers.authorization]); res.writeHead(200).end("{}"); }); };
  const before = await listenSocket(handler("before"));
  const after = await listenSocket(handler("after"));
  const sockets = [before.address(), after.address(), null];
  const relay = await forward({ target: "https://omb.skalo.example", jar: path.join(dir, "jar"),
    connect: { socket: async () => sockets.shift() }, bearer: async () => "grant-token" });
  try {
    const call = () => fetch(`${relay.url}/api/x`, { headers: { Authorization: `Bearer ${relay.token}` } }).then((r) => r.status);
    assert.equal(await call(), 200);
    assert.equal(await call(), 200);
    assert.equal(await call(), 502);
    assert.deepEqual(seen, [["before", "Bearer grant-token"], ["after", "Bearer grant-token"]]);
  } finally {
    relay.close();
    before.close();
    after.close();
    finish(dir);
  }
});

test("remote gateway: a removal that starts while the token is renewed sends nothing more", async () => {
  const { gateway, sessionFiles } = await load("gateway.mjs");
  const { grantFiles, writeGrant } = await load("native-auth.mjs");
  const dir = home();
  const id = "env-r";
  const session = sessionFiles(dir, id);
  const seen = [];
  const server = await listenSocket((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push([req.method, req.url, req.headers.authorization]);
      if (req.url === "/extensions/biz/native/token") {
        // `forget` marks the environment removed while the renewal is answered.
        fs.writeFileSync(session.removed, "");
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ access_token: "new-access", token_type: "Bearer", expires_in: 3600, refresh_token: "new-refresh" }));
      }
      res.writeHead(req.headers.authorization === "Bearer new-access" ? 200 : 401).end("{}");
    });
  });
  try {
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "e", life: "one" }));
    writeGrant(grantFiles(dir, id), { access_token: "old-access", refresh_token: "old-refresh", expires_at: Date.now() + 3600_000,
      token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout" });
    const client = gateway({ home: dir, id, panel: "https://panel.skalo.example", remote: { machine: "m", target: "u@h", port: 8500 },
      tunnel: async () => server.address() });
    const answer = await client.request("POST", "/api/dagu/dags/build/start", { body: {} });
    assert.equal(answer.status, 0);
    assert.deepEqual(seen, [
      ["POST", "/api/dagu/dags/build/start", "Bearer old-access"],
      ["POST", "/extensions/biz/native/token", undefined],
    ], "the start is not retried with the renewed token after the removal");
    // Nor does any later request leave; `forget`'s own revocation still does.
    assert.equal((await client.request("GET", "/api/panel-access")).status, 0);
    assert.equal(seen.length, 2);
    await client.revoker("POST", "/extensions/biz/native/logout");
    assert.deepEqual(seen.at(-1), ["POST", "/extensions/biz/native/logout", undefined]);
  } finally {
    server.close();
    finish(dir);
  }
});

// ---- native sign-in ---------------------------------------------------------------------------

const discovery = {
  version: 1, issuer: "https://fyso.biz", authorization_endpoint: "https://fyso.biz/oauth/authorize",
  client_id: "client-123", scope: "framework_access", token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout",
};

test("discovery: 404 means no native sign-in; foreign endpoints and odd paths are refused", async () => {
  const { discover, validDiscovery } = await load("native-auth.mjs");
  assert.deepEqual(await discover(async () => ({ status: 404, body: "" })), { kind: "none" });
  assert.deepEqual(await discover(async () => ({ status: 502, body: "" })), { kind: "unavailable" });
  assert.deepEqual(await discover(async () => { throw new Error("down"); }), { kind: "unavailable" });
  const ok = await discover(async (method, p) => { assert.equal(method, "GET"); assert.equal(p, "/.well-known/fyso-native-sign-in"); return { status: 200, body: JSON.stringify(discovery) }; });
  assert.equal(ok.kind, "ok");
  assert.equal(ok.doc.client_id, "client-123");
  assert.equal(validDiscovery({ ...discovery, authorization_endpoint: "https://evil.example/oauth/authorize" }), null);
  assert.equal(validDiscovery({ ...discovery, issuer: "http://fyso.biz", authorization_endpoint: "http://fyso.biz/a" }), null);
  assert.equal(validDiscovery({ ...discovery, token_path: "//evil.example/x" }), null);
  assert.equal(validDiscovery({ ...discovery, logout_path: "/a/../b" }), null);
  assert.equal(validDiscovery({ ...discovery, version: 2 }), null);
  assert.equal(validDiscovery({ ...discovery, organization: "a b" }), null);
  assert.equal(validDiscovery({ ...discovery, organization: "skalo" }).organization, "skalo");
});

test("PKCE: S256 challenge of the verifier; the authorize URL carries it, the state and a loopback redirect", async () => {
  const { pkce, authorizeUrl } = await load("native-auth.mjs");
  const secrets = pkce();
  assert.equal(secrets.challenge, crypto.createHash("sha256").update(secrets.verifier).digest("base64url"));
  assert.ok(secrets.verifier.length >= 43 && secrets.state.length >= 16);
  assert.notEqual(pkce().verifier, secrets.verifier);
  const url = new URL(authorizeUrl(discovery, { redirectUri: "http://127.0.0.1:50999/callback", state: "st", challenge: secrets.challenge }));
  assert.equal(url.origin + url.pathname, "https://fyso.biz/oauth/authorize");
  const withOrg = new URL(authorizeUrl({ ...discovery, organization: "skalo" }, { redirectUri: "http://127.0.0.1:1/callback", state: "s", challenge: "c" }));
  assert.equal(withOrg.searchParams.get("organization"), "skalo");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    response_type: "code", client_id: "client-123", redirect_uri: "http://127.0.0.1:50999/callback", scope: "framework_access",
    state: "st", code_challenge: secrets.challenge, code_challenge_method: "S256",
  });
});

test("native sign-in: code goes to the extension in the body, grant is written 0600 in a 0700 folder, nothing secret in the browser URL", async () => {
  const { signIn, grantFiles, readGrant, accessToken, logout } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-5");
    const calls = [];
    let opened;
    let expectedState;
    const transport = async (method, p, { body, headers } = {}) => {
      calls.push({ method, path: p, body, headers });
      if (p === discovery.token_path) return { status: 200, body: JSON.stringify({ access_token: "opaque-access", token_type: "Bearer", expires_in: 3600, refresh_token: "opaque-refresh" }) };
      return { status: 204, body: "" };
    };
    const loopback = async (state) => {
      expectedState = state;
      return { redirectUri: "http://127.0.0.1:50888/callback", cancel() {}, result: Promise.resolve({ kind: "code", code: "the-code" }) };
    };
    const outcome = await signIn({ transport, doc: discovery, files, loopback, openBrowser: async (url) => { opened = url; } });
    assert.equal(outcome, "signed-in");
    const url = new URL(opened);
    assert.equal(url.searchParams.get("state"), expectedState());
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.ok(!opened.includes("the-code") && !opened.includes("opaque"));
    const exchange = JSON.parse(calls[0].body);
    assert.equal(exchange.code, "the-code");
    assert.equal(exchange.redirect_uri, "http://127.0.0.1:50888/callback");
    assert.equal(crypto.createHash("sha256").update(exchange.code_verifier).digest("base64url"), url.searchParams.get("code_challenge"));
    assert.equal(mode(files.file), 0o600);
    assert.equal(mode(files.dir), 0o700);
    const grant = readGrant(files);
    assert.equal(grant.access_token, "opaque-access");
    assert.ok(grant.expires_at > Date.now());
    assert.equal(await accessToken({ transport, files }), "opaque-access");
    // Expired: the refresh token is traded for a new pair.
    fs.writeFileSync(files.file, JSON.stringify({ ...grant, expires_at: Date.now() - 1 }), { mode: 0o600 });
    calls.length = 0;
    assert.equal(await accessToken({ transport, files }), "opaque-access");
    assert.deepEqual(JSON.parse(calls[0].body), { grant_type: "refresh_token", refresh_token: "opaque-refresh" });
    // Logout revokes at the extension with the bearer and deletes the file.
    calls.length = 0;
    await logout({ transport, files });
    assert.equal(calls[0].path, discovery.logout_path);
    assert.equal(calls[0].headers.Authorization, "Bearer opaque-access");
    assert.equal(fs.existsSync(files.file), false);
  } finally {
    finish(dir);
  }
});

test("native sign-in: a denied or refused exchange leaves no grant; a refused refresh forgets it", async () => {
  const { signIn, grantFiles, writeGrant, readGrant, refresh } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-6");
    const loopback = (result) => async () => ({ redirectUri: "http://127.0.0.1:1/callback", cancel() {}, result: Promise.resolve(result) });
    const base = { doc: discovery, files, openBrowser: async () => {} };
    assert.equal(await signIn({ ...base, transport: async () => ({ status: 200, body: "{}" }), loopback: loopback({ kind: "failed", reason: "denied" }) }), "denied");
    assert.equal(await signIn({ ...base, transport: async () => ({ status: 401, body: "{}" }), loopback: loopback({ kind: "code", code: "c" }) }), "failed");
    assert.equal(await signIn({ ...base, transport: async () => ({ status: 0, body: "" }), loopback: loopback({ kind: "code", code: "c" }) }), "unavailable");
    assert.equal(fs.existsSync(files.file), false);
    writeGrant(files, { access_token: "a", refresh_token: "r", expires_at: 1, token_path: discovery.token_path, logout_path: discovery.logout_path });
    assert.equal(await refresh({ transport: async () => ({ status: 401, body: "{}" }), files }), null);
    assert.equal(readGrant(files), null);
  } finally {
    finish(dir);
  }
});

test("native refresh: concurrent renewals run one at a time and a refusal never deletes a newer grant", async () => {
  const { grantFiles, writeGrant, readGrant, refresh } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-7");
    const old = { access_token: "a-old", refresh_token: "r-old", expires_at: 1, token_path: discovery.token_path, logout_path: discovery.logout_path };
    writeGrant(files, old);
    // The first renewal wins; a second one with the same stale grant would be refused (401).
    let calls = 0;
    const transport = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 50));
      return calls === 1
        ? { status: 200, body: JSON.stringify({ access_token: "a-new", refresh_token: "r-new", token_type: "Bearer", expires_in: 3600 }) }
        : { status: 401, body: "{}" };
    };
    const [first, second] = await Promise.all([
      refresh({ transport, files, rejected: "a-old" }),
      refresh({ transport, files, rejected: "a-old" }),
    ]);
    assert.equal(calls, 1);
    assert.equal(first.access_token, "a-new");
    assert.equal(second.access_token, "a-new");
    assert.equal(readGrant(files).access_token, "a-new");
    assert.equal(fs.existsSync(`${files.file}.lock`), false);
    // A grant written meanwhile (another sign-in) survives the refusal of the one that was sent.
    writeGrant(files, old);
    const fresh = { ...old, access_token: "a-signin", refresh_token: "r-signin", expires_at: Date.now() + 3600_000 };
    assert.equal(await refresh({ files, rejected: "a-old", transport: async () => { writeGrant(files, fresh); return { status: 401, body: "{}" }; } }), null);
    assert.equal(readGrant(files).access_token, "a-signin");
  } finally {
    finish(dir);
  }
});

test("native logout: a renewal in flight cannot restore the grant, and the renewed pair is the one revoked", async () => {
  const { grantFiles, writeGrant, readGrant, refresh, logout } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-8");
    writeGrant(files, { access_token: "a-old", refresh_token: "r-old", expires_at: 1, token_path: discovery.token_path, logout_path: discovery.logout_path });
    const calls = [];
    let renewing;
    const started = new Promise((resolve) => { renewing = resolve; });
    const transport = async (method, p, { headers } = {}) => {
      calls.push({ path: p, headers });
      if (p === discovery.token_path) {
        renewing();
        await new Promise((r) => setTimeout(r, 50));
        return { status: 200, body: JSON.stringify({ access_token: "a-new", refresh_token: "r-new", token_type: "Bearer", expires_in: 3600 }) };
      }
      return { status: 204, body: "" };
    };
    const renewal = refresh({ transport, files, rejected: "a-old" });
    await started;
    await logout({ transport, files });
    assert.equal((await renewal).access_token, "a-new");
    assert.equal(readGrant(files), null);
    assert.deepEqual(calls.map((c) => c.path), [discovery.token_path, discovery.logout_path]);
    assert.equal(calls[1].headers.Authorization, "Bearer a-new");
    // A renewal that starts after the logout finds nothing to renew.
    assert.equal(await refresh({ transport, files, rejected: "a-new" }), null);
    assert.equal(readGrant(files), null);
    assert.equal(fs.existsSync(`${files.file}.lock`), false);
  } finally {
    finish(dir);
  }
});

test("native logout during a pending sign-in: the exchange that completes later does not bring the grant back", async () => {
  const { signIn, grantFiles, readGrant, logout } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-9");
    const calls = [];
    const transport = async (method, p, { headers } = {}) => {
      calls.push({ path: p, headers });
      if (p === discovery.token_path) return { status: 200, body: JSON.stringify({ access_token: "late-access", token_type: "Bearer", expires_in: 3600 }) };
      return { status: 204, body: "" };
    };
    let callback;
    const waiting = new Promise((resolve) => { callback = resolve; });
    let listening;
    const opened = new Promise((resolve) => { listening = resolve; });
    const pending = signIn({ transport, doc: discovery, files, openBrowser: async () => listening(),
      loopback: async () => ({ redirectUri: "http://127.0.0.1:1/callback", cancel() {}, result: waiting }) });
    await opened;
    // The environment is removed while the browser is still open (session.mjs forget, no transport).
    await logout({ transport: null, files });
    callback({ kind: "code", code: "the-code" });
    assert.equal(await pending, "cancelled");
    assert.equal(readGrant(files), null);
    assert.equal(fs.existsSync(files.file), false);
    // The code is never exchanged, so no token exists to revoke; no mark or lock is left behind.
    assert.deepEqual(calls, []);
    assert.deepEqual(fs.readdirSync(files.dir), []);
  } finally {
    finish(dir);
  }
});

test("native logout during the token exchange: the late grant is revoked, not written", async () => {
  const { signIn, grantFiles, readGrant, logout } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-10");
    const calls = [];
    const transport = async (method, p, { headers } = {}) => {
      calls.push({ path: p, headers });
      if (p === discovery.token_path) {
        await logout({ transport: null, files });
        return { status: 200, body: JSON.stringify({ access_token: "late-access", token_type: "Bearer", expires_in: 3600 }) };
      }
      return { status: 204, body: "" };
    };
    const outcome = await signIn({ transport, doc: discovery, files, openBrowser: async () => {},
      loopback: async () => ({ redirectUri: "http://127.0.0.1:1/callback", cancel() {}, result: Promise.resolve({ kind: "code", code: "c" }) }) });
    assert.equal(outcome, "cancelled");
    assert.equal(readGrant(files), null);
    assert.deepEqual(calls.map((c) => c.path), [discovery.token_path, discovery.logout_path]);
    assert.equal(calls[1].headers.Authorization, "Bearer late-access");
  } finally {
    finish(dir);
  }
});

test("native sign-in with a mark already cancelled opens no browser and no listener", async () => {
  const { signIn, grantFiles, markPending, logout } = await load("native-auth.mjs");
  const dir = home();
  try {
    const files = grantFiles(dir, "env-11");
    const mark = markPending(files);
    await logout({ transport: null, files });
    let listened = false;
    let opened = false;
    const outcome = await signIn({ transport: async () => { throw new Error("no request"); }, doc: discovery, files, mark,
      openBrowser: async () => { opened = true; }, loopback: async () => { listened = true; return { redirectUri: "x", cancel() {}, result: new Promise(() => {}) }; } });
    assert.equal(outcome, "cancelled");
    assert.equal(listened, false);
    assert.equal(opened, false);
  } finally {
    finish(dir);
  }
});

test("a workflow log printed by services.mjs redacts secret-named keys in JSON", async () => {
  const dir = home();
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // A curl stand-in for the gateway: Dagu's run detail, then the step log with JSON secrets.
    fs.writeFileSync(path.join(bin, "curl"), `#!${process.execPath}
const url = process.argv.at(-1);
const body = url.includes("/steps/")
  ? { content: ${JSON.stringify(['{"user":"a","password":"pw-json-leak"}', ...ESCAPED_SECRETS, '{"api_key" : "k-leak"} token: t-leak'].join("\n"))} }
  : { dagRunDetails: { nodes: [{ step: { name: "build" } }] } };
process.stdout.write(JSON.stringify(body) + "\\n<<fyso-gateway>>200 " + url);
`, { mode: 0o755 });
    const { spawnSync } = require("node:child_process");
    const run = spawnSync(process.execPath, [path.join(modDir, "services.mjs"), "log", "flow", "run-1", "unavailable"], {
      env: { PATH: `${bin}:${process.env.PATH}`, NODE_NO_WARNINGS: "1", FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: "env-log",
        FYSO_HERDR_PANEL: "https://panel.skalo.example" }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^build$/m);
    assert.match(run.stdout, /"password":"\[redacted\]"/);
    assert.doesNotMatch(run.stdout, /leak/);
  } finally {
    finish(dir);
  }
});

test("a remote workflow log masks that machine's secret values before it is shown here, and fails closed", async () => {
  const { stopTunnel } = await load("tunnel.mjs");
  const { spawn } = require("node:child_process");
  const dir = home();
  const id = "r-m-log";
  // A password that only the remote project's environment holds, on a step-log line with no label.
  const secret = "Rem0te Pw/7+q";
  const content = [`started with ${secret}`, `url ${encodeURIComponent(secret)}`, `b64 ${Buffer.from(secret).toString("base64")}`].join("\n");
  const server = await listen((req, res) => {
    const body = req.url.includes("/steps/") ? { content } : { dagRunDetails: { nodes: [{ step: { name: "build" } }] } };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // ssh -L stand-in: the tunnel's local socket forwards to the fake gateway.
    fs.writeFileSync(path.join(bin, "ssh"), `#!${process.execPath}
const net = require("node:net");
const [local, , remote] = process.argv[process.argv.indexOf("-L") + 1].split(":");
require("node:fs").rmSync(local, { force: true });
net.createServer((socket) => socket.pipe(net.connect(Number(remote), "127.0.0.1")).pipe(socket)).listen(local,
  () => process.stderr.write("debug1: Local forwarding listening on path " + local + ".\\r\\ndebug1: Entering interactive session.\\r\\n"));
`, { mode: 0o755 });
    // hc exec --on stand-in: the machine's login shell, with the remote project's environment.
    const hcArgs = path.join(dir, "hc.args");
    fs.writeFileSync(path.join(bin, "hc"), `#!/bin/sh
printf '%s\\n' "$@" > "${hcArgs}"
[ -f "${path.join(dir, "hc.fail")}" ] && exit 1
for last; do :; done
echo motd
FYSO_ADMIN_PASSWORD='${secret}' exec sh -c "$last"
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "mise"), '#!/bin/sh\nshift; shift\nexec "$@"\n', { mode: 0o755 });
    const env = { ...process.env, NODE_NO_WARNINGS: "1", PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_FOLDER: dir,
      FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: server.address().port }) };
    delete env.FYSO_ADMIN_PASSWORD;
    const log = () => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(modDir, "services.mjs"), "log", "flow", "run-1", "unavailable"], { env });
      let stdout = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.once("close", (status) => resolve({ status, stdout }));
    });
    const shown = await log();
    assert.equal(shown.status, 0, shown.stdout);
    assert.equal(shown.stdout, "build\nstarted with [redacted]\nurl [redacted]\nb64 [redacted]\n");
    const args = fs.readFileSync(hcArgs, "utf8").split("\n");
    assert.deepEqual(args.slice(0, 4), ["exec", "--on", "m", "--stdin"]);
    // The machine cannot filter it: nothing of the log is shown.
    fs.writeFileSync(path.join(dir, "hc.fail"), "");
    const refused = await log();
    assert.notEqual(refused.status, 0);
    assert.equal(refused.stdout, "unavailable\n");
  } finally {
    stopTunnel({ home: dir, id });
    server.close();
    finish(dir);
  }
});

test("a remote environment's workflow start is checked against that machine's inventory, not this computer's", () => {
  const services = fs.readFileSync(path.join(modDir, "services.mjs"), "utf8");
  assert.match(services, /!client\.remote &&\s*!inventory\(\)/);
  const project = fs.readFileSync(path.join(modDir, "project.js"), "utf8");
  const body = project.slice(project.indexOf("export async function startWorkflow("), project.indexOf("/** The person's session"));
  assert.match(body, /project\.machine/);
  assert.match(body, /await inventory\(project\)/);
  assert.match(body, /workflow\.runnable/);
  assert.match(body, /service\(project, "start", name\)/);
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  assert.doesNotMatch(main, /service\(project, "start"/);
});

// ---- host side ---------------------------------------------------------------------------------

test("remote commands: quoted word by word, run in the machine's interactive login shell, password never in argv", async () => {
  const { remoteScript, REMOTE_SHELL, shQuote, expandHome } = await load("lib.js");
  assert.equal(shQuote("it's"), "'it'\\''s'");
  assert.equal(remoteScript(["mise", "run", "-q", "web-auth:password"], "/srv/fyso/my project"),
    "cd '/srv/fyso/my project' && exec 'mise' 'run' '-q' 'web-auth:password'");
  assert.equal(remoteScript(["a"], "~/Fyso/skalo"), "cd \"$HOME\"'/Fyso/skalo' && exec 'a'");
  assert.equal(expandHome("~/Fyso/skalo", "/srv/skalo"), "/srv/skalo/Fyso/skalo");
  assert.equal(expandHome("/abs", "/srv/skalo"), "/abs");
  assert.deepEqual(REMOTE_SHELL, ["-c", 'exec "${SHELL:-/bin/sh}" -ilc "$1"', "sh"]);
  // session.mjs builds `hc exec --on <machine> -- sh <REMOTE_SHELL> <script>`: only the command is in it.
  const source = fs.readFileSync(path.join(modDir, "session.mjs"), "utf8");
  assert.match(source, /"hc", "exec", "--on", remote\.machine/);
  assert.doesNotMatch(source, /password:\s*\[|argv.*read\.password|args.*read\.password/);
});

test("machines: SSH machines are operable, --via machines are listed but not", async () => {
  const { parseMachines, parseRemoteList, serializeRemoteList, addRemote, remoteId, remoteEnvironments } = await load("lib.js");
  const machines = parseMachines(JSON.stringify({ machines: [
    { name: "mac-mini", target: "skalo@mac-mini.ts.net", via: false, state: "connected" },
    { name: "behind", target: "x@behind", via: true, state: "connected" },
    { name: "-bad", target: "x@y", via: false },
    { name: "no-target", via: false },
  ] }));
  assert.deepEqual(machines.map((m) => [m.name, m.operable]), [["mac-mini", true], ["behind", false], ["no-target", false]]);
  assert.deepEqual(parseMachines("{"), []);
  let list = addRemote([], "mac-mini", "~/Fyso/skalo/");
  list = addRemote(list, "mac-mini", "~/Fyso/skalo");
  assert.deepEqual(list, [{ machine: "mac-mini", folder: "~/Fyso/skalo" }]);
  assert.deepEqual(parseRemoteList(serializeRemoteList(list)), list);
  assert.deepEqual(parseRemoteList(JSON.stringify({ environments: [{ machine: "-x", folder: "/a" }, { machine: "m", folder: "relative" }] })), []);
  assert.equal(remoteId("mac-mini", "/a"), remoteId("mac-mini", "/a"));
  assert.match(remoteId("Mac Mini!", "/a"), /^r-mac-mini-[a-z0-9]+$/);
  const registry = JSON.stringify({ version: 2, environments: [{ id: "e", name: "Skalo", folder: "/srv/s/Fyso/skalo", port: 8500, origin: { kind: "biz" } }] });
  const environments = remoteEnvironments([{ machine: "mac-mini", folder: "/srv/s/Fyso/skalo" }, { machine: "behind", folder: "/srv/x" }], { "mac-mini": registry }, machines);
  assert.deepEqual(environments.map((e) => [e.machine, e.folder, e.port, e.operable, e.biz]), [
    ["mac-mini", "/srv/s/Fyso/skalo", 8500, true, true],
    ["behind", "/srv/x", null, false, false],
  ]);
  assert.ok(environments.every((e) => /^[A-Za-z0-9_-]{1,64}$/.test(e.id)));
});

// ---- local tabs for remote environments, and removal -------------------------------------------

test("a remote environment's log and message tabs run the local helper through the tunnel, with no secret in argv", async () => {
  // project.js imports "herdr": give it a stand-in module next to a copy of the mod files.
  const dir = home();
  try {
    fs.mkdirSync(path.join(dir, "node_modules", "herdr"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "herdr", "package.json"), JSON.stringify({ name: "herdr", main: "index.js" }));
    fs.writeFileSync(path.join(dir, "node_modules", "herdr", "index.js"),
      "const calls = [];\nexports.calls = calls;\nexports.appHome = () => '/srv/app-home';\n" +
      "exports.exec = async (command, argv, options) => { calls.push({ command, argv, options }); return { code: 0, stdout: '{}' }; };\n" +
      "exports.readTextFile = async () => null;\nexports.writeTextFile = async () => {};\n");
    for (const file of ["project.js", "lib.js"]) fs.copyFileSync(path.join(modDir, file), path.join(dir, file));
    fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
    const mod = await import(pathToFileURL(path.join(dir, "project.js")).href);
    const stub = await import(pathToFileURL(path.join(dir, "node_modules", "herdr", "index.js")).href);
    const remote = { id: "r-m-1", machine: "m", target: "u@h", port: 8500, folder: "/srv/skalo", panelUrl: "https://panel.skalo.example", socket: "/tmp/fyso-s-8500.sock" };
    const log = mod.logTab(remote, "wf", "run1", "n/a", "close");
    const message = mod.messageTab(remote, "bot1", "msg", "n/a", "close");
    for (const argv of [log, message]) {
      const words = argv.join(" ");
      assert.ok(words.includes("services.mjs"), "runs the helper");
      assert.ok(!argv.includes("mise"), "no project mise on this computer");
      assert.ok(argv.includes('FYSO_HERDR_REMOTE={"machine":"m","target":"u@h","port":8500}'));
      assert.ok(argv.includes("FYSO_HERDR_ENV=r-m-1"));
      assert.doesNotMatch(words, /password|token|secret|Bearer/i);
    }
    assert.ok(log.includes("log") && message.includes("message"));
    // The helper's own calls from the mod run here, not in the remote folder.
    await mod.session(remote, "status");
    const last = stub.calls.at(-1);
    assert.equal(last.options.cwd, undefined);
    assert.equal(last.options.on, undefined);
    // A log of a process is a terminal of the machine itself.
    // ... whose lines are redacted on that machine before they reach the terminal.
    assert.deepEqual(mod.processLogTab(remote, "caddy", "n/a"), ["mise", "exec", "--", "node", "-e", mod.REMOTE_PROCESS_LOG, "caddy"]);
    // Host commands go to the machine, quoted, in its interactive login shell.
    await mod.hostExec(remote, "mise", ["run", "up"], { cwd: remote.folder });
    const host = stub.calls.at(-1);
    assert.equal(host.command, "sh");
    assert.equal(host.options.on, "m");
    assert.equal(host.argv.at(-1), "cd '/srv/skalo' && exec 'mise' 'run' 'up'");
  } finally {
    finish(dir);
  }
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  assert.match(main, /logTab\(project, name, run_\.id[^\n]*null, null, true\)/);
  assert.match(main, /messageTab\(project, bot\.id[^\n]*\), null, null, true\)/);
  assert.match(main, /companion \? appHome\(\) : project\.folder/);
});

test("processLogs of a remote environment hands the remote script's lines to its consumer", async () => {
  const dir = home();
  try {
    fs.mkdirSync(path.join(dir, "node_modules", "herdr"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "herdr", "package.json"), JSON.stringify({ name: "herdr", main: "index.js" }));
    // The machine answers as REMOTE_PROCESS_LOG does: login-shell noise, then `{lines: [...]}`.
    fs.writeFileSync(path.join(dir, "node_modules", "herdr", "index.js"),
      "const calls = [];\nexports.calls = calls;\nexports.appHome = () => '/srv/app-home';\n" +
      "exports.exec = async (command, argv, options) => { calls.push({ command, argv, options }); " +
      "return { code: 0, stdout: 'motd\\n' + JSON.stringify({ lines: ['caddy started', 'token=abc'] }) + '\\n' }; };\n" +
      "exports.readTextFile = async () => null;\nexports.writeTextFile = async () => {};\n");
    for (const file of ["project.js", "lib.js"]) fs.copyFileSync(path.join(modDir, file), path.join(dir, file));
    fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
    const mod = await import(pathToFileURL(path.join(dir, "project.js")).href);
    const remote = { id: "r-m-1", machine: "m", target: "u@h", port: 8500, folder: "/srv/skalo", panelUrl: "https://panel.skalo.example", socket: "/tmp/fyso-s-8500.sock" };
    assert.deepEqual(await mod.processLogs(remote, "caddy", 8), { lines: ["caddy started", "token=[redacted]"] });
  } finally {
    finish(dir);
  }
});

test("removing a remote environment: list entry gone, tunnel stopped, grant, jar and state deleted", async () => {
  const { removeRemote, addRemote, remoteId } = await load("lib.js");
  let list = addRemote(addRemote([], "m", "~/a"), "m", "/srv/b");
  list = removeRemote(list, remoteId("m", "/srv/x/a"), { m: "/srv/x" });
  assert.deepEqual(list, [{ machine: "m", folder: "/srv/b" }]);

  const { spawn } = require("node:child_process");
  const { grantFiles, writeGrant } = await load("native-auth.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const seen = [];
  const server = await listenSocket((req, res) => { seen.push([req.method, req.url, req.headers.authorization]); res.writeHead(204).end(); });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const id = "r-m-2";
    const grant = grantFiles(dir, id);
    writeGrant(grant, { access_token: "opaque", refresh_token: "r", expires_at: Date.now() + 3600_000,
      token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout" });
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.jar, "# jar\n");
    fs.writeFileSync(session.state, "{}");
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    const exited = new Promise((resolve) => supervisor.once("exit", resolve));
    const child = spawn(process.execPath, ["--experimental-strip-types", path.join(modDir, "session.mjs"), "forget"], {
      env: { ...process.env, NODE_NO_WARNINGS: "1", FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
        FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) },
    });
    const run = { stdout: "", stderr: "" };
    child.stdout.on("data", (c) => { run.stdout += c; });
    child.stderr.on("data", (c) => { run.stderr += c; });
    await new Promise((resolve) => child.once("close", resolve));
    // The extension was asked to revoke, with the bearer, through the (live) tunnel's local end.
    assert.deepEqual(seen, [["POST", "/extensions/biz/native/logout", "Bearer opaque"]]);
    assert.match(run.stdout, /forgotten/, run.stderr);
    await exited;
    for (const file of [grant.file, session.jar, session.state, tunnel.state]) assert.equal(fs.existsSync(file), false, file);
    assert.doesNotMatch(run.stdout + run.stderr, /opaque/);
  } finally {
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

// ---- review fixes: tunnel ownership, remote admin user, remote log redaction, removal without target --

test("ensureTunnel: concurrent callers start one supervisor; only the owner deletes the state", async () => {
  const { ensureTunnel, tunnelFiles, readTunnel, releaseTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-3");
    const socket = privateSocketIn(dir);
    const spawns = [];
    let pending = false;
    const deps = {
      spawn: (command, argv) => { spawns.push(argv); pending = true; return { pid: 777, unref() {} }; },
      // The detached supervisor publishes its state a moment after it starts.
      sleep: async () => {
        if (pending) { pending = false; fs.writeFileSync(files.state, JSON.stringify({ pid: 777, socket, target: "u@h", remotePort: 8500 })); }
        await new Promise((r) => setImmediate(r));
      },
      alive: (pid) => pid === 777, now: () => Date.now(), reachable: async (given) => given === socket,
    };
    const base = { home: dir, id: "env-3", target: "u@h", remotePort: 8500, script: "/x/tunnel.mjs" };
    assert.deepEqual(await Promise.all([ensureTunnel(base, deps), ensureTunnel(base, deps)]), [socket, socket]);
    assert.equal(spawns.length, 1);
    // A supervisor that does not own the state leaves it; the owner removes it.
    releaseTunnel(files, 778);
    assert.equal(readTunnel(files).pid, 777);
    releaseTunnel(files, 777);
    assert.equal(fs.existsSync(files.state), false);
  } finally {
    finish(dir);
  }
});

test("tunnel supervisor: stops when another supervisor took the state over", async () => {
  const { supervise, tunnelFiles } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-4");
    const ssh = fakeSsh();
    const deps = { spawn: ssh.spawn, now: () => Date.now(), socket: async () => "/tmp/fyso-tunnel-x/s", sleep: () => new Promise((r) => setImmediate(r)) };
    const done = supervise({ files, target: "u@h", remotePort: 8500 }, deps);
    await until(() => ssh.children.length === 1);
    fs.writeFileSync(files.state, JSON.stringify({ pid: process.pid + 1, socket: null, target: "u@h", remotePort: 8500 }));
    ssh.children[0].emit("exit", 255);
    await done;
    assert.equal(ssh.children.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(files.state, "utf8")).pid, process.pid + 1);
  } finally {
    finish(dir);
  }
});

// Values whose escaped quotes and backslashes must not end the redacted field early.
const ESCAPED_SECRETS = [
  String.raw`{"password":"ab\"cd-leak","user":"a"}`,
  String.raw`{"password":"ab\\","token":"t\\\"x-leak"}`,
  String.raw`log {\"password\":\"ab\\\"cd-leak\",\"user\":1}`,
  String.raw`log {\"secret\":\"a\\\\\",\"api_key\":\"k\\\\\\\"leak\"}`,
  String.raw`password='a\'b-leak' next`,
];

test("redaction keeps escaped quotes and backslashes inside the redacted value", async () => {
  const { redactText } = await load("lib.js");
  assert.deepEqual(ESCAPED_SECRETS.map(redactText), [
    String.raw`{"password":"[redacted]","user":"a"}`,
    String.raw`{"password":"[redacted]","token":"[redacted]"}`,
    String.raw`log {\"password\":\"[redacted]\",\"user\":1}`,
    String.raw`log {\"secret\":\"[redacted]\",\"api_key\":\"[redacted]\"}`,
    String.raw`password='[redacted]' next`,
  ]);
});

test("a remote process log tab redacts each line on the remote machine", async () => {
  const { REMOTE_PROCESS_LOG } = await load("lib.js");
  const dir = home();
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "mise"), '#!/bin/sh\necho "args $*"\necho "login password=hunter2 Authorization: Bearer abc.def"\necho "token: s3cr3t" >&2\n'
      + 'echo \'{"user":"a","password":"pw-json-1"} {\\"password\\":\\"pw-json-2\\"}\'\n'
      + 'echo "Cookie: sid=ck-1; other=ck-2"\necho "< Set-Cookie: fyso_session=ck-3; Path=/; HttpOnly"\n'
      + `cat "${path.join(dir, "escaped.log")}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "escaped.log"), ESCAPED_SECRETS.join("\n") + "\n");
    const { spawnSync } = require("node:child_process");
    const run = spawnSync(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy"], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /args run logs -- caddy/);
    assert.match(run.stdout, /password=\[redacted\]/);
    assert.match(run.stdout, /Bearer \[redacted\]/);
    assert.match(run.stdout, /token=\[redacted\]/);
    assert.match(run.stdout, /"password":"\[redacted\]"/);
    assert.match(run.stdout, /Cookie: \[redacted\]/);
    assert.match(run.stdout, /Set-Cookie: \[redacted\]/);
    assert.doesNotMatch(run.stdout, /hunter2|abc\.def|s3cr3t|pw-json|ck-\d|leak/);
  } finally {
    finish(dir);
  }
});

test("a remote process log masks the project's secret values on that machine, even on a line with no label", async () => {
  const { REMOTE_PROCESS_LOG } = await load("lib.js");
  const dir = home();
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const secret = "Adm1n Pw/9+x";
    const lines = [`started with ${secret}`, `url ${encodeURIComponent(secret)}`, `b64 ${Buffer.from(secret).toString("base64")}`];
    fs.writeFileSync(path.join(bin, "mise"), `#!/bin/sh\ncat "${path.join(dir, "plain.log")}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "plain.log"), lines.join("\n") + "\n");
    // process-compose's tail, as curl prints it from the socket.
    fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\necho "$*" > "${path.join(dir, "curl.args")}"\ncat "${path.join(dir, "tail.json")}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "tail.json"), JSON.stringify({ logs: lines }));
    const { spawnSync } = require("node:child_process");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FYSO_ADMIN_PASSWORD: secret };
    const stream = spawnSync(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy"], { env, encoding: "utf8" });
    assert.equal(stream.status, 0, stream.stderr);
    assert.equal(stream.stdout, "started with [redacted]\nurl [redacted]\nb64 [redacted]\n");
    const tail = spawnSync(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy", "50", "/run/pc.sock"], { env, encoding: "utf8" });
    assert.equal(tail.status, 0, tail.stderr);
    assert.deepEqual(JSON.parse(tail.stdout), { lines: ["started with [redacted]", "url [redacted]", "b64 [redacted]"] });
    assert.match(fs.readFileSync(path.join(dir, "curl.args"), "utf8"), /--unix-socket \/run\/pc\.sock http:\/\/localhost\/process\/logs\/caddy\/0\/50/);
  } finally {
    finish(dir);
  }
});

// ---- the shared secret filter (lib.js REDACTOR): one helper for the remote script, services.mjs and project.js --

const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nBKcwggSjAgEAAoIBAQC7leakleak01\n-----END PRIVATE KEY-----";

test("the shared filter masks a multiline value whole, each of its lines, a value with no label and a JSON-escaped quote", async () => {
  const { envSecrets, redactor } = (await load("lib.js")).loadRedactor();
  const filter = redactor(envSecrets({ DEPLOY_KEY: PEM, FYSO_TOKEN: 'ab"cd-quoted', HOME: "/not/secret", PATH: "x" }));
  // The whole PEM, before any split into lines.
  assert.equal(filter.text(`key:\n${PEM}\nnext`), "key:\n[redacted]\nnext");
  // Re-indented (other line breaks and spaces): each line on its own.
  const shown = filter.text(PEM.split("\n").map((line) => `  ${line}`).join("\r\n"));
  assert.doesNotMatch(shown, /MIIEvQ|BKcwgg|leak/);
  // A value on a line with no secret-named label.
  assert.equal(filter.text("connecting as ab\"cd-quoted now"), "connecting as [redacted] now");
  // The same value inside a JSON string (escaped quote), once and twice escaped.
  assert.equal(filter.text(JSON.stringify({ note: 'ab"cd-quoted' })), '{"note":"[redacted]"}');
  assert.doesNotMatch(filter.text(JSON.stringify(JSON.stringify({ note: 'ab"cd-quoted' }))), /cd-quoted/);
  // Variables that are not secret-named are not values to mask.
  assert.equal(filter.text("/not/secret"), "/not/secret");
});

test("the shared filter's stream masks a value split between chunks and emits whole lines", async () => {
  const { redactor } = (await load("lib.js")).loadRedactor();
  const text = `boot\nloaded ${PEM}\nready Adm1n-Pw-77\ndone\n`;
  for (const size of [1, 3, 7, 16, 40]) {
    const stream = redactor([PEM, "Adm1n-Pw-77"]).stream();
    let out = "";
    for (let at = 0; at < text.length; at += size) out += stream.push(text.slice(at, at + size));
    out += stream.end();
    assert.equal(out, "boot\nloaded [redacted]\nready [redacted]\ndone\n", `chunks of ${size}`);
  }
});

test("the shared filter's stream emits each whole line while the stream is still open", async () => {
  const { redactor } = (await load("lib.js")).loadRedactor();
  const stream = redactor([PEM, "Adm1n-Pw-77"]).stream();
  // A short line with long known values: shown at once, not when more text arrives or the stream ends.
  assert.equal(stream.push("service ready\n"), "service ready\n");
  assert.equal(stream.push("token Adm1n-Pw-77 used\npartial"), "token [redacted] used\n");
  // A line that may start a multiline value is held back until it cannot be one any more.
  assert.equal(stream.push("\nloaded -----BEGIN PRIVATE KEY-----\n"), "partial\n");
  assert.equal(stream.push("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n"), "");
  // Not the known value after all: released, its lines still masked one by one.
  assert.equal(stream.push("other\n"), "loaded [redacted]\n[redacted]\nother\n");
  assert.equal(stream.end(), "");
});

test("a remote process log tab shows a line before the stream closes", async () => {
  const { REMOTE_PROCESS_LOG } = await load("lib.js");
  const dir = home();
  const { spawn } = require("node:child_process");
  let child;
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // `mise run logs` of a quiet process: one line, then the follow stays open.
    fs.writeFileSync(path.join(bin, "mise"), `#!${process.execPath}\nprocess.stdout.write("service ready\\n");\nsetInterval(() => {}, 1000);\n`, { mode: 0o755 });
    child = spawn(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEPLOY_PRIVATE_KEY: PEM, FYSO_TOKEN: "Adm1n-Pw-77" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const shown = await new Promise((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error(`nothing shown while open: ${JSON.stringify(out)}`)), 5000);
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        out += chunk;
        if (out.includes("\n")) { clearTimeout(timer); resolve(out); }
      });
      child.on("exit", () => { clearTimeout(timer); reject(new Error(`closed before showing: ${JSON.stringify(out)}`)); });
    });
    assert.equal(shown, "service ready\n");
    assert.equal(child.exitCode, null, "the follow is still open");
  } finally {
    child?.kill("SIGKILL");
    finish(dir);
  }
});

test("a remote process log delivers the whole log to a slow reader and keeps mise's exit code", async () => {
  const { REMOTE_PROCESS_LOG } = await load("lib.js");
  const dir = home();
  const { spawn } = require("node:child_process");
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    // `mise run logs` writes a large log at once and exits 3 right away.
    const line = "x".repeat(99) + "\n";
    const count = 25200;
    fs.writeFileSync(path.join(bin, "mise"), `#!${process.execPath}
process.stdout.write(${JSON.stringify(line)}.repeat(${count}), () => process.exit(3));
`, { mode: 0o755 });
    const child = spawn(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy"], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const [bytes, code] = await new Promise((resolve, reject) => {
      let received = 0;
      const timer = setTimeout(() => reject(new Error(`timed out after ${received} bytes`)), 30000);
      // A slow reader: pause after each chunk so the helper's stdout stays backed up.
      child.stdout.on("data", (chunk) => {
        received += chunk.length;
        child.stdout.pause();
        setTimeout(() => child.stdout.resume(), 2);
      });
      child.on("close", (exitCode) => { clearTimeout(timer); resolve([received, exitCode]); });
    });
    assert.equal(bytes, line.length * count);
    assert.equal(code, 3);
  } finally {
    finish(dir);
  }
});

test("a remote process log masks a multiline value split between chunks, in the stream, the tail and stdin", async () => {
  const { REMOTE_PROCESS_LOG } = await load("lib.js");
  const dir = home();
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const log = `boot\nloaded ${PEM}\nready\n`;
    // `mise run logs` writes the key in pieces, so it reaches the filter split across chunks.
    const pieces = log.match(/[\s\S]{1,9}/g);
    fs.writeFileSync(path.join(dir, "pieces.json"), JSON.stringify(pieces));
    fs.writeFileSync(path.join(bin, "mise"), `#!${process.execPath}
const pieces = require(${JSON.stringify(path.join(dir, "pieces.json"))});
(function next(i) { if (i < pieces.length) process.stdout.write(pieces[i], () => setTimeout(next, 5, i + 1)); })(0);
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh\ncat "${path.join(dir, "tail.json")}"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, "tail.json"), JSON.stringify({ logs: log.trimEnd().split("\n") }));
    const { spawnSync } = require("node:child_process");
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEPLOY_PRIVATE_KEY: PEM };
    const stream = spawnSync(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy"], { env, encoding: "utf8" });
    assert.equal(stream.status, 0, stream.stderr);
    assert.equal(stream.stdout, "boot\nloaded [redacted]\nready\n");
    const tail = spawnSync(process.execPath, ["-e", REMOTE_PROCESS_LOG, "caddy", "50", "/run/pc.sock"], { env, encoding: "utf8" });
    assert.deepEqual(JSON.parse(tail.stdout), { lines: ["boot", "loaded [redacted]", "ready"] });
    const piped = spawnSync(process.execPath, ["-e", REMOTE_PROCESS_LOG], { env, input: log, encoding: "utf8" });
    assert.deepEqual(JSON.parse(piped.stdout), { lines: ["boot", "loaded [redacted]", "ready", ""] });
  } finally {
    finish(dir);
  }
});

test("services.mjs streams a local process log through the shared filter, split chunks included", async () => {
  const dir = home();
  try {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    const pieces = `boot\nloaded ${PEM}\nurl ab"cd-quoted\n`.match(/[\s\S]{1,5}/g);
    fs.writeFileSync(path.join(dir, "pieces.json"), JSON.stringify(pieces));
    fs.writeFileSync(path.join(bin, "mise"), `#!${process.execPath}
const pieces = require(${JSON.stringify(path.join(dir, "pieces.json"))});
(function next(i) { if (i < pieces.length) process.stderr.write(pieces[i], () => setTimeout(next, 5, i + 1)); })(0);
`, { mode: 0o755 });
    const { spawnSync } = require("node:child_process");
    const run = spawnSync(process.execPath, [path.join(modDir, "services.mjs"), "process-log", "caddy", "", "unavailable"], {
      env: { PATH: `${bin}:${process.env.PATH}`, NODE_NO_WARNINGS: "1", FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: "env-plog",
        FYSO_HERDR_PANEL: "https://panel.skalo.example", SSH_PRIVATE_KEY: PEM, FYSO_TOKEN: 'ab"cd-quoted' }, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "boot\nloaded [redacted]\nurl [redacted]\n");
  } finally {
    finish(dir);
  }
});

test("project.js filters a remote tail again with the shared rules, on the whole text", async () => {
  const { redactText } = await load("lib.js");
  assert.equal(redactText("a\x1b[31mred\x1b[0m password=hunter2\nAuthorization: Bearer abc.def"),
    "ared password=[redacted]\nAuthorization: Bearer [redacted]");
});

function runSession(command, env) {
  const { spawn } = require("node:child_process");
  const child = spawn(process.execPath, ["--experimental-strip-types", path.join(modDir, "session.mjs"), command], { env: { ...process.env, NODE_NO_WARNINGS: "1", ...env } });
  const run = { stdout: "", stderr: "" };
  child.stdout.on("data", (c) => { run.stdout += c; });
  child.stderr.on("data", (c) => { run.stderr += c; });
  return new Promise((resolve) => child.once("close", () => resolve(run)));
}

test("removing a remote environment whose machine is gone from hc still deletes its grant, jar and state", async () => {
  const { grantFiles, writeGrant } = await load("native-auth.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  try {
    const id = "r-m-3";
    const grant = grantFiles(dir, id);
    writeGrant(grant, { access_token: "opaque", refresh_token: "r", expires_at: Date.now() + 3600_000,
      token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout" });
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.jar, "# jar\n");
    fs.writeFileSync(session.state, "{}");
    const run = await runSession("forget", { FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_PANEL: "https://panel.skalo.example",
      FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: null, port: 8500 }) });
    assert.match(run.stdout, /"result":"forgotten"/, run.stderr);
    for (const file of [grant.file, session.jar, session.state]) assert.equal(fs.existsSync(file), false, file);
  } finally {
    finish(dir);
  }
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  assert.match(main, /result === "forgotten"/);
  assert.match(main, /"remote\.removeFailed"/);
});

test("a remote password login sends the remote project's admin user with its password", async () => {
  const { spawn } = require("node:child_process");
  const { tunnelFiles } = await load("tunnel.mjs");
  const dir = home();
  const logins = [];
  const server = await listenSocket((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      if (req.method === "POST" && req.url === "/api/user/login") { logins.push(JSON.parse(body)); return res.writeHead(200).end("{}"); }
      res.writeHead(req.url.startsWith("/.well-known") || req.url.includes("native") ? 404 : 401).end();
    });
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const id = "r-m-4";
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, socket: server.address(), target: "u@h", remotePort: 8500 }));
    // `hc exec` on the remote machine: shell noise, then the project's admin user and its password.
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "hc"), '#!/bin/sh\necho "welcome"\necho "ops"\necho "pw-remote"\n', { mode: 0o755 });
    const env = { ...process.env };
    delete env.FYSO_ADMIN_USER;
    await runSession("sign-in", { ...env, PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_FOLDER: "/srv/skalo",
      FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) });
    assert.ok(logins.length >= 1, "a login was sent");
    assert.deepEqual(logins[0], { username: "ops", password: "pw-remote" });
  } finally {
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

test("removing a remote environment while its sign-in waits for discovery: no browser, grant, jar, state or tunnel come back", async () => {
  const { spawn } = require("node:child_process");
  const { grantFiles } = await load("native-auth.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(req.url);
    if (req.url === "/.well-known/fyso-native-sign-in") {
      await held;
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(discovery));
    }
    res.writeHead(404).end();
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const wait = async (condition, ms = 15_000) => {
    for (const start = Date.now(); !condition(); ) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    const id = "r-m-5";
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    // The system browser: any call leaves a file behind (and fails, so a regression ends quickly).
    const bin = path.join(dir, "bin");
    const browserLog = path.join(dir, "browser.log");
    fs.mkdirSync(bin);
    for (const name of ["open", "xdg-open"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "$@" >> "${browserLog}"\nexit 1\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const signing = runSession("sign-in", env);
    await wait(() => requests.includes("/.well-known/fyso-native-sign-in"));
    const exited = new Promise((resolve) => supervisor.once("exit", resolve));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    await exited;
    release();
    const run = await signing;
    assert.match(run.stdout, /"result":"removed"/, run.stderr);
    assert.equal(fs.existsSync(browserLog), false, "the browser was not opened");
    const grant = grantFiles(dir, id);
    const session = sessionFiles(dir, id);
    for (const file of [grant.file, session.jar, session.state, tunnel.state]) assert.equal(fs.existsSync(file), false, file);
    assert.deepEqual(fs.existsSync(grant.dir) ? fs.readdirSync(grant.dir) : [], []);
    assert.deepEqual(requests, ["/.well-known/fyso-native-sign-in"]);
  } finally {
    release();
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

test("a sign-in cancelled by removal and answered after the same environment was added again leaves the new state and tunnel alone", async () => {
  const { spawn } = require("node:child_process");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(req.url);
    if (req.url === "/.well-known/fyso-native-sign-in") {
      // The old sign-in's discovery waits; the new generation's finds no native sign-in.
      if (requests.filter((r) => r === req.url).length === 1) {
        await held;
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(discovery));
      }
      return res.writeHead(404).end();
    }
    if (req.url === "/api/panel-access") {
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ capabilities: ["app:panel"] }));
    }
    res.writeHead(404).end();
  });
  const first = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const second = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const wait = async (condition, ms = 15_000) => {
    for (const start = Date.now(); !condition(); ) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    const id = "r-m-9";
    const tunnel = tunnelFiles(dir, id);
    const session = sessionFiles(dir, id);
    const record = (child) => JSON.stringify({ pid: child.pid, identity: processIdentity(child.pid), socket: server.address(), target: "u@h", remotePort: 8500 });
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, record(first));
    const bin = path.join(dir, "bin");
    const browserLog = path.join(dir, "browser.log");
    fs.mkdirSync(bin);
    for (const name of ["open", "xdg-open"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "$@" >> "${browserLog}"\nexit 1\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const signing = runSession("sign-in", env);
    await wait(() => requests.includes("/.well-known/fyso-native-sign-in"));
    const exited = new Promise((resolve) => first.once("exit", resolve));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    await exited;
    // The same environment is added again (main.js deletes its removed mark): its tunnel is up and a status read completes.
    assert.equal(fs.existsSync(session.removed), true, "the removal is remembered");
    fs.rmSync(session.removed);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, record(second));
    const read = await runSession("status", env);
    assert.match(read.stdout, /"state":"signed-in"/, read.stderr);
    const state = fs.readFileSync(session.state, "utf8");
    release();
    const run = await signing;
    assert.match(run.stdout, /"result":"removed"/, run.stderr);
    assert.equal(fs.existsSync(browserLog), false, "the browser was not opened");
    assert.equal(fs.readFileSync(session.state, "utf8"), state, "the new generation's state is kept");
    assert.equal(fs.readFileSync(tunnel.state, "utf8"), record(second), "the new generation's tunnel is kept");
    assert.equal(second.exitCode, null, "the new tunnel supervisor was not signalled");
  } finally {
    release();
    first.kill();
    second.kill();
    server.close();
    finish(dir);
  }
});

test("a status read that starts while the removal's revocation is pending writes no state and opens no tunnel", async () => {
  const { spawn } = require("node:child_process");
  const { grantFiles, writeGrant } = await load("native-auth.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    // The revocation waits until the status read has started.
    if (req.url === "/extensions/biz/native/logout") await held;
    res.writeHead(204).end();
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const id = "r-m-11";
    const grant = grantFiles(dir, id);
    writeGrant(grant, { access_token: "opaque", refresh_token: "r", expires_at: Date.now() + 3600_000,
      token_path: "/extensions/biz/native/token", logout_path: "/extensions/biz/native/logout" });
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "old" }));
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    // A new tunnel (`ssh`) or a remote password read (`hc`) is logged and fails.
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    for (const name of ["ssh", "hc"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> "${calls}"\nexit 255\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_FOLDER: "/srv/skalo",
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const removing = runSession("forget", env);
    for (const start = Date.now(); !requests.includes("POST /extensions/biz/native/logout"); ) {
      if (Date.now() - start > 15_000) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
    const reading = runSession("status", env);
    // Give the read time to reach the grant lock the removal holds.
    await new Promise((r) => setTimeout(r, 500));
    release();
    const removal = await removing;
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    const run = await reading;
    assert.match(run.stdout, /"state":"signed-out"/, run.stderr);
    for (const file of [grant.file, session.jar, session.state, tunnel.state]) assert.equal(fs.existsSync(file), false, file);
    assert.deepEqual(fs.existsSync(grant.dir) ? fs.readdirSync(grant.dir) : [], []);
    assert.equal(fs.existsSync(calls), false, "no new tunnel and no password read");
    assert.deepEqual(requests, ["POST /extensions/biz/native/logout"]);
    // Later automatic reads still write nothing until the environment is added again.
    const later = await runSession("status", env);
    assert.match(later.stdout, /"state":"signed-out"/, later.stderr);
    assert.equal(fs.existsSync(session.state), false);
  } finally {
    release();
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

test("removing a password remote environment while a status read is in flight: no tunnel, login, jar or state come back", async () => {
  const { spawn } = require("node:child_process");
  const { grantFiles } = await load("native-auth.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === "/api/panel-access") {
      // The first read waits until the environment is removed, then finds the web login expired.
      if (requests.filter((r) => r.endsWith("/api/panel-access")).length === 1) await held;
      return res.writeHead(401).end();
    }
    if (req.method === "POST" && req.url === "/api/user/login") {
      return res.writeHead(200, { "Set-Cookie": "fyso_session=s1; Path=/; HttpOnly", "Content-Type": "application/json" }).end("{}");
    }
    res.writeHead(404).end();
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const wait = async (condition, ms = 15_000) => {
    for (const start = Date.now(); !condition(); ) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    const id = "r-m-6";
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    // `hc exec` reading the remote password: any call is logged. `ssh` (a new tunnel) is logged and fails.
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "hc"), `#!/bin/sh\necho hc >> "${calls}"\necho ops\necho pw-remote\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\necho ssh >> "${calls}"\nexit 255\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_FOLDER: "/srv/skalo",
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const reading = runSession("status", env);
    await wait(() => requests.includes("GET /api/panel-access"));
    const exited = new Promise((resolve) => supervisor.once("exit", resolve));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    await exited;
    release();
    const run = await reading;
    assert.match(run.stdout, /"state":"signed-out"/, run.stderr);
    assert.equal(fs.existsSync(calls), false, "no password read and no new tunnel");
    const grant = grantFiles(dir, id);
    const session = sessionFiles(dir, id);
    for (const file of [grant.file, session.jar, session.state, tunnel.state]) assert.equal(fs.existsSync(file), false, file);
    assert.deepEqual(fs.existsSync(grant.dir) ? fs.readdirSync(grant.dir) : [], []);
    assert.ok(!requests.some((r) => r.includes("/api/user/login")), "no login was sent");
  } finally {
    release();
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

test("signing out of a password remote environment while a status read is in flight: no login, cookie or signed-in state come back", async () => {
  const { spawn } = require("node:child_process");
  const { grantFiles } = await load("native-auth.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === "/api/panel-access") {
      // The first read waits until the person signed out, then finds the web login expired.
      if (requests.filter((r) => r.endsWith("/api/panel-access")).length === 1) await held;
      return res.writeHead(401).end();
    }
    if (req.method === "POST" && req.url === "/api/user/login") {
      return res.writeHead(200, { "Set-Cookie": "fyso_session=s2; Path=/; HttpOnly", "Content-Type": "application/json" }).end("{}");
    }
    if (req.method === "POST" && req.url === "/api/session/logout") return res.writeHead(200).end("{}");
    res.writeHead(404).end();
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const wait = async (condition, ms = 15_000) => {
    for (const start = Date.now(); !condition(); ) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    const id = "r-m-7";
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.jar, "# jar\n");
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", signedOut: false }));
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "hc"), `#!/bin/sh\necho hc >> "${calls}"\necho ops\necho pw-remote\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\necho ssh >> "${calls}"\nexit 255\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_FOLDER: "/srv/skalo",
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const reading = runSession("status", env);
    await wait(() => requests.includes("GET /api/panel-access"));
    const out = await runSession("sign-out", env);
    assert.match(out.stdout, /"result":"signed-out"/, out.stderr);
    release();
    const run = await reading;
    assert.match(run.stdout, /"state":"signed-out"/, run.stderr);
    assert.equal(fs.existsSync(calls), false, "no password read and no new tunnel");
    assert.ok(!requests.some((r) => r.includes("/api/user/login")), "no login was sent");
    assert.equal(fs.existsSync(session.jar) && fs.readFileSync(session.jar, "utf8").includes("fyso_session"), false, "no cookie restored");
    const { epoch, life, ...saved } = JSON.parse(fs.readFileSync(session.state, "utf8"));
    assert.deepEqual(saved, { state: "signed-out", signedOut: true, bizSession: false });
    assert.match(epoch, /^[0-9a-f]{24}$/);
    assert.match(life, /^[0-9a-f]{24}$/);
    const grant = grantFiles(dir, id);
    assert.deepEqual(fs.existsSync(grant.dir) ? fs.readdirSync(grant.dir).filter((name) => name.includes(".pending-")) : [], []);
  } finally {
    release();
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

test("a status read that starts while a remote sign-out is ending the session does not sign back in", async () => {
  const { spawn } = require("node:child_process");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === "/api/panel-access") return res.writeHead(401).end();
    if (req.method === "POST" && req.url === "/api/user/login") {
      return res.writeHead(200, { "Set-Cookie": "fyso_session=s3; Path=/; HttpOnly", "Content-Type": "application/json" }).end("{}");
    }
    // The gateway is still processing the logout when the status read starts.
    if (req.method === "POST" && req.url === "/api/session/logout") { await held; return res.writeHead(200).end("{}"); }
    res.writeHead(404).end();
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  const wait = async (condition, ms = 15_000) => {
    for (const start = Date.now(); !condition(); ) {
      if (Date.now() - start > ms) throw new Error("timed out");
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  try {
    const id = "r-m-8";
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.jar, "# jar\n");
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", signedOut: false }));
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "hc"), `#!/bin/sh\necho hc >> "${calls}"\necho ops\necho pw-remote\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "ssh"), `#!/bin/sh\necho ssh >> "${calls}"\nexit 255\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_FOLDER: "/srv/skalo",
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const signingOut = runSession("sign-out", env);
    await wait(() => requests.includes("POST /api/session/logout"));
    // Started after the logout cleared the pending marks: it still reads the old, signed-in state.
    const reading = runSession("status", env);
    await wait(() => requests.includes("GET /api/panel-access"));
    release();
    const out = await signingOut;
    assert.match(out.stdout, /"result":"signed-out"/, out.stderr);
    const run = await reading;
    assert.match(run.stdout, /"state":"signed-out"/, run.stderr);
    assert.equal(fs.existsSync(calls), false, "no password read and no new tunnel");
    assert.ok(!requests.some((r) => r.includes("/api/user/login")), "no login was sent");
    assert.equal(fs.existsSync(session.jar) && fs.readFileSync(session.jar, "utf8").includes("fyso_session"), false, "no cookie restored");
    const { epoch, life, ...saved } = JSON.parse(fs.readFileSync(session.state, "utf8"));
    assert.deepEqual(saved, { state: "signed-out", signedOut: true, bizSession: false });
    assert.match(epoch, /^[0-9a-f]{24}$/);
    assert.match(life, /^[0-9a-f]{24}$/);
  } finally {
    release();
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

// ---- review fixes (2): supervisor identity, `~` ids, removal errors ------------------------------

test("ensureTunnel records the new supervisor under the lock: a slow start is waited for, not duplicated", async () => {
  const { ensureTunnel, supervise, tunnelFiles, readTunnel } = await load("tunnel.mjs");
  const dir = home();
  try {
    const files = tunnelFiles(dir, "env-5");
    const spawns = [];
    let clock = Date.now();
    const deps = {
      spawn: (command, argv) => { spawns.push(argv); return { pid: 9001, unref() {} }; },
      identity: (pid) => pid === 9001 ? "start-9001 node tunnel.mjs serve" : null,
      // The supervisor never publishes its port while the callers wait (it takes longer than they do).
      sleep: async (ms) => { clock += ms; await new Promise((r) => setImmediate(r)); },
      alive: (pid) => pid === 9001, now: () => clock, reachable: async () => false,
    };
    const base = { home: dir, id: "env-5", target: "u@h", remotePort: 8500, script: "/x/tunnel.mjs", waitMs: 500 };
    await assert.rejects(ensureTunnel(base, deps), { reason: "ssh" });
    assert.deepEqual(readTunnel(files), { pid: 9001, identity: "start-9001 node tunnel.mjs serve", socket: null, target: "u@h", remotePort: 8500, startedAt: readTunnel(files).startedAt });
    // A second caller, long after the first one gave up, sees the recorded supervisor and waits for it.
    await assert.rejects(ensureTunnel(base, deps), { reason: "ssh" });
    assert.equal(spawns.length, 1);
    // A supervisor started late (another pid) does not overwrite the state of the live one.
    const ssh = fakeSsh();
    await supervise({ files, target: "u@h", remotePort: 8500 }, { ...ssh, alive: (pid) => pid === 9001, socket: async () => "/tmp/fyso-tunnel-x/s", now: () => clock, sleep: async () => {} });
    assert.equal(ssh.children.length, 0);
    assert.equal(readTunnel(files).pid, 9001);
  } finally {
    finish(dir);
  }
});

test("stopTunnel signals the supervisor only when its pid still has the recorded start time and command", async () => {
  const { spawn } = require("node:child_process");
  const { stopTunnel, tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const dir = home();
  const other = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const files = tunnelFiles(dir, "env-6");
    fs.mkdirSync(files.dir, { recursive: true });
    // The pid was reused by an unrelated process: its identity differs, so it is left alone.
    fs.writeFileSync(files.state, JSON.stringify({ pid: other.pid, identity: "Mon Jan  1 00:00:00 2024 node tunnel.mjs serve", port: 1, target: "u@h", remotePort: 8500 }));
    stopTunnel({ home: dir, id: "env-6" });
    assert.equal(fs.existsSync(files.state), false);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(other.exitCode, null);
    assert.equal(other.signalCode, null);
    // A state without a recorded identity is never signalled either.
    fs.writeFileSync(files.state, JSON.stringify({ pid: other.pid, port: 1, target: "u@h", remotePort: 8500 }));
    stopTunnel({ home: dir, id: "env-6" });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(other.signalCode, null);
    // The recorded identity matches: the supervisor is stopped.
    const exited = new Promise((resolve) => other.once("exit", (code, signal) => resolve(signal)));
    fs.writeFileSync(files.state, JSON.stringify({ pid: other.pid, identity: processIdentity(other.pid), port: 1, target: "u@h", remotePort: 8500 }));
    stopTunnel({ home: dir, id: "env-6" });
    assert.equal(await exited, "SIGTERM");
  } finally {
    other.kill();
    finish(dir);
  }
});

test("a `~` remote folder keeps its id when the machine's home is no longer known", async () => {
  const { addRemote, parseRemoteList, serializeRemoteList, resolveRemoteList, remoteFolder, removeRemote, remoteId } = await load("lib.js");
  const list = addRemote(addRemote([], "m", "~/a"), "m", "/srv/b");
  // While the machine answers, the expansion is recorded and survives a write and a read.
  const resolved = resolveRemoteList(list, { m: "/srv/users/u" });
  assert.notEqual(resolved, list);
  assert.equal(resolveRemoteList(resolved, { m: "/srv/users/u" }), resolved);
  const stored = parseRemoteList(serializeRemoteList(resolved));
  assert.deepEqual(stored[0], { machine: "m", folder: "~/a", resolved: "/srv/users/u/a" });
  // After a restart, with the machine gone from hc, the id is the one the session was saved under.
  const id = remoteId("m", "/srv/users/u/a");
  assert.equal(remoteId("m", remoteFolder(stored[0], {})), id);
  assert.deepEqual(removeRemote(stored, id, {}), [{ machine: "m", folder: "/srv/b" }]);
  // Only `~` entries carry a resolved folder; a bogus one is dropped.
  assert.deepEqual(parseRemoteList(JSON.stringify({ environments: [{ machine: "m", folder: "/x", resolved: "/y" }, { machine: "m", folder: "~/z", resolved: "rel" }] })),
    [{ machine: "m", folder: "/x" }, { machine: "m", folder: "~/z" }]);
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  assert.match(main, /resolveRemoteList\(list, cache\.homes\)/);
});

test("a refresh waiting on SSH does not write back an environment removed meanwhile", async () => {
  const { addRemote, parseRemoteList, serializeRemoteList, resolveRemoteList, removeRemote, remoteId, serialized } = await load("lib.js");
  let file = serializeRemoteList(addRemote(addRemote([], "m", "~/a"), "m", "/srv/b"));
  const lock = serialized();
  let answer;
  const ssh = new Promise((resolve) => { answer = resolve; });
  // The refresh as main.js runs it: SSH first, then the list re-read and written inside the lock.
  const refresh = (async () => {
    const homes = await ssh;
    return lock(async () => {
      const list = parseRemoteList(file);
      const next = resolveRemoteList(list, homes);
      await new Promise((r) => setImmediate(r));
      if (next !== list) file = serializeRemoteList(next);
    });
  })();
  // The removal is confirmed while the refresh still waits on SSH.
  const removed = await lock(async () => {
    const current = parseRemoteList(file);
    file = serializeRemoteList(removeRemote(current, remoteId("m", "/srv/b"), {}));
    return parseRemoteList(file).length === current.length - 1;
  });
  assert.equal(removed, true);
  // A removal queued behind a slow refresh applies to the list that refresh wrote.
  answer({ m: "/srv/users/u" });
  await new Promise((r) => setImmediate(r));
  const later = lock(async () => { file = serializeRemoteList(removeRemote(parseRemoteList(file), remoteId("m", "/srv/users/u/a"), {})); });
  await Promise.all([refresh, later]);
  assert.deepEqual(parseRemoteList(file), []);
  // main.js reads the list inside the lock for every edit: resolution, addition and removal.
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  assert.equal((main.match(/lockRemoteList\(async \(\) => \{\s*const (?:list|current) = parseRemoteList\(await readTextFile\(this\.remoteListPath\)/g) ?? []).length, 2);
  assert.match(main, /lockRemoteList\(async \(\) => \{\s*\/\/[^\n]*\n\s*const text = await readTextFile\(this\.remoteListPath\)/);
  assert.equal((main.match(/readTextFile\(this\.remoteListPath\)/g) ?? []).length, 5);
});

test("adding a remote environment keeps the list on a failed read and confirms only after a valid read-back", () => {
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const body = main.slice(main.indexOf("async addRemoteEnvironment("), main.indexOf("async loadPage(cx) {"));
  // Only a missing file starts an empty list; any other read error or invalid content aborts the edit.
  assert.match(body, /exec\("test", \["-e", this\.remoteListPath\]\)[^\n]*code === 1\) return null;\s*throw error;/);
  assert.match(body, /json\(text\) === null\) throw/);
  assert.doesNotMatch(body, /writeTextFile\([^)]*\)\.catch/);
  assert.match(body, /after\.length !== next\.length\) throw/);
  assert.match(body, /catch \{\s*return notify\(\{ title: this\.t\("remote\.addFailed"/);
  assert.ok(body.indexOf('"remote.added"') > body.indexOf('"remote.addFailed"'));
});

test("removing a remote environment keeps the entry on a failed cleanup and confirms only after a valid read-back", () => {
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const body = main.slice(main.indexOf("async removeRemoteEnvironment("), main.indexOf("stateOf(project) {"));
  // List reads and writes are not turned into an empty list or ignored: an error reaches the catch.
  assert.doesNotMatch(body, /readTextFile\([^)]*\)\.catch|writeTextFile\([^)]*\)\.catch/);
  assert.match(body, /if \(forgotten\) \{/);
  assert.match(body, /json\(text\) !== null/);
  assert.match(body, /catch \{\s*ok = false;/);
});

// ---- review fixes (3): the session's generation ------------------------------------------------

const waitFor = async (condition, ms = 15_000) => {
  for (const start = Date.now(); !condition(); ) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};

test("a status read that gets a late 204 after the sign-out does not undo it, and the next read signs nobody back in", async () => {
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listen(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === "/api/panel-access") {
      // The first read answers only after the sign-out finished: a late 204.
      if (requests.filter((r) => r.endsWith("/api/panel-access")).length === 1) { await held; return res.writeHead(204).end(); }
      return res.writeHead(401).end();
    }
    if (req.method === "POST" && req.url === "/api/user/login") {
      return res.writeHead(200, { "Set-Cookie": "fyso_session=s4; Path=/; HttpOnly", "Content-Type": "application/json" }).end("{}");
    }
    if (req.method === "POST") return res.writeHead(200).end("{}");
    res.writeHead(404).end();
  });
  try {
    const id = "l-9";
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.jar, "# jar\n");
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", signedOut: false }));
    // A silent re-login reads the password with mise: any call is logged.
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "mise"), `#!/bin/sh\necho mise >> "${calls}"\necho pw-local\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_ADMIN_USER: "admin",
      FYSO_HERDR_PANEL: `http://panel.fixture.localhost:${server.address().port}`, FYSO_HERDR_REMOTE: "" };
    const reading = runSession("status", env);
    await waitFor(() => requests.includes("GET /api/panel-access"));
    const out = await runSession("sign-out", env);
    assert.match(out.stdout, /"result":"signed-out"/, out.stderr);
    release();
    const run = await reading;
    assert.match(run.stdout, /"state":"signed-out"/, run.stderr);
    const after = JSON.parse(fs.readFileSync(session.state, "utf8"));
    assert.equal(after.signedOut, true, "the late answer did not overwrite the sign-out");
    // The next read finds the web login gone and stays signed out: no password, login or cookie.
    const next = await runSession("status", env);
    assert.match(next.stdout, /"state":"signed-out"/, next.stderr);
    assert.equal(fs.existsSync(calls), false, "no password read");
    assert.ok(!requests.some((r) => r.includes("/api/user/login")), "no login was sent");
    assert.equal(fs.existsSync(session.jar) && fs.readFileSync(session.jar, "utf8").includes("fyso_session"), false, "no cookie restored");
    assert.equal(JSON.parse(fs.readFileSync(session.state, "utf8")).signedOut, true);
  } finally {
    release();
    server.close();
    finish(dir);
  }
});

test("a native code exchange that finishes after the environment was removed brings back no grant, state, jar or tunnel", async () => {
  const { spawn } = require("node:child_process");
  const { grantFiles } = await load("native-auth.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const server = await listenSocket(async (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === "/.well-known/fyso-native-sign-in") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(discovery));
    if (req.method === "POST" && req.url === discovery.token_path) {
      // The extension answers the exchange only after the removal finished.
      await held;
      return res.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ access_token: "late-access", token_type: "Bearer", expires_in: 3600, refresh_token: "late-refresh" }));
    }
    res.writeHead(404).end();
  });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const id = "r-m-10";
    const tunnel = tunnelFiles(dir, id);
    fs.mkdirSync(tunnel.dir, { recursive: true });
    fs.writeFileSync(tunnel.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
    // The system browser: the identity provider sends the code straight back to the loopback redirect.
    const bin = path.join(dir, "bin");
    const browser = path.join(dir, "browser.cjs");
    fs.mkdirSync(bin);
    fs.writeFileSync(browser, `const u = new URL(process.argv[2]);
const back = new URL(u.searchParams.get("redirect_uri"));
back.searchParams.set("code", "the-code");
back.searchParams.set("state", u.searchParams.get("state"));
require("node:http").get(back, (r) => r.resume());
`);
    for (const name of ["open", "xdg-open"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n"${process.execPath}" "${browser}" "$1"\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const signing = runSession("sign-in", env);
    await waitFor(() => requests.includes(`POST ${discovery.token_path}`));
    const exited = new Promise((resolve) => supervisor.once("exit", resolve));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    await exited;
    release();
    const run = await signing;
    assert.match(run.stdout, /"result":"removed"/, run.stderr);
    const grant = grantFiles(dir, id);
    const session = sessionFiles(dir, id);
    for (const file of [grant.file, session.jar, session.state, tunnel.state]) assert.equal(fs.existsSync(file), false, file);
    assert.deepEqual(fs.existsSync(grant.dir) ? fs.readdirSync(grant.dir) : [], []);
    assert.ok(!requests.includes("GET /api/panel-access"), "no status read followed");
  } finally {
    release();
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

// ---- started before a removal, finished after -----------------------------------------------
// Every path that enables an environment, writes its session or opens its tunnel checks the removed
// mark and the environment's lifetime (`life`) before it acts (docs/herdr-shell.md, removal).

test("a remote sign-in waiting for the jar lock when the environment is removed: no state, tunnel or removed-mark deletion after", async () => {
  const { grantFiles } = await load("native-auth.mjs");
  const { tunnelFiles } = await load("tunnel.mjs");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  const server = await listen((req, res) => { requests.push(req.url); res.writeHead(404).end(); });
  try {
    const id = "r-m-20";
    const session = sessionFiles(dir, id);
    const grant = grantFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "old", life: "first" }));
    // Another sign-in holds the jar lock (waiting for its browser).
    fs.mkdirSync(`${session.jar}.lock`);
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    for (const name of ["ssh", "hc", "open", "xdg-open"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> "${calls}"\nexit 1\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_FOLDER: "/srv/skalo",
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const signing = runSession("sign-in", env);
    // The attempt is registered before the lock is awaited.
    await waitFor(() => fs.existsSync(grant.dir) && fs.readdirSync(grant.dir).some((name) => name.includes(".pending-")));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    fs.rmdirSync(`${session.jar}.lock`);
    const run = await signing;
    assert.match(run.stdout, /"result":"removed"/, run.stderr);
    assert.equal(fs.existsSync(session.removed), true, "the removed mark is kept");
    for (const file of [grant.file, session.jar, session.state, tunnelFiles(dir, id).state]) assert.equal(fs.existsSync(file), false, file);
    assert.equal(fs.existsSync(calls), false, "no tunnel, password read or browser");
    assert.deepEqual(requests, []);
  } finally {
    server.close();
    finish(dir);
  }
});

test("a sign-in waiting for the jar lock across a removal and re-adding: the new lifetime's state is kept", async () => {
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  try {
    const id = "l-m-21";
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "old", life: "first" }));
    fs.mkdirSync(`${session.jar}.lock`);
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    for (const name of ["mise", "curl", "open", "xdg-open"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> "${calls}"\nexit 1\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_PANEL: "https://panel.skalo.example" };
    const signing = runSession("sign-in", env);
    await new Promise((r) => setTimeout(r, 500));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    // Added again (main.js deletes the removed mark) and read: a new lifetime.
    fs.rmSync(session.removed);
    const fresh = JSON.stringify({ state: "signed-out", epoch: "new", life: "second" });
    fs.writeFileSync(session.state, fresh);
    fs.rmdirSync(`${session.jar}.lock`);
    const run = await signing;
    assert.match(run.stdout, /"result":"removed"/, run.stderr);
    assert.equal(fs.readFileSync(session.state, "utf8"), fresh, "the new lifetime's state is kept");
    assert.equal(fs.existsSync(calls), false, "no password read, login or browser");
  } finally {
    finish(dir);
  }
});

test("a gateway client made before a removal opens no tunnel after it, even once the environment is added again", async () => {
  const { gateway, sessionFiles } = await load("gateway.mjs");
  const dir = home();
  try {
    const id = "r-m-22";
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "e", life: "first" }));
    let opened = 0;
    const tunnel = async () => { opened += 1; return "/tmp/fyso-tunnel-x/s"; };
    const make = () => gateway({ home: dir, id, panel: "https://panel.skalo.example", remote: { target: "u@h", port: 8500 }, tunnel });
    // A message tab (services.mjs) or a session helper that started before the removal.
    const before = make();
    const env = { FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_PANEL: "https://panel.skalo.example",
      FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    assert.equal((await before.request("GET", "/api/panel-access")).status, 0);
    assert.equal((await before.raw("GET", "/.well-known/fyso-native-sign-in")).status, 0);
    await assert.rejects(before.tunnelSocket());
    // One that starts after the removal is refused too.
    await assert.rejects(make().tunnelSocket());
    assert.equal(opened, 0, "no tunnel opened");
    // Added again: only a client of the new lifetime opens it.
    fs.rmSync(session.removed);
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-out", epoch: "n", life: "second" }));
    await assert.rejects(before.tunnelSocket());
    assert.equal(opened, 0);
    assert.equal(await make().tunnelSocket(), "/tmp/fyso-tunnel-x/s");
    assert.equal(opened, 1);
    // `forget`'s revocation is the one exception.
    fs.writeFileSync(session.removed, "");
    await make().revoker("POST", "/extensions/biz/native/logout");
    assert.equal(opened, 2);
  } finally {
    finish(dir);
  }
});

test("a message sent from a tab opened before the removal (services.mjs) starts no tunnel", async () => {
  const { sessionFiles } = await load("gateway.mjs");
  const { tunnelFiles } = await load("tunnel.mjs");
  const { spawnSync } = require("node:child_process");
  const dir = home();
  try {
    const id = "r-m-23";
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "e", life: "first" }));
    const bin = path.join(dir, "bin");
    const calls = path.join(dir, "calls.log");
    fs.mkdirSync(bin);
    for (const name of ["ssh", "openmausbot"]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> "${calls}"\nexit 1\n`, { mode: 0o755 });
    const env = { ...process.env, NODE_NO_WARNINGS: "1", PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: "https://panel.skalo.example", FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    const run = spawnSync(process.execPath, [path.join(modDir, "services.mjs"), "message", "bot-1", "", "unavailable"],
      { env, input: "hello\n", encoding: "utf8", timeout: 30_000 });
    assert.notEqual(run.status, 0);
    assert.equal(fs.existsSync(calls), false, "no ssh and no openmausbot run");
    assert.equal(fs.existsSync(tunnelFiles(dir, id).state), false, "no tunnel supervisor");
  } finally {
    finish(dir);
  }
});

test("a message tab kept open across a removal and re-adding never sends with the new session", async () => {
  const { spawn } = require("node:child_process");
  const { sessionFiles } = await load("gateway.mjs");
  const dir = home();
  const requests = [];
  const server = await listen((req, res) => {
    requests.push({ url: req.url, cookie: req.headers.cookie });
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  try {
    const id = "l-m-26";
    const session = sessionFiles(dir, id);
    const port = server.address().port;
    const lifetime = (life, value) => {
      fs.mkdirSync(session.dir, { recursive: true });
      fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: life, life }));
      fs.writeFileSync(session.jar, `omb.skalo.localhost\tFALSE\t/\tFALSE\t0\tfyso_session\t${value}\n`, { mode: 0o600 });
    };
    lifetime("first", "old");
    // The openmausbot CLI: one request to the loopback forwarder with its token, then a reply.
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "openmausbot"), `#!${process.execPath}\n` +
      "const url = process.argv[process.argv.indexOf('--url') + 1];\n" +
      "fetch(url + '/api/runs', { method: 'POST', headers: { authorization: 'Bearer ' + process.env.OPENMAUSBOT_TOKEN } })\n" +
      "  .then((answer) => { console.log(JSON.stringify({ reply: { text: 'status ' + answer.status } })); process.exit(answer.ok ? 0 : 1); });\n", { mode: 0o755 });
    const env = { ...process.env, NODE_NO_WARNINGS: "1", PATH: `${bin}:${process.env.PATH}`, FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id,
      FYSO_HERDR_PANEL: `http://panel.skalo.localhost:${port}` };
    const open = () => {
      const child = spawn(process.execPath, [path.join(modDir, "services.mjs"), "message", "bot-1", "", "unavailable"], { env });
      const run = { stdout: "", child };
      child.stdout.on("data", (chunk) => { run.stdout += chunk; });
      run.done = new Promise((resolve) => child.once("close", (code) => resolve(code)));
      return run;
    };
    // The tab opens (project.js messageTab starts the helper) and waits for the person's message.
    const tab = open();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    // Added again (main.js deletes the removed mark) and signed in: a new lifetime and session.
    fs.rmSync(session.removed);
    lifetime("second", "new");
    tab.child.stdin.end("hello\n");
    assert.notEqual(await tab.done, 0);
    assert.match(tab.stdout, /unavailable/);
    assert.deepEqual(requests, [], "the tab of the removed environment sent nothing");
    // A tab opened in the new lifetime sends with its session.
    const fresh = open();
    fresh.child.stdin.end("hello\n");
    assert.equal(await fresh.done, 0, fresh.stdout);
    assert.deepEqual(requests, [{ url: "/api/runs", cookie: "fyso_session=new" }]);
  } finally {
    server.close();
    finish(dir);
  }
});

test("a tunnel that comes up after the removal stopped it is stopped again and not used", async () => {
  const { spawn } = require("node:child_process");
  const { gateway, sessionFiles } = await load("gateway.mjs");
  const { tunnelFiles, processIdentity } = await load("tunnel.mjs");
  const dir = home();
  const requests = [];
  const server = await listenSocket((req, res) => { requests.push(req.url); res.writeHead(200).end("{}"); });
  const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  try {
    const id = "r-m-24";
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-in", epoch: "e", life: "first" }));
    const env = { FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_PANEL: "https://panel.skalo.example",
      FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const files = tunnelFiles(dir, id);
    // The removal runs while this client is starting its tunnel; the supervisor comes up after it.
    const tunnel = async () => {
      const removal = await runSession("forget", env);
      assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
      fs.mkdirSync(files.dir, { recursive: true });
      fs.writeFileSync(files.state, JSON.stringify({ pid: supervisor.pid, identity: processIdentity(supervisor.pid), socket: server.address(), target: "u@h", remotePort: 8500 }));
      return server.address();
    };
    const exited = new Promise((resolve) => supervisor.once("exit", resolve));
    const client = gateway({ home: dir, id, panel: "https://panel.skalo.example", remote: { target: "u@h", port: 8500 }, tunnel });
    assert.equal((await client.request("GET", "/api/panel-access")).status, 0);
    await exited;
    assert.equal(fs.existsSync(files.state), false);
    assert.deepEqual(requests, []);
  } finally {
    supervisor.kill();
    server.close();
    finish(dir);
  }
});

test("a login answered after the removal writes no cookie to the jar", async () => {
  const { gateway, sessionFiles } = await load("gateway.mjs");
  const dir = home();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const requests = [];
  const server = await listenSocket(async (req, res) => {
    requests.push(req.url);
    await held;
    res.writeHead(200, { "Set-Cookie": "fyso_session=late; Path=/; HttpOnly", "Content-Type": "application/json" }).end("{}");
  });
  try {
    const id = "r-m-25";
    const session = sessionFiles(dir, id);
    fs.mkdirSync(session.dir, { recursive: true });
    fs.writeFileSync(session.state, JSON.stringify({ state: "signed-out", epoch: "e", life: "first" }));
    const client = gateway({ home: dir, id, panel: "https://panel.skalo.example", remote: { target: "u@h", port: 8500 },
      tunnel: async () => server.address() });
    const login = client.writing(() => client.request("POST", "/api/user/login", { body: "{}" }));
    await waitFor(() => requests.length === 1);
    const env = { FYSO_HERDR_HOME: dir, FYSO_HERDR_ENV: id, FYSO_HERDR_PANEL: "https://panel.skalo.example",
      FYSO_HERDR_REMOTE: JSON.stringify({ machine: "m", target: "u@h", port: 8500 }) };
    const removal = await runSession("forget", env);
    assert.match(removal.stdout, /"result":"forgotten"/, removal.stderr);
    release();
    assert.equal((await login).status, 200);
    assert.equal(fs.existsSync(session.jar), false, "no cookie written after the removal");
  } finally {
    release();
    server.close();
    finish(dir);
  }
});
