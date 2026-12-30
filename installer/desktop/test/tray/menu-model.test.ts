import assert from "node:assert/strict";
import { test } from "node:test";
import { availableActions, type RunState } from "../../src/environments/state.ts";
import type { EnvironmentView, Snapshot } from "../../src/shared/api.ts";
import { trayMenuModel, type TrayItem } from "../../src/tray/menu-model.ts";

const t = (key: string, values?: Record<string, string | number>) => (values ? `${key}${JSON.stringify(values)}` : key);

function view(id: string, state: RunState, access: EnvironmentView["access"] = null): EnvironmentView {
  const busy = state === "starting" || state === "stopping"; // the app's own command
  return { id, name: `Env ${id}`, port: 8400, origin: "local", organization: null, state, folder: `/srv/${id}`, access, log: `/srv/${id}/.data/logs/desktop.log`, miseMissing: false, signIn: "password", claude: null, can: availableActions(state, busy) };
}

const snapshot = (...environments: EnvironmentView[]): Snapshot => ({ environments, traySupported: true, error: null });
const of = <K extends TrayItem["kind"]>(items: TrayItem[], kind: K) => items.filter((i): i is Extract<TrayItem, { kind: K }> => i.kind === kind);

const environments = (items: TrayItem[]) => of(items, "environment");
/** One environment's submenu as `action` (`!` when disabled). */
const submenu = (items: TrayItem[], id: string) =>
  environments(items)
    .find((e) => e.id === id)!
    .submenu.map((s) => `${s.action}${s.enabled ? "" : "!"}`);

test("every environment is one entry with its state, opening a submenu, none marked", () => {
  const items = trayMenuModel(snapshot(view("a", "running"), view("b", "stopped")), t);
  assert.deepEqual(
    environments(items).map((e) => [e.id, e.label]),
    [
      ["a", 'tray.environment{"name":"Env a","state":"state.running"}'],
      ["b", 'tray.environment{"name":"Env b","state":"state.stopped"}'],
    ],
  );
  assert.deepEqual(items.map((i) => i.kind), ["environment", "environment", "separator", "new", "show", "separator", "quit"], "no actions outside the submenus");
});

test("each submenu follows that environment's state, with the window's rules", () => {
  const cases: [RunState, string[]][] = [
    ["running", ["open-panel", "stop", "copy-password", "open-folder"]],
    // the password is read from the project's files: a stopped one has it too
    ["stopped", ["open-panel!", "start", "copy-password", "open-folder"]],
    // the app's own start or stop in flight: nothing to start or stop until it ends
    ["starting", ["open-panel!", "start!", "copy-password", "open-folder"]],
    ["stopping", ["open-panel!", "start!", "copy-password", "open-folder"]],
    // a failed stack can still be stopped, and has no panel
    ["failed", ["stop", "copy-password", "open-folder"]],
    // a gone folder: no panel, nothing to start or stop
    ["missing", ["open-folder"]],
  ];
  for (const [state, want] of cases) assert.deepEqual(submenu(trayMenuModel(snapshot(view("a", state)), t), "a"), want, state);
});

test("a stack coming up on its own can be stopped from its submenu", () => {
  const coming = { ...view("a", "starting"), can: availableActions("starting", false) };
  assert.deepEqual(submenu(trayMenuModel(snapshot(coming), t), "a"), ["open-panel!", "stop", "copy-password", "open-folder"]);
});

test("every action in a submenu acts on its own environment", () => {
  const items = trayMenuModel(snapshot(view("a", "running"), view("b", "stopped")), t);
  for (const e of environments(items)) for (const s of e.submenu) if (s.kind === "action") assert.equal(s.id, e.id);
});

test("New environment, Open and Quit are always there, also with an empty or unreadable registry", () => {
  for (const s of [snapshot(), { ...snapshot(), error: "corrupt" }, snapshot(view("a", "stopped"))]) {
    const kinds = trayMenuModel(s, t).map((i) => i.kind);
    for (const kind of ["new", "show", "quit"] as const) assert.ok(kinds.includes(kind), `${kind} missing`);
  }
  assert.deepEqual(trayMenuModel(snapshot(), t).map((i) => (i.kind === "label" ? i.label : i.kind)), ["list.empty", "separator", "new", "show", "separator", "quit"]);
  assert.deepEqual(of(trayMenuModel({ ...snapshot(), error: "corrupt" }, t), "label").map((l) => l.label), ["error.registry"]);
});

test("an environment that lost its Fyso Business access says so in its tray entry; an outage does not", () => {
  const items = trayMenuModel(snapshot(view("a", "running", "revoked"), view("b", "running", "no-access"), view("c", "running", "unreachable")), t);
  assert.deepEqual(
    environments(items).map((e) => e.label.split("{")[0]),
    ["tray.environment_lost", "tray.environment_lost", "tray.environment"],
  );
});

test("an environment that signs in with Fyso Business has no Copy password; the others keep it", () => {
  const items = trayMenuModel(snapshot({ ...view("b", "running"), origin: "biz", signIn: "biz" }, { ...view("v086", "stopped"), origin: "biz" }), t);
  assert.deepEqual(submenu(items, "b"), ["open-panel", "stop", "open-folder"]);
  assert.deepEqual(submenu(items, "v086"), ["open-panel!", "start", "copy-password", "open-folder"]);
});

test("the notifications checkbox shows the person's choice, and is left out where the desktop has none", () => {
  const box = (choice: boolean | null) => of(trayMenuModel(snapshot(), t, { kind: "none" }, choice), "notifications");
  assert.deepEqual(box(true), [{ kind: "notifications", label: "tray.notifications", checked: true }]);
  assert.equal(box(false)[0]!.checked, false);
  assert.deepEqual(box(null), []);
});

test("the app's own update shows before Quit when there is something to do", () => {
  const items = (update: Parameters<typeof trayMenuModel>[2]) => trayMenuModel(snapshot(), t, update).map((i) => (i.kind === "update" ? `${i.command} ${i.label}` : i.kind));
  assert.deepEqual(items({ kind: "available", version: "0.1.7" }).slice(-2), ['download update.tray_download{"version":"0.1.7"}', "quit"]);
  assert.deepEqual(items({ kind: "ready", version: "0.1.7" }).slice(-2), ['restart update.tray_restart{"version":"0.1.7"}', "quit"]);
  for (const update of [{ kind: "none" }, { kind: "downloading", version: "0.1.7", percent: 3 }] as const) assert.ok(!items(update).some((i) => i.startsWith("download") || i.startsWith("restart")), update.kind);
});
