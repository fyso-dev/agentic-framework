// "Conectar Claude" with a stand-in setup-token process and recorded environments: what is
// written where, what restarts, and that the token never reaches the window or the console.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ClaudeConnect, type ConnectDeps, type ConnectTarget } from "../../src/engines/connect.ts";
import type { HostEngineFacts } from "../../src/engines/engines.ts";
import type { SetupTokenSpawn } from "../../src/engines/setup-token.ts";
import type { EnginesView } from "../../src/shared/api.ts";

const TOKEN = `sk-ant-oat01-${"k".repeat(90)}`;
const URL = "https://claude.ai/oauth/authorize?code=true&state=s";

type Fake = {
  connect: ClaudeConnect;
  views: EnginesView[];
  written: string[];
  restarted: string[];
  opened: string[];
  typed: string[];
  killed: number;
  spawned: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv }[];
  /** What the stand-in setup-token prints next. */
  print: (text: string) => void;
  exit: (code: number) => void;
  tokens: Map<string, string>;
};

function fake(targets: ConnectTarget[], over: Partial<ConnectDeps> & { holding?: string[]; old?: string[]; facts?: Partial<HostEngineFacts["claude"]> } = {}): Fake {
  const f = { views: [], written: [], restarted: [], opened: [], typed: [], killed: 0, spawned: [], tokens: new Map(over.holding?.map((id) => [id, TOKEN]) ?? []) } as unknown as Fake;
  let output: (chunk: string) => void = () => {};
  let resolveExit: (code: number | null) => void = () => {};
  const spawn: SetupTokenSpawn = (command, args, { env, onOutput }) => {
    f.spawned.push({ command, args, env });
    output = onOutput;
    return {
      write: (text) => void f.typed.push(text),
      kill: () => {
        f.killed++;
        resolveExit(null);
      },
      exited: new Promise((resolve) => (resolveExit = resolve)),
    };
  };
  f.print = (text) => output(text);
  f.exit = (code) => resolveExit(code);
  f.connect = new ClaudeConnect({
    platform: "darwin",
    confined: true,
    path: async () => "/usr/bin",
    findClaude: async () => "/opt/bin/claude",
    hostFacts: async (_path, shared) => ({
      claude: { installed: true, credentialFile: false, signedIn: true, ...over.facts },
      codex: { installed: false, credentialFile: false },
      pi: { credentialFile: false },
      sharedToken: shared,
    }),
    targets: async () => targets,
    hasToken: async (t) => f.tokens.has(t.id),
    passes: async (t) => !(over.old ?? []).includes(t.id),
    readToken: async (t) => f.tokens.get(t.id) ?? null,
    writeToken: async (t, token) => {
      f.written.push(t.id);
      f.tokens.set(t.id, token);
      return true;
    },
    restart: async (t) => void f.restarted.push(t.id),
    openUrl: async (url) => void f.opened.push(url),
    onChange: (view) => void f.views.push(view),
    spawn,
    ...over,
  });
  return f;
}

const env = (id: string, running = true): ConnectTarget => ({ id, name: `Env ${id}`, folder: `/p/${id}`, running });
const settle = () => new Promise((r) => setTimeout(r, 10));

test("a Keychain-only Mac is offered the connection; the token setup-token prints goes to every environment, running ones restart", async () => {
  const f = fake([env("a"), env("b", false)]);
  await f.connect.check();
  assert.equal(f.connect.view().states?.claude, "keychain");
  assert.equal(f.connect.view().canConnectClaude, true);
  await f.connect.command({ kind: "connect", from: "engines" });
  assert.match(f.spawned[0]?.args.join(" ") ?? "", /\/usr\/bin\/script -q \/dev\/null/);
  assert.equal(f.spawned[0]?.env.FYSO_CLAUDE, "/opt/bin/claude");
  f.print(`\x1b]8;;${URL}\x07${URL}\x1b]8;;\x07\r\nPaste code here if prompted >`);
  assert.deepEqual(f.connect.view().claude, { kind: "signing-in", url: URL, asksCode: true });
  await f.connect.command({ kind: "reopen" });
  assert.deepEqual(f.opened, [URL]);
  await f.connect.command({ kind: "code", code: " abc#123 " });
  assert.deepEqual(f.typed, ["abc#123\r"]);
  f.print(`\r\nYour OAuth token (valid for 1 year):\r\n\r\n${TOKEN}\r\n`);
  await settle();
  assert.deepEqual(f.written, ["a", "b"]);
  assert.deepEqual(f.restarted, ["a"], "a stopped one reads it at its next start");
  assert.equal(f.killed, 1, "setup-token is ended once the token is read");
  assert.deepEqual(f.connect.view().claude, { kind: "saved", environments: 2, needsUpdate: [], failed: [] });
  assert.equal(f.connect.view().states?.claude, "ready");
  assert.equal(JSON.stringify(f.views).includes(TOKEN), false, "the token never reaches the window");
});

