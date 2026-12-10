// Build this system's packages with electron-builder (electron-builder.yml); never publishes.
// Without a certificate (CSC_LINK), macOS builds are signed ad hoc: an arm64 Mac does not run
// an app whose signature no longer matches it. With one, electron-builder signs with it (and
// notarizes it when APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER are set).
// FYSO_DESKTOP_VERSION (the release workflow's) replaces package.json's 0.0.0, so the installed
// app can tell a newer release (D105). macOS' feed file is renamed per architecture: each is
// built on its own runner, and publish-release.sh merges the two into latest-mac.yml.
// FYSO_CHANNEL=canary builds the canary package (D114, src/shared/channel.ts): another app that
// installs next to the stable one. It bakes the framework commit it is built from (this
// checkout's HEAD) and the ref its environments' extensions follow (FYSO_CANARY_EXTENSION_REF, default `canary`).
import { spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { builderConfig, CANARY_EXTENSION_REF, parseChannel } from "../src/shared/channel.ts";

const root = join(import.meta.dirname, "..");
const args = ["--publish", "never"];
const unpacked = process.argv.includes("--dir");
const tag = process.env.FYSO_PREVIEW_TAG;
const revision = process.env.GITHUB_SHA;
const output = join(root, ".data", "preview");
if (tag && (!unpacked || !/^preview-[a-z0-9][a-z0-9-]{0,62}$/.test(tag) ||
    !revision || !/^[a-f0-9]{40}$/.test(revision))) throw new Error("Invalid preview tag or revision");
if (unpacked) {
  if (!["win32", "darwin"].includes(process.platform)) throw new Error("Unpacked ZIP supports Windows and macOS");
  args.push("--dir", "-c.directories.output=.data/preview/unpacked", "-c.extraMetadata.scriptInstall=true");
  if (tag) args.push(`-c.extraMetadata.previewTag=${tag}`, `-c.extraMetadata.previewRevision=${revision}`);
  // Keep the unpacked executable and shortcut name consistent, including case.
  if (process.platform === "win32") args.push("-c.executableName=Fyso", "-c.win.signExecutable=false");
}
const version = process.env.FYSO_DESKTOP_VERSION;
if (version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`FYSO_DESKTOP_VERSION is not a version: ${version}`);
  args.push(`-c.extraMetadata.version=${version}`);
}
const channel = parseChannel(process.env.FYSO_CHANNEL);
if (channel !== "stable") {
  if (unpacked) throw new Error("The unpacked Windows and macOS ZIP is stable only");
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const templateRef = head.stdout.trim();
  const extensionRef = process.env.FYSO_CANARY_EXTENSION_REF || CANARY_EXTENSION_REF;
  const config = join(root, ".data", `electron-builder.${channel}.json`);
  mkdirSync(join(root, ".data"), { recursive: true });
  writeFileSync(config, JSON.stringify(builderConfig(channel, { templateRef, extensionRef }), null, 2) + "\n");
  args.push("--config", config);
  console.log(`package: ${channel} channel, template ${templateRef}, extensions ${extensionRef}`);
}
if (process.platform === "darwin" && !process.env.CSC_LINK) args.push("-c.mac.identity=-");
const cli = join(root, "node_modules", "electron-builder", "cli.js");
const result = spawnSync(process.execPath, [cli, ...args], { stdio: "inherit", cwd: root });
if (result.status !== 0) process.exit(result.status ?? 1);
if (unpacked) {
  const windows = process.platform === "win32";
  const target = windows ? "windows" : "darwin";
  const filename = `Fyso-${target}-${process.arch}.zip`;
  const zip = join(output, filename);
  const payload = join(output, "unpacked", windows
    ? (process.arch === "x64" ? "win-unpacked" : `win-${process.arch}-unpacked`)
    : (process.arch === "x64" ? "mac" : `mac-${process.arch}`));
  mkdirSync(output, { recursive: true });
  rmSync(zip, { force: true });
  const packed = windows
    ? spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-caf", zip, "-C", payload, "."], { stdio: "inherit" })
    : spawnSync("ditto", ["-c", "-k", "--keepParent", join(payload, "fyso.app"), zip], { stdio: "inherit" });
  if (packed.status !== 0) process.exit(packed.status ?? 1);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(zip)) hash.update(chunk);
  writeFileSync(join(output, "SHA256SUMS"), `${hash.digest("hex")}  ${filename}\n`);
  process.exit(0);
}
const feed = join(root, ".data", "dist", "latest-mac.yml");
if (result.status === 0 && process.platform === "darwin" && existsSync(feed)) renameSync(feed, join(root, ".data", "dist", `latest-mac-${process.arch}.yml`));
process.exit(result.status ?? 1);
