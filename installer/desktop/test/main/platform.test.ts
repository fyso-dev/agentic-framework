import assert from "node:assert/strict";
import test from "node:test";
import { desktopTraits } from "../../src/main/platform.ts";

test("macOS gets a template menu bar icon and the standard menu, nothing Linux-only", () => {
  const mac = desktopTraits("darwin");
  assert.equal(mac.trayIcon.template, true);
  assert.equal(mac.appMenu, true);
  assert.equal(mac.desktopEntry, false);
  assert.equal(mac.sandboxGuard, false);
});

test("Windows uses the coloured mark in the notification area and no menu", () => {
  const win = desktopTraits("win32");
  assert.equal(win.trayIcon.file, "fyso-mark.png");
  assert.equal(win.trayIcon.template, false);
  assert.equal(win.appMenu, false);
  assert.equal(win.desktopEntry, false);
});

test("Linux keeps the AppImage launcher entry and the sandbox guard; other Unix systems behave as Linux", () => {
  assert.equal(desktopTraits("linux").desktopEntry, true);
  assert.equal(desktopTraits("linux").sandboxGuard, true);
  assert.deepEqual(desktopTraits("freebsd"), desktopTraits("linux"));
});
