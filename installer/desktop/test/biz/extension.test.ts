import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { COMMITTED_CHECK, EXTENSION_ANSWERS, extensionCommitted } from "../../src/biz/extension.ts";
import { scratch } from "../registry/helpers.ts";

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test", GIT_CONFIG_NOSYSTEM: "1" };

test("the extension counts as installed only once its install is committed, as ext.cjs judges it", async () => {
  const folder = await scratch();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, env: { ...GIT_ENV, GIT_CONFIG_GLOBAL: join(folder, ".gitconfig-none") }, stdio: "ignore" });
  git("init", "-q");
  await writeFile(join(folder, "mise.toml"), "");
  git("add", "mise.toml");
  git("commit", "-q", "-m", "init");
  assert.equal(await extensionCommitted(folder), false, "no answers file");
  // Copier rendered the extension, but its commit never happened (a locked Git index).
  await mkdir(join(folder, "extensions", "biz"), { recursive: true });
  await writeFile(join(folder, EXTENSION_ANSWERS), "_commit: v1.2.0\n_src_path: gh:example/fyso-ext-biz\n");
  assert.equal(await extensionCommitted(folder), false, "an answers file alone is an incomplete install");
  git("add", EXTENSION_ANSWERS);
  assert.equal(await extensionCommitted(folder), false, "staged is not committed");
  git("commit", "-q", "-m", "ext: add biz v1.2.0", "--", EXTENSION_ANSWERS);
  assert.equal(await extensionCommitted(folder), true);
});

test("inside WSL the same check runs through the given runner", async () => {
  const folder = ["", "home", "p", "env"].join("/");
  const calls: [readonly string[], string][] = [];
  assert.equal(await extensionCommitted(folder, async (argv, cwd) => (calls.push([argv, cwd]), 0)), true);
  assert.deepEqual(calls, [[COMMITTED_CHECK, folder]]);
  assert.equal(await extensionCommitted(folder, async () => 128), false);
  assert.equal(await extensionCommitted(folder, async () => { throw new Error("no wsl"); }), false);
});
