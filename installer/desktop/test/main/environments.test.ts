import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { bizSocket, type Access } from "../../src/environments/access.ts";
import { Environments, ACCESS_TTL_MS, type Shell } from "../../src/main/environments.ts";
import { legacySources, reconcile } from "../../src/registry/legacy.ts";
import type { Environment, EnvironmentId } from "../../src/registry/model.ts";
import { readRegistry, updateRegistry } from "../../src/registry/store.ts";
import type { Snapshot } from "../../src/shared/api.ts";
import { localEnvironment, project, scratch } from "../registry/helpers.ts";

/** A process-compose socket where the app looks for it (/tmp/fyso-<slug>-<port>.sock), all healthy. */
async function runningStack(slug: string, port: number): Promise<Server> {
  const socket = `/tmp/fyso-${slug}-${port}.sock`;
  await rm(socket, { force: true });
  const server = createServer((_req, res) => res.end(JSON.stringify({ data: [{ name: "caddy", status: "Running", is_ready: "Ready", exit_code: 0 }] })));
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return server;
}

async function world() {
  const dir = await scratch();
  const tag = `f5t${randomBytes(4).toString("hex")}`;
  const local = await project(join(dir, "local"), { name: "Local", slug: `${tag}l`, port: 10560 });
  const bizFolder = await project(join(dir, "biz"), { name: "Biz", slug: `${tag}b`, port: 10580 });
  const biz: Environment = {
    ...localEnvironment("b1", bizFolder, 10580, "Biz"),
    origin: { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: null, account: null, projectId: "p1", projectName: "Demo" },
  };
  await updateRegistry(dir, () => ({ version: 2, current: "b1" as EnvironmentId, environments: [localEnvironment("l1", local, 10560, "Local"), biz], dismissed: [] }));
  const asked: string[] = [];
  let answer: Access = "connected";
  let confirm = true;
  let clock = 1_000_000;
  const panels: [string, string][] = [];
  const shell: Shell = { panel: async (environment, _name, _url, signIn) => void panels.push([environment.id, signIn]), folder: async () => {}, confirmRemove: async () => confirm };
  const changes: Snapshot[] = [];
  const envs = new Environments(dir, true, shell, (s) => changes.push(s), {
    check: async (socket) => (asked.push(socket), answer),
    now: () => clock,
  });
  return {
    dir, tag, local, bizFolder, envs, asked, changes, panels,
    set answer(a: Access) { answer = a; },
    set confirm(c: boolean) { confirm = c; },
    tick: (ms: number) => (clock += ms),
  };
}

async function waitForAccess(envs: Environments, expected: Access): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (envs.snapshot.environments[1]?.access !== expected && Date.now() < deadline) {
    await delay(20);
  }
  assert.equal(envs.snapshot.environments[1]?.access, expected);
}

test("after a relaunch both origins are listed in registry order, stopped ones without an access answer", async () => {
  const w = await world();
  const fresh = new Environments(w.dir, true, { panel: async () => {}, folder: async () => {}, confirmRemove: async () => false }, () => {});
  const s = await fresh.refresh();
  assert.deepEqual(s.environments.map((e) => [e.name, e.origin, e.state, e.access]), [
    ["Local", "local", "stopped", null],
    ["Biz", "biz", "stopped", null],
  ]);
});

test("a running Biz environment is asked in the background; revoked and unreachable stay distinct", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const w = await world();
  const stack = await runningStack(`${w.tag}b`, 10580);
  try {
    const first = await w.envs.refresh();
    assert.equal(first.environments[1]!.access, "checking", "the list does not wait for Biz");
    await waitForAccess(w.envs, "connected");
    assert.deepEqual(w.asked, [bizSocket(10580)]);
    w.answer = "revoked";
    await w.envs.refresh();
    assert.equal(w.asked.length, 1, "not asked again before the answer gets old");
    w.tick(ACCESS_TTL_MS);
    await w.envs.refresh();
    await waitForAccess(w.envs, "revoked");
    w.answer = "unreachable";
    await w.envs.act("open-panel", "b1");
    assert.equal(w.asked.length, 2, "no action asks again before the answer gets old");
    w.tick(ACCESS_TTL_MS);
    await w.envs.refresh();
    await waitForAccess(w.envs, "unreachable");
    assert.equal(w.asked.length, 3);
  } finally {
    stack.close();
  }
  await w.envs.refresh();
  assert.equal(w.envs.snapshot.environments[1]!.access, null, "stopped: unknown again");
});

