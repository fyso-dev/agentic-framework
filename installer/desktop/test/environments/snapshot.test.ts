import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSnapshot, type Observed } from "../../src/environments/snapshot.ts";
import type { Activity } from "../../src/environments/state.ts";
import type { Environment, EnvironmentId } from "../../src/registry/model.ts";

const environment = { id: "e1" as EnvironmentId, name: "Demo", folder: "/srv/demo", port: 10200, origin: { kind: "local" } } as unknown as Environment;
const observed: Observed[] = [
  { environment, info: { slug: "demo", panelUrl: "http://127.0.0.1:10200", socket: "/tmp/fyso-demo-10200.sock", log: "/srv/demo/.data/logs/desktop.log", signIn: "password" }, probe: { kind: "absent" }, folderExists: true },
];
const viewAfter = (activity: Activity) => buildSnapshot(observed, new Map(activity ? [["e1", activity]] : []), true).environments[0]!;

test("a start that failed because mise is missing says so; any other failure does not", () => {
  assert.equal(viewAfter({ kind: "failed", task: "up", code: 127 }).state, "failed");
  assert.equal(viewAfter({ kind: "failed", task: "up", code: 127 }).miseMissing, true);
  assert.equal(viewAfter({ kind: "failed", task: "up", code: 1 }).miseMissing, false);
  assert.equal(viewAfter(null).miseMissing, false);
});

const biz = { ...environment, id: "b1" as EnvironmentId, name: "Biz", folder: "/srv/biz", port: 10220, origin: { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: null, account: null, projectId: "p1", projectName: "Demo" } } as unknown as Environment;
const running = { kind: "processes", processes: [{ name: "caddy", status: "Running", ready: true, exitCode: 0 }] } as const;
const info = { slug: "x", panelUrl: "http://x", socket: "/tmp/none.sock", log: "/x.log", signIn: "password" } as const;

test("both origins are listed in registry order", () => {
  const views = buildSnapshot([
    { environment, info, probe: running, folderExists: true },
    { environment: biz, info, probe: running, folderExists: true },
  ], new Map(), true).environments;
  assert.deepEqual(views.map((v) => [v.id, v.origin]), [["e1", "local"], ["b1", "biz"]]);
});

test("access is shown only for a running Fyso Business environment, and checking until answered", () => {
  const view = (probe: Observed["probe"], answers: Map<string, "revoked" | "unreachable">) =>
    buildSnapshot([{ environment, info, probe, folderExists: true }, { environment: biz, info, probe, folderExists: true }], new Map(), true, answers).environments;
  assert.deepEqual(view(running, new Map()).map((v) => v.access), [null, "checking"]);
  assert.deepEqual(view(running, new Map([["b1", "revoked"], ["e1", "revoked"]])).map((v) => v.access), [null, "revoked"]);
  assert.deepEqual(view(running, new Map([["b1", "unreachable"]])).map((v) => v.access), [null, "unreachable"]);
  // Stopped: unknown, whatever was answered before.
  assert.deepEqual(view({ kind: "absent" }, new Map([["b1", "revoked"]])).map((v) => v.access), [null, null]);
});

test("a vanished folder is missing, offers removal and nothing else; a running stack still wins", () => {
  const gone = buildSnapshot([{ ...observed[0]!, folderExists: false }], new Map(), true).environments[0]!;
  assert.equal(gone.state, "missing");
  assert.deepEqual(gone.can, { start: false, stop: false, openPanel: false, remove: true });
  const stillUp = buildSnapshot([{ ...observed[0]!, folderExists: false, probe: running }], new Map(), true).environments[0]!;
  assert.equal(stillUp.state, "running");
  assert.equal(stillUp.can.remove, false);
});

test("how each environment signs in reaches the window and the tray", () => {
  const views = buildSnapshot([
    { environment, info, probe: running, folderExists: true },
    { environment: biz, info: { ...info, signIn: "biz" }, probe: running, folderExists: true },
  ], new Map(), true).environments;
  assert.deepEqual(views.map((v) => [v.id, v.signIn]), [["e1", "password"], ["b1", "biz"]]);
});
