import assert from "node:assert/strict";
import { mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { legacySources, reconcile, type LegacySources } from "../../src/registry/legacy.ts";
import { removeEnvironment, renameEnvironment } from "../../src/registry/model.ts";
import { REGISTRY_FILE, readRegistry, updateRegistry } from "../../src/registry/store.ts";
import { project, scratch } from "./helpers.ts";

async function setup(): Promise<{ root: string; dataDir: string; sources: LegacySources }> {
  const root = await realpath(await scratch());
  const dataDir = join(root, "Fyso");
  const sources = legacySources(dataDir, { XDG_STATE_HOME: join(root, "state") }, root);
  await mkdir(dataDir, { recursive: true });
  await mkdir(join(root, "state", "fyso"), { recursive: true });
  return { root, dataDir, sources };
}

test("imports the macOS projects.tsv and its current selection", async () => {
  const { root, dataDir, sources } = await setup();
  const a = await project(join(root, "p", "alpha"), { name: "Alpha", slug: "alpha", port: 8400 });
  const b = await project(join(root, "p", "beta"), { name: "Beta", slug: "beta", port: "''" });
  await writeFile(sources.macRegistry, `8400\t${a}\n8420\t${b}\n`);
  await writeFile(sources.macCurrent, `${b}\n`);

  const report = await reconcile(dataDir, sources);

  const byName = new Map(report.registry.environments.map((e) => [e.name, e]));
  assert.deepEqual([...byName.keys()].sort(), ["Alpha", "Beta"]);
  assert.equal(byName.get("Alpha")?.folder, a);
  assert.equal(byName.get("Alpha")?.port, 8400);
  assert.equal(byName.get("Beta")?.port, 8420, "an empty port_base falls back to the tsv port, as Fyso.swift does");
  assert.equal(report.registry.current, byName.get("Beta")?.id);
  assert.deepEqual(byName.get("Alpha")?.origin, { kind: "local" });
});

test("imports the Linux projects.txt, with the panel's name winning over the answers", async () => {
  const { root, dataDir, sources } = await setup();
  const a = await project(join(root, "p", "sales"), { name: "Sales", slug: "sales", port: 8440 });
  await mkdir(join(a, ".data", "panel"), { recursive: true });
  await writeFile(join(a, ".data", "panel", "project.json"), JSON.stringify({ name: "Sales team" }));
  await writeFile(sources.linuxRegistry, `${a}\n`);

  const { registry } = await reconcile(dataDir, sources);

  assert.equal(registry.environments.length, 1);
  assert.equal(registry.environments[0]?.name, "Sales team");
  assert.equal(registry.environments[0]?.port, 8440);
  assert.equal(registry.environments[0]?.folder, a);
  assert.equal(registry.current, null);
});

test("detects a Biz-bound project, by organization or legacy by project; empty Biz access answers mean local", async () => {
  const { root, dataDir, sources } = await setup();
  const bound = await project(join(root, "p", "bound"), { name: "Bound", slug: "bound", port: 8400 }, {
    biz_url: "http://localhost:3000",
    biz_access_organization: "acme-1",
    biz_access_project: "4c1289f4",
  });
  const loose = await project(join(root, "p", "loose"), { name: "Loose", slug: "loose", port: 8420 }, {
    biz_url: "https://fyso.biz",
    biz_access_organization: "''",
    biz_access_project: "''",
  });
  const byDepartment = await project(join(root, "p", "org"), { name: "Org", slug: "org", port: 8440 }, {
    biz_url: "https://fyso.biz",
    biz_access_organization: "acme-1",
    biz_access_project: "''",
  });
  await writeFile(sources.linuxRegistry, `${bound}\n${loose}\n${byDepartment}\n`);

  const { registry } = await reconcile(dataDir, sources);

  const origin = (name: string) => registry.environments.find((e) => e.name === name)?.origin;
  assert.deepEqual(origin("Bound"), {
    kind: "biz",
    bizUrl: "http://localhost:3000",
    organization: "acme-1",
    organizationName: null,
    account: null,
    projectId: "4c1289f4",
    projectName: null,
  });
  assert.deepEqual(origin("Org"), { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme-1", organizationName: null, account: null, projectId: null, projectName: null });
  assert.deepEqual(origin("Loose"), { kind: "local" });
});

test("one project reached through a symlink and through both registries is one entry", async () => {
  const { root, dataDir, sources } = await setup();
  const real = await project(join(root, "p", "real"), { name: "Real", slug: "real", port: 8400 });
  const link = join(root, "link");
  await symlink(real, link, process.platform === "win32" ? "junction" : "dir");
  await writeFile(sources.linuxRegistry, `${link}\n${real}/\n`);
  await writeFile(sources.macRegistry, `8400\t${link}\n`);

  const { registry, added } = await reconcile(dataDir, sources);

  assert.equal(added.length, 1);
  assert.equal(registry.environments.length, 1);
  assert.equal(registry.environments[0]?.folder, real);
});

test("a second reconcile adds nothing, writes nothing, and never touches the legacy files", async () => {
  const { root, dataDir, sources } = await setup();
  const a = await project(join(root, "p", "a"), { name: "A", slug: "a", port: 8400 });
  await writeFile(sources.linuxRegistry, `${a}\n`);
  await writeFile(sources.macRegistry, `8400\t${a}\n`);
  await writeFile(sources.macCurrent, `${a}\n`);
  const legacyBefore = await Promise.all([sources.linuxRegistry, sources.macRegistry, sources.macCurrent].map((p) => readFile(p)));

  await reconcile(dataDir, sources);
  const first = await readFile(join(dataDir, REGISTRY_FILE));
  const second = await reconcile(dataDir, sources);

  assert.equal(second.added.length, 0);
  assert.deepEqual(second.known, [a]);
  assert.deepEqual(await readFile(join(dataDir, REGISTRY_FILE)), first);
  const legacyAfter = await Promise.all([sources.linuxRegistry, sources.macRegistry, sources.macCurrent].map((p) => readFile(p)));
  assert.deepEqual(legacyAfter, legacyBefore);
});

test("a legacy entry whose folder is gone or is not a project is reported, not added", async () => {
  const { root, dataDir, sources } = await setup();
  const a = await project(join(root, "p", "a"), { name: "A", slug: "a", port: 8400 });
  const gone = join(root, "p", "deleted");
  const plain = join(root, "p", "plain");
  await mkdir(plain, { recursive: true });
  await writeFile(sources.linuxRegistry, `${gone}\n${a}\n${plain}\n`);

  const report = await reconcile(dataDir, sources);

  assert.equal(report.registry.environments.length, 1);
  assert.deepEqual(report.skipped, [
    { file: sources.linuxRegistry, folder: gone, reason: "missing-folder" },
    { file: sources.linuxRegistry, folder: plain, reason: "not-a-project" },
  ]);
});

test("a removed environment stays removed, a renamed one keeps its name, and the person's current wins", async () => {
  const { root, dataDir, sources } = await setup();
  const a = await project(join(root, "p", "a"), { name: "A", slug: "a", port: 8400 });
  const b = await project(join(root, "p", "b"), { name: "B", slug: "b", port: 8420 });
  await writeFile(sources.macRegistry, `8400\t${a}\n8420\t${b}\n`);
  await writeFile(sources.macCurrent, `${a}\n`);
  const first = await reconcile(dataDir, sources);
  const idOf = (folder: string) => first.registry.environments.find((e) => e.folder === folder)!.id;

  await updateRegistry(dataDir, (r) => renameEnvironment(removeEnvironment(r, idOf(a)), idOf(b), "Bee"));
  const again = await reconcile(dataDir, sources);

  assert.equal(again.added.length, 0);
  assert.deepEqual(again.dismissed, [a]);
  assert.deepEqual(again.registry.environments.map((e) => e.name), ["Bee"]);
  assert.equal(again.registry.current, null, "removing the current one cleared it; the legacy file does not set it back to a removed one");
});

test("a project deleted after import stays registered until the person removes it", async () => {
  const { root, dataDir, sources } = await setup();
  const a = await project(join(root, "p", "a"), { name: "A", slug: "a", port: 8400 });
  await writeFile(sources.linuxRegistry, `${a}\n`);
  await reconcile(dataDir, sources);
  await rm(a, { recursive: true });

  const again = await reconcile(dataDir, sources);

  assert.equal((await readRegistry(dataDir)).environments.length, 1);
  assert.deepEqual(again.skipped.map((s) => s.reason), ["missing-folder"]);
});