test("the app shows no current environment and leaves the registry's as it was", async () => {
  const w = await world();
  await w.envs.act("open-panel", "l1");
  await w.envs.act("open-folder", "l1");
  const s = await w.envs.refresh();
  assert.equal((await readRegistry(w.dir)).current, "b1");
  assert.ok(s.environments.every((e) => !("current" in e)), "no environment view carries current");
});

test("opening a panel says how it signs in, so a Fyso Business panel also opens its Biz session (main.ts)", async () => {
  const w = await world();
  await w.envs.act("open-panel", "l1");
  await mkdir(join(w.bizFolder, "extensions", "biz"), { recursive: true });
  await writeFile(join(w.bizFolder, "extensions", "biz", "tinyauth.providers.yaml"), "fyso-biz: {}\n");
  await mkdir(join(w.bizFolder, "project", "auth"), { recursive: true });
  await writeFile(join(w.bizFolder, "project", "auth", "tinyauth.yaml"), "oauth:\n  autoRedirect: fyso-biz\n");
  await w.envs.act("open-panel", "b1");
  assert.deepEqual(w.panels, [["l1", "password"], ["b1", "biz"]]);
});

test("a running Biz environment is where notices are asked; a stopped or a local one is not", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const w = await world();
  const stacks = [await runningStack(`${w.tag}b`, 10580), await runningStack(`${w.tag}l`, 10560)];
  try {
    await w.envs.refresh();
    assert.deepEqual(w.envs.bizPlaces().map((p) => [p.id, p.socket, p.distribution]), [["b1", bizSocket(10580), undefined]]);
  } finally {
    for (const stack of stacks) stack.close();
  }
  await w.envs.refresh();
  assert.deepEqual(w.envs.bizPlaces(), []);
});

test("a folder that vanished is shown missing and kept until the person removes it", async () => {
  const w = await world();
  await rm(w.local, { recursive: true });
  const s = await w.envs.refresh();
  assert.equal(s.environments[0]!.state, "missing");
  assert.equal((await readRegistry(w.dir)).environments.length, 2, "never removed on its own");
});

test("removal asks first, keeps the folder, clears current and is not undone by the legacy reconcile", async () => {
  const w = await world();
  w.confirm = false;
  await w.envs.act("remove", "b1");
  assert.equal((await readRegistry(w.dir)).environments.length, 2, "declined: nothing changes");
  w.confirm = true;
  await w.envs.act("remove", "b1");
  const after = await readRegistry(w.dir);
  assert.deepEqual(after.environments.map((e) => e.id), ["l1"]);
  assert.equal(after.current, null);
  assert.deepEqual(after.dismissed, [w.bizFolder]);
  await access(join(w.bizFolder, ".copier-answers.yml")); // the folder is untouched
  // The Linux installer's own list still names it; the next launch's reconcile leaves it out.
  const sources = legacySources(w.dir, { XDG_STATE_HOME: join(w.dir, "state") });
  await mkdir(join(w.dir, "state", "fyso"), { recursive: true });
  await writeFile(sources.linuxRegistry, `${w.bizFolder}\n`);
  await reconcile(w.dir, sources, []);
  assert.deepEqual((await readRegistry(w.dir)).environments.map((e) => e.id), ["l1"]);
});

test("a running environment cannot be removed", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const w = await world();
  const stack = await runningStack(`${w.tag}l`, 10560);
  try {
    await w.envs.act("remove", "l1");
    assert.equal((await readRegistry(w.dir)).environments.length, 2);
  } finally {
    stack.close();
  }
});
