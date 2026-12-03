// Build this system's packages with electron-builder (electron-builder.yml); never publishes.
// Without a certificate (CSC_LINK), macOS builds are signed ad hoc: an arm64 Mac does not run
// an app whose signature no longer matches it. With one, electron-builder signs with it.
// FYSO_DESKTOP_VERSION (the release workflow's) replaces package.json's 0.0.0, so the installed
// app can tell a newer release (D105). macOS' feed file is renamed per architecture: each is
// built on its own runner, and publish-preview.sh merges the two into latest-mac.yml.
import { spawnSync } from "node:child_process";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const args = ["--publish", "never"];
const version = process.env.FYSO_DESKTOP_VERSION;
if (version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`FYSO_DESKTOP_VERSION is not a version: ${version}`);
  args.push(`-c.extraMetadata.version=${version}`);
}
if (process.platform === "darwin" && !process.env.CSC_LINK) args.push("-c.mac.identity=-");
const cli = join(root, "node_modules", "electron-builder", "cli.js");
const result = spawnSync(process.execPath, [cli, ...args], { stdio: "inherit", cwd: root });
const feed = join(root, ".data", "dist", "latest-mac.yml");
if (result.status === 0 && process.platform === "darwin" && existsSync(feed)) renameSync(feed, join(root, ".data", "dist", `latest-mac-${process.arch}.yml`));
process.exit(result.status ?? 1);
