import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutAppImage } from "../../src/environments/mise.ts";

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
