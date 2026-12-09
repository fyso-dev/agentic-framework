import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeNotice, holdsToken, passesToken, readClaudeFiles, readToken, READ_TASK, writeToken, WRITE_TASK, type SecretRunner } from "../../src/engines/claude-secret.ts";

const TOKEN = `sk-ant-oat01-${"z".repeat(90)}`;

test("the token goes to sops on stdin as a JSON string, never in argv, and that one file is committed", async () => {
  const calls: { folder: string; args: readonly string[]; input: string | null }[] = [];
  const commits: (readonly string[])[] = [];
  const run: SecretRunner = async (folder, args, input) => (calls.push({ folder, args, input }), { code: 0, stdout: "" });
  assert.equal(await writeToken("/p/a", TOKEN, run, async (_f, args) => (commits.push(args), 0)), true);
  assert.deepEqual(calls, [{ folder: "/p/a", args: WRITE_TASK, input: JSON.stringify(TOKEN) }]);
  assert.equal(JSON.stringify(WRITE_TASK).includes("sk-ant"), false);
  assert.match(WRITE_TASK.at(-1)!, /sops set --value-stdin secrets\.enc\.yaml '\["CLAUDE_CODE_OAUTH_TOKEN"\]'$/);
  assert.match(WRITE_TASK.at(-1)!, /^SOPS_AGE_KEY_FILE="\$\{SOPS_AGE_KEY_FILE:-\$\{MISE_SOPS_AGE_KEY_FILE:-\$HOME\/.config\/mise\/age.txt\}\}" exec /);
  assert.deepEqual(commits[0]?.slice(-2), ["--", "secrets.enc.yaml"]);
  assert.equal(await writeToken("/p/a", TOKEN, async () => ({ code: 1, stdout: "" }), async () => assert.fail("no commit after a failure")), false);
});

test("reading takes sops's output, trimmed; a failure or nothing is null", async () => {
  assert.equal(await readToken("/p", async (_f, args) => (assert.deepEqual(args, READ_TASK), { code: 0, stdout: `${TOKEN}\n` })), TOKEN);
  assert.equal(await readToken("/p", async () => ({ code: 1, stdout: TOKEN })), null);
  assert.equal(await readToken("/p", async () => ({ code: 0, stdout: "\n" })), null);
});

test("the key is read from the encrypted file's clear-text names; the framework's hand-over from run-omb.sh", () => {
  assert.equal(holdsToken("A: ENC[x]\nCLAUDE_CODE_OAUTH_TOKEN: ENC[y]\nsops:\n"), true);
  assert.equal(holdsToken("BOT_CLAUDE_CODE_OAUTH_TOKEN: ENC[y]\n"), false);
  assert.equal(passesToken("claude_token=$(claude_token_env)"), true);
  assert.equal(passesToken("bot_env=()"), false);
});

test("an environment's Claude files: engine or team, token, framework, a login of its own", async () => {
  const dir = await mkdtemp(join(tmpdir(), "claude-files-"));
  try {
    assert.deepEqual(await readClaudeFiles(dir, "codex"), { uses: false, token: false, passes: false, ownLogin: false });
    assert.equal((await readClaudeFiles(dir, "claude")).uses, true);
    await mkdir(join(dir, "project", "bots"), { recursive: true });
    await writeFile(join(dir, "project", "bots", "team.yaml"), "bots:\n  - name: A\n    engine: claudeApi\n");
    assert.equal((await readClaudeFiles(dir, "codex")).uses, false, "Claude's API engine does not need a login");
    await writeFile(join(dir, "project", "bots", "team.yaml"), "bots:\n  - name: A\n    model: claude/claude-haiku-4-5\n");
    assert.equal((await readClaudeFiles(dir, "codex")).uses, true);
    const own = join(dir, ".data", "confine", "home", ".claude");
    await mkdir(own, { recursive: true });
    await symlink("/nowhere/.credentials.json", join(own, ".credentials.json"));
    assert.equal((await readClaudeFiles(dir, "claude")).ownLogin, false, "a link to the person's file is the host login, not its own");
    await rm(join(own, ".credentials.json"));
    await writeFile(join(own, ".credentials.json"), "{}");
    assert.equal((await readClaudeFiles(dir, "claude")).ownLogin, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the notice: not connected without any reachable login, update needed when the framework is old", () => {
  const files = { uses: true, token: false, passes: true, ownLogin: false };
  assert.equal(claudeNotice(files, false), "not-connected");
  assert.equal(claudeNotice(files, true), null);
  assert.equal(claudeNotice({ ...files, token: true, passes: false }, true), "needs-update");
});
