import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { desktopEntry, desktopEntryPaths, ensureDesktopEntry } from "../../src/main/desktop-entry.ts";

test("the launcher entry ties the window to the app and survives odd paths", () => {
  const entry = desktopEntry({ appImage: '/opt/Mis Apps/Fyso "beta" 100%.AppImage', icon: "/x/fyso.png", comment: "Local agent\nenvironments" });
  assert.match(entry, /^\[Desktop Entry\]\nType=Application\nName=Fyso\n/);
  assert.match(entry, /\nStartupWMClass=fyso\n/);
  assert.match(entry, /\nIcon=\/x\/fyso\.png\n/);
  assert.match(entry, /\nComment=Local agent environments\n/);
  assert.ok(entry.includes('Exec="/opt/Mis Apps/Fyso \\"beta\\" 100%%.AppImage"\n'));
});

test("paths follow XDG_DATA_HOME, or the profile's default", { skip: process.platform === "win32" && "the launcher entry is Linux only" }, () => {
  assert.equal(desktopEntryPaths({ XDG_DATA_HOME: "/d" }, "/h").entry, "/d/applications/fyso.desktop");
  assert.equal(desktopEntryPaths({}, "/h").icon, "/h/.local/share/icons/hicolor/512x512/apps/fyso.png");
});

test("written once for an AppImage, refreshed when it moves, never outside one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fyso-desktop-entry-"));
  const iconSource = join(dir, "icon.png");
  await writeFile(iconSource, "png");
  const paths = desktopEntryPaths({ XDG_DATA_HOME: join(dir, "data") }, dir);
  const base = { iconSource, paths, comment: "c" };
  assert.equal(await ensureDesktopEntry({ ...base, appImage: undefined }), false);
  assert.equal(await ensureDesktopEntry({ ...base, appImage: "/a/Fyso.AppImage" }), true);
  assert.equal(await readFile(paths.icon, "utf8"), "png");
  assert.equal(await ensureDesktopEntry({ ...base, appImage: "/a/Fyso.AppImage" }), false);
  assert.equal(await ensureDesktopEntry({ ...base, appImage: "/b/Fyso.AppImage" }), true);
  assert.match(await readFile(paths.entry, "utf8"), /Exec="\/b\/Fyso\.AppImage"/);
  // A missing icon source never throws.
  assert.equal(await ensureDesktopEntry({ ...base, iconSource: join(dir, "nope.png"), appImage: "/c/Fyso.AppImage" }), false);
});
