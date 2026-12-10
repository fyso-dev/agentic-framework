import assert from "node:assert/strict";
import { test } from "node:test";
import type { UpdateView } from "../../src/shared/api.ts";
import { macSigned, Updates, updateMode, type Updater } from "../../src/main/updates.ts";

/** electron-updater's autoUpdater as far as Updates uses it: events are emitted by the test. */
function fakeUpdater(options: { download?: () => Promise<unknown>; check?: () => Promise<unknown> } = {}) {
  const listeners = new Map<string, (value: never) => void>();
  const calls: string[] = [];
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    checkForUpdates: () => (calls.push("check"), options.check?.() ?? Promise.resolve(null)),
    downloadUpdate: () => (calls.push("download"), options.download?.() ?? Promise.resolve([])),
    quitAndInstall: (silent?: boolean, run?: boolean) => void calls.push(`install ${silent} ${run}`),
    on: (event: string, listener: (value: never) => void) => void listeners.set(event, listener),
  };
  const emit = (event: string, value: unknown) => listeners.get(event)?.(value as never);
  return { updater: updater as Updater, calls, emit };
}

function track(updater: Updater, mode: "auto" | "manual") {
  const views: UpdateView[] = [];
  const updates = new Updates(updater, mode, (v) => views.push(v), () => {});
  return { updates, views };
}

test("only packages that can replace themselves update automatically", async () => {
  assert.equal(updateMode("win32", {}), "auto");
  assert.equal(updateMode("darwin", {}, true), "auto");
  assert.equal(updateMode("darwin", {}, false), "manual", "Squirrel.Mac refuses an ad hoc bundle");
  const app = "/Applications/Fyso.app/Contents/MacOS/Fyso";
  // codesign -dv of this repository's ad hoc build, and of a Developer ID one.
  assert.equal(await macSigned(app, async () => "Executable=x\nSignature=adhoc\nTeamIdentifier=not set\n"), false);
  assert.equal(await macSigned(app, async () => "Executable=x\nAuthority=Developer ID Application: Fyso (AB12CD34EF)\nTeamIdentifier=AB12CD34EF\n"), true);
  assert.equal(await macSigned(app, async () => ""), false, "codesign failed");
  assert.equal(await macSigned("/usr/local/bin/electron", async () => "TeamIdentifier=AB12CD34EF"), false, "not a bundle");
  assert.equal(updateMode("linux", { APPIMAGE: "Fyso.AppImage" }), "auto");
  assert.equal(updateMode("linux", {}), "manual", "a .deb belongs to the package manager");
});

test("automatic: a newer version downloads by itself and waits for the restart", async () => {
  const f = fakeUpdater();
  const { updates, views } = track(f.updater, "auto");
  assert.equal(f.updater.autoDownload, false, "downloads are started by Updates only");
  assert.equal(f.updater.autoInstallOnAppQuit, true);
  await updates.check();
  f.emit("update-available", { version: "0.1.7" });
  f.emit("download-progress", { percent: 41.7 });
  f.emit("download-progress", { percent: 41.9 });
  f.emit("update-downloaded", { version: "0.1.7" });
  assert.deepEqual(views, [
    { kind: "downloading", version: "0.1.7", percent: 0 },
    { kind: "downloading", version: "0.1.7", percent: 41 },
    { kind: "ready", version: "0.1.7" },
  ]);
  await updates.check();
  assert.deepEqual(f.calls, ["check", "download"], "no check while a version waits for the restart");
  assert.equal(updates.restart(() => f.calls.push("quitting"), () => f.calls.push("abandoned")), true);
  assert.deepEqual(f.calls.slice(-2), ["quitting", "install true true"], "the app knows it is quitting before the install closes its windows");
});

test("manual: a newer version is only announced, never downloaded", async () => {
  const f = fakeUpdater();
  const { updates, views } = track(f.updater, "manual");
  assert.equal(f.updater.autoInstallOnAppQuit, false);
  await updates.check();
  f.emit("update-available", { version: "0.1.7" });
  assert.deepEqual(views, [{ kind: "available", version: "0.1.7" }]);
  assert.deepEqual(f.calls, ["check"]);
  assert.equal(updates.restart(() => f.calls.push("quitting"), () => f.calls.push("abandoned")), false, "nothing to install");
  assert.ok(!f.calls.includes("quitting"), "no update, no quit");
  f.emit("update-not-available", {});
  assert.deepEqual(updates.view, { kind: "none" }, "a withdrawn release clears the notice");
});

test("a download or install that fails becomes the download link for the rest of the session", async () => {
  const f = fakeUpdater({ download: () => Promise.reject(new Error("Could not get code signature for running application")) });
  const { updates, views } = track(f.updater, "auto");
  f.emit("update-available", { version: "0.1.7" });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(views.at(-1), { kind: "available", version: "0.1.7" });
  assert.equal(f.updater.autoInstallOnAppQuit, false);
  f.emit("update-available", { version: "0.1.8" });
  assert.deepEqual(updates.view, { kind: "available", version: "0.1.8" });
  assert.equal(f.calls.filter((c) => c === "download").length, 1, "never downloads again after a failure");

  const ready = fakeUpdater();
  const r = track(ready.updater, "auto");
  ready.emit("update-available", { version: "0.1.7" });
  ready.emit("update-downloaded", { version: "0.1.7" });
  let quitting = false;
  assert.equal(r.updates.restart(() => (quitting = true), () => (quitting = false)), true);
  assert.equal(quitting, true);
  ready.emit("error", new Error("Squirrel refused the bundle"));
  assert.deepEqual(r.updates.view, { kind: "available", version: "0.1.7" });
  assert.equal(quitting, false, "a failed install gives the quit back: closing the window hides it to the tray again");
});

test("a failed check changes nothing, and a malformed version is ignored", async () => {
  const f = fakeUpdater({ check: () => Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED")) });
  const { updates, views } = track(f.updater, "auto");
  await updates.check();
  f.emit("update-available", { version: "<script>" });
  f.emit("update-available", {});
  assert.deepEqual(views, []);
  assert.deepEqual(updates.view, { kind: "none" });
});
