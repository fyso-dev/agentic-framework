import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  addEnvironment,
  findByFolder,
  findById,
  removeEnvironment,
  renameEnvironment,
  reservedPortBlocks,
  type CanonicalFolder,
  type EnvironmentId,
  type Registry,
} from "../../src/registry/model.ts";
import { REGISTRY_FILE, appDataDir, readRegistry, updateRegistry } from "../../src/registry/store.ts";
import { localEnvironment, scratch } from "./helpers.ts";

const run = promisify(execFile);
const id = (s: string) => s as EnvironmentId;

test("a written registry reads back equal, in a private file", async () => {
  const dir = join(await scratch(), "Fyso");
  const biz = {
    ...localEnvironment("b", "/srv/biz", 8420, "Biz one"),
    origin: { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: "Acme SA", account: null, projectId: null, projectName: null },
  } as const;
  const written = await updateRegistry(dir, (r) =>
    ({ ...addEnvironment(addEnvironment(r, localEnvironment("a", "/srv/a", 8400, "Local one")), biz), current: id("b") }),
  );
  assert.deepEqual(await readRegistry(dir), written);
  assert.equal(written.current, "b");
  assert.equal(written.environments.length, 2);
  if (process.platform !== "win32") assert.equal((await stat(join(dir, REGISTRY_FILE))).mode & 0o777, 0o600);
  if (process.platform !== "win32") assert.equal((await stat(dir)).mode & 0o777, 0o700);
});

test("a missing registry is empty", async () => {
  assert.deepEqual(await readRegistry(await scratch()), { version: 2, current: null, environments: [], dismissed: [] });
});

