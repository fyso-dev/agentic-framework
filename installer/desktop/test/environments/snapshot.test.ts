import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSnapshot, type Observed } from "../../src/environments/snapshot.ts";
import type { Activity } from "../../src/environments/state.ts";
import type { Environment, EnvironmentId } from "../../src/registry/model.ts";

const environment = { id: "e1" as EnvironmentId, name: "Demo", folder: "/srv/demo", port: 10200, origin: { kind: "local" } } as unknown as Environment;
const observed: Observed[] = [
  { environment, info: { slug: "demo", panelUrl: "http://127.0.0.1:10200", socket: "/tmp/fyso-demo-10200.sock", log: "/srv/demo/.data/logs/desktop.log", signIn: "password", claude: null }, probe: { kind: "absent" }, folderExists: true },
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
const info = { slug: "x", panelUrl: "http://x", socket: "/tmp/none.sock", log: "/x.log", signIn: "password", claude: null } as const;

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

test("the card says Claude is not connected only where a confined environment that uses it has no login to reach (D100)", () => {
  const files = { uses: true, token: false, passes: true, ownLogin: false };
  const claude = (c: typeof files | null, host: { applies: boolean; login: boolean }, probe: Observed["probe"] = running, folderExists = true) =>
    buildSnapshot([{ environment, info: { ...info, claude: c }, probe, folderExists }], new Map(), true, new Map(), host).environments[0]!.claude;
  const mac = { applies: true, login: false };
  assert.equal(claude(files, mac), "not-connected");
  assert.equal(claude(files, mac, { kind: "absent" }), "not-connected", "also stopped: starting it would not help");
  assert.equal(claude(files, mac, { kind: "absent" }, false), null, "a missing folder says that instead");
  assert.equal(claude(files, { applies: true, login: true }), null, "a file login is linked in");
  assert.equal(claude(files, { applies: false, login: false }), null, "native Windows: no sandbox");
  assert.equal(claude(null, mac), null, "WSL: not read");
  assert.equal(claude({ ...files, uses: false }, mac), null, "its bots use another engine");
  assert.equal(claude({ ...files, ownLogin: true }, mac), null, "someone signed in inside it");
  assert.equal(claude({ ...files, token: true }, mac), null);
  assert.equal(claude({ ...files, token: true, passes: false }, mac), "needs-update", "holds the token, but its framework does not hand it over");
  assert.equal(claude({ ...files, token: true, passes: false }, { applies: true, login: true }), "needs-update");
});
