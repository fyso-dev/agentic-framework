import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { CLT_INSTALL, hostFacts, missingPrerequisites, openCommandLineToolsInstaller, parseInsideWsl, prerequisitesFix } from "../../src/create/preflight.ts";
import { scratch } from "../registry/helpers.ts";

const all = new Set(["python3", "git", "bwrap", "socat"]);

test("confined Linux needs python3, git, bubblewrap, socat and user namespaces", () => {
  assert.deepEqual(missingPrerequisites("linux", { tools: all, userNamespaces: true }, true), []);
  // This development host: bwrap present, no socat, AppArmor restricts user namespaces.
  assert.deepEqual(missingPrerequisites("linux", { tools: new Set(["python3", "git", "bwrap"]), userNamespaces: false }, true), ["socat", "userns"]);
  assert.deepEqual(missingPrerequisites("linux", { tools: new Set(), userNamespaces: null }, true), ["python3", "git", "bwrap", "socat"]);
});

test("unconfined environments (the default, D103) need no sandbox prerequisites: only python3 and git", () => {
  assert.deepEqual(missingPrerequisites("linux", { tools: new Set(["python3", "git"]), userNamespaces: false }), []);
  assert.deepEqual(missingPrerequisites("linux", { tools: new Set(), userNamespaces: null }), ["python3", "git"]);
  assert.deepEqual(missingPrerequisites("win32", { ...parseInsideWsl("python3\ngit\n"), wsl: true }), []);
  assert.deepEqual(missingPrerequisites("win32", { tools: new Set(), userNamespaces: null, wsl: false }), ["wsl"]);
});

test("macOS needs Apple's Command Line Tools: without them git and python3 are only stubs", () => {
  const stubs = new Set(["python3", "git"]);
  assert.deepEqual(missingPrerequisites("darwin", { tools: stubs, userNamespaces: null, commandLineTools: true }), []);
  assert.deepEqual(missingPrerequisites("darwin", { tools: stubs, userNamespaces: null, commandLineTools: false }), ["clt"]);
  assert.deepEqual(missingPrerequisites("darwin", { tools: new Set(), userNamespaces: null, commandLineTools: false }), ["clt", "python3", "git"]);
  assert.equal(prerequisitesFix("darwin"), "darwin");
});

test("Windows needs a ready WSL2 distribution, then inside it what confined Linux needs", () => {
  const inside = parseInsideWsl("python3\ngit\nbwrap\nsocat\nuserns\n");
  assert.deepEqual(missingPrerequisites("win32", { ...inside, wsl: true }, true), []);
  assert.deepEqual(missingPrerequisites("win32", { ...parseInsideWsl("python3\nbwrap\n"), wsl: true }, true), ["git", "socat", "userns"]);
  assert.deepEqual(missingPrerequisites("win32", { tools: new Set(), userNamespaces: null, wsl: false }), ["wsl"]);
  assert.deepEqual(missingPrerequisites("win32", { ...inside }), ["wsl"]);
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
  assert.deepEqual(missingPrerequisites("linux", facts, true), []);
  await writeFile(join(dir, "socat"), "not executable");
  await chmod(join(dir, "socat"), 0o644);
  assert.deepEqual(missingPrerequisites("linux", await hostFacts(dir), true), ["socat"]);
});

test("the app opens Apple's installer with xcode-select --install by its absolute path, no shell", async () => {
  assert.deepEqual(CLT_INSTALL, { command: "/usr/bin/xcode-select", args: ["--install"] });
  const ran: [string, readonly string[]][] = [];
  await openCommandLineToolsInstaller(async (command, args) => void ran.push([command, args]));
  assert.deepEqual(ran, [["/usr/bin/xcode-select", ["--install"]]]);
  // Apple's dialog itself cannot be driven here (nor on CI): only the command is checked.
});