test("a version 1 registry (Biz bound to a project) still reads; the next write is version 2", async () => {
  const dir = await scratch();
  const v1 = {
    version: 1,
    current: "b",
    environments: [{ id: "b", name: "Biz", folder: "/srv/biz", port: 8420, origin: { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", account: null, projectId: "p-1", projectName: "Ventas" } }],
    dismissed: [],
  };
  await writeFile(join(dir, REGISTRY_FILE), JSON.stringify(v1));
  const read = await readRegistry(dir);
  assert.deepEqual(read.environments[0]?.origin, { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: null, account: null, projectId: "p-1", projectName: "Ventas" });
  await updateRegistry(dir, (r) => addEnvironment(r, localEnvironment("a", "/a")));
  const written = JSON.parse(await readFile(join(dir, REGISTRY_FILE), "utf8"));
  assert.equal(written.version, 2);
  assert.equal(written.environments[0].origin.projectId, "p-1");
});

test("a Biz environment bound to the organization only: no project, null or absent", async () => {
  const dir = await scratch();
  const origin = { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme" };
  await writeFile(join(dir, REGISTRY_FILE), JSON.stringify({ version: 2, current: null, environments: [{ id: "b", name: "Biz", folder: "/srv/biz", port: 8420, origin }], dismissed: [] }));
  assert.deepEqual((await readRegistry(dir)).environments[0]?.origin, { ...origin, organizationName: null, account: null, projectId: null, projectName: null });
});

test("FYSO_HOME overrides the per-OS folder", () => {
  assert.equal(appDataDir({ FYSO_HOME: "/x/fyso" }, "linux", "/h"), "/x/fyso");
  assert.equal(appDataDir({}, "linux", "/h"), join("/h", ".config", "Fyso"));
  assert.equal(appDataDir({ XDG_CONFIG_HOME: "/c" }, "linux", "/h"), join("/c", "Fyso"));
  assert.equal(appDataDir({}, "darwin", "/h"), join("/h", "Library", "Application Support", "Fyso"));
  assert.equal(appDataDir({ APPDATA: "C:\\Roaming" }, "win32", "/h"), join("C:\\Roaming", "Fyso"));
});

for (const [label, content, code] of [
  ["truncated JSON", '{"version": 1, "environ', "corrupt"],
  ["a current that names no environment", '{"version":1,"current":"x","environments":[],"dismissed":[]}', "corrupt"],
  ["an environment with a bad port", '{"version":1,"current":null,"environments":[{"id":"a","name":"A","folder":"/a","port":12,"origin":{"kind":"local"}}]}', "corrupt"],
  ["a newer version", '{"version":3,"current":null,"environments":[],"future":true}', "unsupported-version"],
] as const) {
  test(`${label} is refused and left byte-identical`, async () => {
    const dir = await scratch();
    const path = join(dir, REGISTRY_FILE);
    await writeFile(path, content);
    await assert.rejects(readRegistry(dir), { code });
    await assert.rejects(updateRegistry(dir, (r) => addEnvironment(r, localEnvironment("a", "/a"))), { code });
    assert.equal(await readFile(path, "utf8"), content);
  });
}

test("an add that would leave an unreadable file is refused and writes nothing", async () => {
  const dir = await scratch();
  await updateRegistry(dir, (r) => addEnvironment(r, localEnvironment("a", "/a")));
  const before = await readFile(join(dir, REGISTRY_FILE));
  await assert.rejects(updateRegistry(dir, (r) => addEnvironment(r, localEnvironment("b", "/b", 8420, " \n "))), { code: "invalid-name" });
  await assert.rejects(updateRegistry(dir, (r) => ({ ...r, environments: [...r.environments, localEnvironment("a", "/c", 8440)] })), { code: "corrupt" });
  assert.deepEqual(await readFile(join(dir, REGISTRY_FILE)), before);
});

test("two processes adding at once lose no update", async () => {
  const dir = await scratch();
  const worker = join(import.meta.dirname, "add-worker.ts");
  await Promise.all(["one", "two", "three"].map((p) => run(process.execPath, [worker, dir, p, "15"])));
  const registry = await readRegistry(dir);
  assert.equal(registry.environments.length, 45);
  assert.equal(new Set(registry.environments.map((e) => e.folder)).size, 45);
});

test("a lock left by a dead process does not block writers", async () => {
  const dir = await scratch();
  await mkdir(dir, { recursive: true });
  const { stdout } = await run(process.execPath, ["-e", "console.log(process.pid)"]);
  await writeFile(join(dir, `${REGISTRY_FILE}.lock`), stdout);
  const registry = await updateRegistry(dir, (r) => addEnvironment(r, localEnvironment("a", "/a")));
  assert.equal(registry.environments.length, 1);
});

test("removing the environment current names clears it; removing another keeps it", () => {
  const r = addEnvironment(addEnvironment(empty(), localEnvironment("a", "/a")), localEnvironment("b", "/b", 8420));
  const removed = removeEnvironment({ ...r, current: id("a") }, id("a"));
  assert.equal(removed.current, null);
  assert.equal(findById(removed, "a"), undefined);
  assert.equal(removeEnvironment({ ...r, current: id("b") }, id("a")).current, "b");
});

test("one folder is one environment", () => {
  const r = addEnvironment(empty(), localEnvironment("a", "/a"));
  assert.throws(() => addEnvironment(r, localEnvironment("b", "/a", 8420)), { code: "duplicate-folder" });
  assert.equal(findByFolder(r, "/a" as CanonicalFolder)?.id, "a");
});

test("rename changes only the name and refuses a blank one", () => {
  const r = renameEnvironment(addEnvironment(empty(), localEnvironment("a", "/a")), id("a"), "  Sales  ");
  assert.equal(findById(r, "a")?.name, "Sales");
  assert.throws(() => renameEnvironment(r, id("a"), " \n"), { code: "invalid-name" });
  assert.throws(() => renameEnvironment(r, id("zz"), "X"), { code: "not-found" });
});

test("every environment's 20-port block is reserved, running or not", () => {
  const r = addEnvironment(addEnvironment(empty(), localEnvironment("b", "/b", 8420)), localEnvironment("a", "/a", 8400));
  assert.deepEqual(reservedPortBlocks(r), [
    { first: 8400, last: 8419, environment: "a" },
    { first: 8420, last: 8439, environment: "b" },
  ]);
});

function empty(): Registry {
  return { version: 2, current: null, environments: [], dismissed: [] };
}
