import assert from "node:assert/strict";
import { test } from "node:test";
import { personPath, withoutAppImage } from "../../src/environments/mise.ts";

// What electron-builder's AppRun and the AppImage runtime export before starting the app.
const mount = "/tmp/.mount_Fyso-abc123";
const fromAppImage = {
  HOME: "/srv/person",
  APPIMAGE: "/srv/person/Downloads/Fyso-0.1.0-x86_64.AppImage",
  APPDIR: mount,
  ARGV0: "./Fyso-0.1.0-x86_64.AppImage",
  OWD: "/srv/person/Downloads",
  PATH: `${mount}:${mount}/usr/sbin:/srv/person/.local/bin:/usr/bin:/bin`,
  LD_LIBRARY_PATH: `${mount}/usr/lib`,
  XDG_DATA_DIRS: `${mount}/usr/share/:/usr/share/ubuntu:/usr/share/gnome:/usr/local/share/:/usr/share/`,
  GSETTINGS_SCHEMA_DIR: `${mount}/usr/share/glib-2.0/schemas`,
};

test("children started from the AppImage see none of its mount", { skip: process.platform === "win32" && "the AppImage is Linux only" }, () => {
  const env = withoutAppImage(fromAppImage);
  assert.deepEqual(env, {
    HOME: "/srv/person",
    PATH: "/srv/person/.local/bin:/usr/bin:/bin",
    XDG_DATA_DIRS: "/usr/share/ubuntu:/usr/share/gnome:/usr/local/share/:/usr/share/",
  });
  assert.ok(!JSON.stringify(env).includes(mount));
});

test("a person's own LD_LIBRARY_PATH survives; outside an AppImage nothing changes", { skip: process.platform === "win32" && "the AppImage is Linux only" }, () => {
  const own = withoutAppImage({ ...fromAppImage, LD_LIBRARY_PATH: `${mount}/usr/lib:/opt/cuda/lib64` });
  assert.equal(own.LD_LIBRARY_PATH, "/opt/cuda/lib64");
  // A folder that only starts with the mount's name is not inside it.
  assert.equal(withoutAppImage({ ...fromAppImage, PATH: `${mount}-other/bin` }).PATH, `${mount}-other/bin`);
  const plain = { HOME: "/srv/person", PATH: "/usr/bin", LD_LIBRARY_PATH: "/opt/lib" };
  assert.deepEqual(withoutAppImage(plain), plain);
});

test("Windows engine checks refresh the persisted PATH after Desktop has started", async () => {
  const env = { Path: 'C:\\Tools;"C:\\Program Files\\Git";c:\\TOOLS', USERPROFILE: "C:\\Users\\Test User", APPDATA: "D:\\Roaming", LOCALAPPDATA: "D:\\Local" };
  let installed = "";
  const read = async () => installed;
  const before = await personPath(env, "win32", read);
  installed = 'C:\\Tools;D:\\New CLI;.;relative;"D:\\Nueva versión"';
  const dirs = (await personPath(env, "win32", read)).split(";");
  assert.ok(!before.includes("New CLI"));
  assert.deepEqual(dirs.slice(0, 4), ["C:\\Tools", "C:\\Program Files\\Git", "D:\\New CLI", "D:\\Nueva versión"]);
  assert.ok(dirs.includes("C:\\Users\\Test User\\.local\\bin"));
  assert.ok(dirs.includes("D:\\Roaming\\npm"));
  assert.ok(dirs.includes("D:\\Local\\Microsoft\\WinGet\\Links"));
  assert.ok(!dirs.includes(".") && !dirs.includes("relative"));
  assert.equal(await personPath(env, "win32", async () => { throw Error("unavailable"); }), before);
});

test("Windows engine refresh reads the machine PATH even with an empty launcher PATH", { skip: process.platform !== "win32" }, async () => {
  const env = { ...process.env, PATH: "", Path: "" };
  const dirs = (await personPath(env)).toLowerCase().split(";");
  assert.ok(dirs.includes((process.env.SystemRoot + "\\System32").toLowerCase()));
});
