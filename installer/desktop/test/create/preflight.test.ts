import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { hostFacts, missingPrerequisites, prerequisitesFix } from "../../src/create/preflight.ts";
import { scratch } from "../registry/helpers.ts";

const all = new Set(["python3", "git", "bwrap", "socat"]);

test("Linux needs git, bubblewrap, socat and user namespaces; macOS only python3 and git", () => {
  assert.deepEqual(missingPrerequisites("linux", { tools: all, userNamespaces: true }), []);
  // This development host: bwrap present, no socat, AppArmor restricts user namespaces.
  assert.deepEqual(missingPrerequisites("linux", { tools: new Set(["python3", "git", "bwrap"]), userNamespaces: false }), ["socat", "userns"]);
  assert.deepEqual(missingPrerequisites("linux", { tools: new Set(), userNamespaces: null }), ["python3", "git", "bwrap", "socat"]);
});

test("macOS needs Apple's Command Line Tools: without them git and python3 are only stubs", () => {
  const stubs = new Set(["python3", "git"]);
  assert.deepEqual(missingPrerequisites("darwin", { tools: stubs, userNamespaces: null, commandLineTools: true }), []);
  assert.deepEqual(missingPrerequisites("darwin", { tools: stubs, userNamespaces: null, commandLineTools: false }), ["clt"]);
  assert.deepEqual(missingPrerequisites("darwin", { tools: new Set(), userNamespaces: null, commandLineTools: false }), ["clt", "python3", "git"]);
  assert.equal(prerequisitesFix("darwin"), "darwin");
});

test("Windows needs only a ready WSL2 distribution; the tools are checked inside it", () => {
  assert.deepEqual(missingPrerequisites("win32", { tools: new Set(), userNamespaces: null, wsl: true }), []);
  assert.deepEqual(missingPrerequisites("win32", { tools: new Set(), userNamespaces: null, wsl: false }), ["wsl"]);
  assert.deepEqual(missingPrerequisites("win32", { tools: new Set(["python3", "git"]), userNamespaces: null }), ["wsl"]);
  assert.equal(prerequisitesFix("win32"), "win32");
  assert.equal(prerequisitesFix("freebsd"), "linux");
});

test("facts come from PATH and from bwrap actually creating a user namespace", { skip: process.platform === "win32" && "shell-script stand-ins" }, async () => {
  const dir = join(await scratch(), "bin");
  await mkdir(dir);
  const tool = async (name: string, code: number) => {
    await writeFile(join(dir, name), `#!/bin/sh\nexit ${code}\n`);
    await chmod(join(dir, name), 0o755);
  };
  await tool("python3", 0);
  await tool("git", 0);
  await tool("bwrap", 1); // refuses, as under kernel.apparmor_restrict_unprivileged_userns=1
  let facts = await hostFacts(dir);
  assert.deepEqual([...facts.tools].sort(), ["bwrap", "git", "python3"]);
  assert.equal(facts.userNamespaces, false);
  await tool("bwrap", 0);
  await tool("socat", 0);
  facts = await hostFacts(dir);
  assert.deepEqual(missingPrerequisites("linux", facts), []);
  await writeFile(join(dir, "socat"), "not executable");
  await chmod(join(dir, "socat"), 0o644);
  assert.deepEqual(missingPrerequisites("linux", await hostFacts(dir)), ["socat"]);
});
