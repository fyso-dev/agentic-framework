import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { legacySources } from "../../src/registry/legacy.ts";
import { appDataDir } from "../../src/registry/store.ts";
import { builderConfig, channelTraits, parseChannel, readBuild } from "../../src/shared/channel.ts";
import { desktopEntry, desktopEntryPaths } from "../../src/main/desktop-entry.ts";
import { downloadPage } from "../../src/main/updates.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const root = join(import.meta.dirname, "..", "..");

test("FYSO_CHANNEL: absent is stable, canary is canary, anything else is refused", () => {
  assert.equal(parseChannel(undefined), "stable");
  assert.equal(parseChannel(""), "stable");
  assert.equal(parseChannel("stable"), "stable");
  assert.equal(parseChannel("canary"), "canary");
  assert.throws(() => parseChannel("beta"), /Unknown release channel/);
});

test("stable's traits are today's values exactly", () => {
  assert.deepEqual(channelTraits("stable"), {
    appId: "dev.fyso.desktop", productName: "Fyso", executableName: "fyso", packageName: "fyso-desktop",
    dataFolder: "Fyso", stateFolder: "fyso", updateRelease: "desktop-latest", runtimeChannel: "fyso-runtime-current",
    portRange: [8400, 9900], artifactPrefix: "Fyso", icon: "build/icon.png", iconResource: "icon.png",
  });
});

test("canary differs from stable in every value that would make the two collide", () => {
  const stable = channelTraits("stable");
  const canary = channelTraits("canary");
  for (const key of Object.keys(stable) as (keyof typeof stable)[]) {
    if (key === "portRange") continue;
    assert.notEqual(canary[key], stable[key], key);
  }
  assert.equal(canary.appId, "dev.fyso.desktop.canary");
  assert.equal(canary.productName, "Fyso Canary");
  assert.equal(canary.executableName, "fyso-canary");
  assert.equal(canary.updateRelease, "desktop-canary");
  assert.equal(canary.runtimeChannel, "fyso-runtime-canary");
  // The port ranges never overlap, so a stopped environment of one is never given to the other.
  const [a0, a1] = stable.portRange;
  const [b0, b1] = canary.portRange;
  assert.ok(a1 <= b0 || b1 <= a0);
  assert.equal(b0 % 20, 0);
  assert.ok(b0 >= 1030 && b1 <= 65540 && !(b0 <= 18799 && 18799 < b1));
});

test("a package knows its channel from package.json only; a development run may take it from the environment", () => {
  const env = { FYSO_CHANNEL: "canary", FYSO_CANARY_TEMPLATE_REF: SHA };
  assert.equal(readBuild({}, env, true).channel, "stable");
  assert.deepEqual(readBuild({}, {}, true), { channel: "stable", traits: channelTraits("stable"), templateRef: null, extensionRef: null });
  const dev = readBuild({}, env, false);
  assert.equal(dev.channel, "canary");
  assert.equal(dev.templateRef, SHA);
  assert.equal(dev.extensionRef, "canary");
  const packaged = readBuild({ fysoChannel: "canary", fysoTemplateRef: SHA, fysoExtensionRef: "canary" }, {}, true);
  assert.deepEqual([packaged.channel, packaged.templateRef, packaged.extensionRef], ["canary", SHA, "canary"]);
  assert.throws(() => readBuild({ fysoChannel: "canary", fysoTemplateRef: "main" }), /template commit/);
  assert.throws(() => readBuild({ fysoChannel: "canary", fysoTemplateRef: SHA, fysoExtensionRef: "--upload-pack=x" }), /extension ref/);
});

test("the data folder is the channel's on every system; FYSO_HOME still wins", () => {
  const canary = channelTraits("canary").dataFolder;
  assert.equal(appDataDir({}, "darwin", "/h"), join("/h", "Library", "Application Support", "Fyso"));
  assert.equal(appDataDir({}, "darwin", "/h", canary), join("/h", "Library", "Application Support", "Fyso Canary"));
  assert.equal(appDataDir({ APPDATA: "C:/AppData" }, "win32", "/h", canary), join("C:/AppData", "Fyso Canary"));
  assert.equal(appDataDir({ XDG_CONFIG_HOME: "/c" }, "linux", "/h", canary), join("/c", "Fyso Canary"));
  assert.equal(appDataDir({}, "linux", "/h", canary), join("/h", ".config", "Fyso Canary"));
  assert.equal(appDataDir({ FYSO_HOME: "/x" }, "darwin", "/h", canary), "/x");
});

