import assert from "node:assert/strict";
import { test } from "node:test";
import { projectInfo } from "../../src/environments/project.ts";
import { observe, type Observers } from "../../src/main/environments.ts";
import type { Environment } from "../../src/registry/model.ts";
import { localEnvironment } from "../registry/helpers.ts";

const inWsl = (id: string, port: number): Environment => ({ ...localEnvironment(id, `/work/ana/Fyso/${id}`, port), distribution: "Ubuntu" });
const healthy = { data: [{ name: "caddy", status: "Running", is_ready: "Ready", exit_code: 0 }] };

function observers(running: string[]): Observers & { asked: { distribution: string; sockets: readonly string[] }[]; listed: number } {
  const o = {
    asked: [] as { distribution: string; sockets: readonly string[] }[],
    listed: 0,
    running: async () => (o.listed++, new Set(running)),
    // The project's files as they would read through \\wsl.localhost: no file system in this test.
    look: async (environment: Environment) => ({ info: projectInfo(environment, { answers: null, panelProject: null }), folderExists: environment.distribution !== undefined }),
    askInWsl: async (distribution: string, sockets: readonly string[]) => {
      o.asked.push({ distribution, sockets });
      return sockets.map((_, i) => (i === 0 ? { kind: "json" as const, body: healthy } : { kind: "absent" as const }));
    },
  };
  return o;
}

test("Windows: a stopped WSL means every environment in it is stopped, without touching WSL", async () => {
  const o = observers([]);
  const seen = await observe([inWsl("a", 8400), inWsl("b", 8420)], o);
  assert.deepEqual(seen.map((s) => s.probe.kind), ["absent", "absent"]);
  assert.deepEqual(seen.map((s) => s.folderExists), [true, true]);
  assert.equal(o.listed, 1);
  assert.deepEqual(o.asked, [], "no command ran inside the distribution");
  // Read from the registry alone: the slug falls back to the folder's name.
  assert.equal(seen[0]!.info.socket, "/tmp/fyso-a-8400.sock");
});

test("Windows: a running distribution's stacks are asked in one call", async () => {
  const o = observers(["ubuntu"]);
  const seen = await observe([inWsl("a", 8400), inWsl("b", 8420)], o);
  assert.deepEqual(o.asked, [{ distribution: "Ubuntu", sockets: ["/tmp/fyso-a-8400.sock", "/tmp/fyso-b-8420.sock"] }]);
  assert.deepEqual(seen.map((s) => s.probe.kind), ["processes", "absent"]);
});

test("environments on this machine never ask WSL", async () => {
  const o = observers(["ubuntu"]);
  const seen = await observe([localEnvironment("n", "/work/ana/no-such-fyso-folder", 8440)], o);
  assert.equal(o.listed, 0);
  assert.deepEqual(o.asked, []);
  assert.equal(seen[0]!.folderExists, false);
});
