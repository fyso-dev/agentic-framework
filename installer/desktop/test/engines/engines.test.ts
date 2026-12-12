import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canConnectClaude, credentialFiles, engineStates, findOnPath, hostEngineFacts, type HostEngineFacts } from "../../src/engines/engines.ts";

const facts = (over: Partial<HostEngineFacts["claude"]> = {}, sharedToken = false): HostEngineFacts => ({
  claude: { installed: true, credentialFile: false, signedIn: false, ...over },
  codex: { installed: true, credentialFile: true },
  pi: { credentialFile: false },
  sharedToken,
});

test("confined environments: a Claude login kept only in the macOS Keychain is not usable", () => {
  assert.equal(engineStates(facts({ signedIn: true }), "darwin", true).claude, "keychain");
  assert.equal(canConnectClaude("keychain", "darwin", true), true);
});

test("confined environments: a credential file, or the token an environment holds, makes Claude ready", () => {
  assert.equal(engineStates(facts({ signedIn: true, credentialFile: true }), "linux", true).claude, "ready");
  assert.equal(engineStates(facts({}, true), "darwin", true).claude, "ready");
  assert.equal(engineStates(facts({ signedIn: false }), "linux", true).claude, "signed-out");
  assert.equal(engineStates(facts({ installed: false, credentialFile: true }), "darwin", true).claude, "missing");
});

test("unconfined environments (the default, D103): a signed-in Claude is ready however it is kept, and no token is offered", () => {
  for (const platform of ["darwin", "linux", "win32"] as const) {
    assert.equal(engineStates(facts({ signedIn: true }), platform).claude, "ready");
    assert.equal(canConnectClaude("keychain", platform), false);
    assert.equal(canConnectClaude("signed-out", platform), false);
  }
  assert.equal(engineStates(facts({ signedIn: false }), "darwin").claude, "signed-out");
  // Native Windows has no sandbox even when confinement is turned on.
  assert.equal(engineStates(facts({ signedIn: true }), "win32", true).claude, "keychain");
  assert.equal(canConnectClaude("ready", "darwin", true), false);
});

test("Codex needs its command and its login file; Pi comes with each environment and needs its login file", () => {
  const base = facts();
  assert.deepEqual(engineStates(base, "linux"), { claude: "signed-out", codex: "ready", pi: "signed-out" });
  assert.equal(engineStates({ ...base, codex: { installed: false, credentialFile: true } }, "linux").codex, "missing");
  assert.equal(engineStates({ ...base, codex: { installed: true, credentialFile: false } }, "linux").codex, "signed-out");
  assert.equal(engineStates({ ...base, pi: { credentialFile: true } }, "linux").pi, "ready");
});

test("credential files are where confine.cjs links them from", () => {
  assert.deepEqual(credentialFiles({}, "/h"), { claude: join("/h", ".claude", ".credentials.json"), codex: join("/h", ".codex", "auth.json"), pi: join("/h", ".pi", "agent", "auth.json") });
  assert.equal(credentialFiles({ CLAUDE_CONFIG_DIR: "/c" }, "/h").claude, join("/c", ".credentials.json"));
});

test("the host check reads the files and asks `claude auth status`, without a token the app was started with", { skip: process.platform === "win32" && "a shell-script stub" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "engines-"));
  try {
    const bin = join(dir, "bin");
    await mkdir(bin);
    // A stub claude: signed in only while no CLAUDE_CODE_OAUTH_TOKEN reaches it.
    await writeFile(join(bin, "claude"), '#!/bin/sh\n[ "$1 $2" = "auth status" ] && [ -z "$CLAUDE_CODE_OAUTH_TOKEN" ] && [ -f "$CLAUDE_CONFIG_DIR/signed" ]\n');
    await chmod(join(bin, "claude"), 0o755);
    const claudeDir = join(dir, "claude");
    await mkdir(claudeDir);
    await writeFile(join(claudeDir, "signed"), "");
    const env = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: join(dir, "codex"), PI_CODING_AGENT_DIR: join(dir, "pi") };
    const before = { ...process.env };
    Object.assign(process.env, env, { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-not-the-persons" });
    try {
      assert.equal(await findOnPath("claude", `${bin}:/usr/bin`), join(bin, "claude"));
      const found = await hostEngineFacts(`${bin}:/usr/bin:/bin`, false, env);
      assert.deepEqual(found.claude, { installed: true, credentialFile: false, signedIn: true });
      assert.equal(found.codex.installed, false);
      assert.equal(engineStates(found, "darwin", true).claude, "keychain");
    } finally {
      process.env = before;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Windows engine lookup follows semicolon paths, skips directories and finds newly installed executables", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fyso-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = join(dir, "bin"), second = join(dir, "New Tools");
  await mkdir(join(first, "claude.exe"), { recursive: true });
  await mkdir(second);
  const search = [first, second].join(";");
  assert.equal(await findOnPath("claude", search, "win32"), null);
  for (const name of ["claude", "codex"]) {
    const file = join(second, name + ".exe");
    await writeFile(file, "", { mode: 0o755 });
    assert.equal(await findOnPath(name, search, "win32"), file);
  }
});