test("environments whose framework does not hand the token over are named, not restarted", async () => {
  const f = fake([env("a"), env("old")], { old: ["old"] });
  await f.connect.command({ kind: "token", token: TOKEN });
  await settle();
  assert.deepEqual(f.written, ["a", "old"]);
  assert.deepEqual(f.restarted, ["a"]);
  assert.deepEqual(f.connect.view().claude, { kind: "saved", environments: 2, needsUpdate: ["Env old"], failed: [] });
});

test("with no environment yet, the token waits in memory for the next create, which takes it", async () => {
  const f = fake([]);
  await f.connect.command({ kind: "token", token: TOKEN });
  assert.deepEqual(f.connect.view().claude, { kind: "saved", environments: 0, needsUpdate: [], failed: [] });
  assert.equal(f.connect.view().states?.claude, "ready");
  assert.equal(await f.connect.tokenForNew(), TOKEN);
  f.connect.forgetPending();
  assert.equal(await f.connect.tokenForNew(), null);
});

test("a card's connect shares the token another environment holds, without a new sign-in", async () => {
  const f = fake([env("a"), env("b")], { holding: ["a"] });
  await f.connect.command({ kind: "connect", from: "card" });
  assert.equal(f.spawned.length, 0);
  assert.deepEqual(f.written, ["b"]);
  assert.deepEqual(f.restarted, ["b"]);
  assert.equal(f.connect.view().from, "card");
  assert.equal(await f.connect.tokenForNew(), TOKEN, "new environments read it from one that holds it");
});

test("setup-token ending without a token, a bad pasted one, cancel and a timeout each end the sign-in", async () => {
  const f = fake([env("a")]);
  await f.connect.command({ kind: "connect", from: "engines" });
  f.exit(1);
  await settle();
  assert.deepEqual(f.connect.view().claude, { kind: "failed", reason: "exited" });
  await f.connect.command({ kind: "token", token: "not a token" });
  assert.deepEqual(f.connect.view().claude, { kind: "failed", reason: "invalid" });
  await f.connect.command({ kind: "dismiss" });
  await f.connect.command({ kind: "connect", from: "engines" });
  await f.connect.command({ kind: "cancel" });
  assert.deepEqual(f.connect.view().claude, { kind: "idle" });
  assert.equal(f.killed, 2);
  const slow = fake([env("a")], { timeoutMs: 20 });
  await slow.connect.command({ kind: "connect", from: "engines" });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(slow.connect.view().claude, { kind: "failed", reason: "timeout" });
  assert.deepEqual(f.written, []);
});

test("without the claude command, connecting says so", async () => {
  const f = fake([env("a")], { findClaude: async () => null });
  await f.connect.command({ kind: "connect", from: "engines" });
  assert.deepEqual(f.connect.view().claude, { kind: "failed", reason: "missing" });
});

test("a token no environment would take is a failure; one that some took names the others", async () => {
  const none = fake([env("a")], { writeToken: async () => false });
  await none.connect.command({ kind: "token", token: TOKEN });
  assert.deepEqual(none.connect.view().claude, { kind: "failed", reason: "write" });
  const some = fake([env("a"), env("b")], { writeToken: async (t) => t.id === "a" });
  await some.connect.command({ kind: "token", token: TOKEN });
  assert.deepEqual(some.connect.view().claude, { kind: "saved", environments: 1, needsUpdate: [], failed: ["Env b"] });
});

test("nothing the flow prints to the console carries the token", async () => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    const f = fake([env("a")], { restart: async () => Promise.reject(new Error("up failed")) });
    await f.connect.command({ kind: "token", token: TOKEN });
    await settle();
  } finally {
    console.error = original;
  }
  assert.ok(lines.length > 0, "the failed restart was reported");
  assert.equal(lines.join("\n").includes(TOKEN), false);
});

test("a repair waits for the current probe and a failed recheck clears stale CLI readiness", async () => {
  let probe = 0;
  const f = fake([], {
    path: async () => {
      if (++probe === 2) throw new Error("probe unavailable");
      return "/bin";
    },
    facts: { credentialFile: true },
  });
  await f.connect.check();
  assert.equal(f.connect.view().states?.claude, "ready");
  const wizard = f.connect.check();
  assert.equal(f.connect.view().checking, true);
  const repair = f.connect.check();
  assert.equal(repair, wizard);
  await repair;
  assert.equal(f.connect.view().checking, false);
  assert.equal(f.connect.view().states, null);
  await f.connect.check();
  assert.equal(f.connect.view().states?.claude, "ready");
});