test("canary reconciles only its own install.py registry", () => {
  const env = { XDG_STATE_HOME: "/s" };
  assert.equal(legacySources("/d", env, "/h").linuxRegistry, join("/s", "fyso", "projects.txt"));
  assert.equal(legacySources("/d", env, "/h", channelTraits("canary").stateFolder).linuxRegistry, join("/s", "fyso-canary", "projects.txt"));
});

test("the update download page and the AppImage launcher entry follow the channel", () => {
  assert.equal(downloadPage("desktop-latest"), "https://github.com/fyso-dev/agentic-framework/releases/tag/desktop-latest");
  assert.equal(downloadPage("desktop-canary"), "https://github.com/fyso-dev/agentic-framework/releases/tag/desktop-canary");
  const entry = desktopEntry({ appImage: "/a/Fyso-Canary.AppImage", icon: "/i.png", comment: "c", app: { name: "Fyso Canary", id: "fyso-canary" } });
  assert.match(entry, /\nName=Fyso Canary\n/);
  assert.match(entry, /\nStartupWMClass=fyso-canary\n/);
  assert.equal(desktopEntryPaths({ XDG_DATA_HOME: "/d" }, "/h", "fyso-canary").entry, join("/d", "applications", "fyso-canary.desktop"));
  assert.equal(desktopEntryPaths({ XDG_DATA_HOME: "/d" }, "/h", "fyso-canary").icon, join("/d", "icons", "hicolor", "512x512", "apps", "fyso-canary.png"));
});

test("stable packages from electron-builder.yml alone; canary extends it with a distinct identity", async () => {
  assert.equal(builderConfig("stable"), null);
  assert.throws(() => builderConfig("canary"), /template commit/);
  const config = builderConfig("canary", { templateRef: SHA, extensionRef: "canary" }) as Record<string, any>;
  assert.equal(config.extends, "electron-builder.yml");
  assert.equal(config.appId, "dev.fyso.desktop.canary");
  assert.equal(config.productName, "Fyso Canary");
  assert.equal(config.executableName, "fyso-canary");
  assert.equal(config.publish.url, "https://github.com/fyso-dev/agentic-framework/releases/download/desktop-canary");
  assert.deepEqual(config.extraMetadata, {
    name: "fyso-desktop-canary", productName: "Fyso Canary", desktopName: "fyso-canary.desktop",
    fysoChannel: "canary", fysoTemplateRef: SHA, fysoExtensionRef: "canary",
  });
  assert.equal(config.deb.packageName, "fyso-canary");
  assert.equal(config.nsis.artifactName, "Fyso-Canary-Setup-${version}-${arch}.${ext}");
  assert.deepEqual(config.extraResources, [{ from: "build/icon-canary.png", to: "icon-canary.png" }]);
  // The icon it names is committed next to stable's (scripts/canary-icon.py).
  assert.equal((await readFile(join(root, config.linux.icon))).subarray(1, 4).toString(), "PNG");
  const yml = await readFile(join(root, "electron-builder.yml"), "utf8");
  assert.match(yml, /^appId: dev\.fyso\.desktop$/m);
  assert.match(yml, /^productName: Fyso$/m);
  assert.match(yml, /releases\/download\/desktop-latest$/m);
});

test("macOS install copies the channel executable bundle and keeps the product name as destination", async () => {
  const workflow = await readFile(join(root, "../../.github/workflows/desktop.yml"), "utf8");
  assert.match(workflow, /ditto "\$RUNNER_TEMP\/dmg\/\$executable\.app" "\$RUNNER_TEMP\/Applications\/\$product\.app"/);
});
