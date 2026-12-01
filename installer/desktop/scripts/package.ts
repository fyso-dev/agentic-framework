// Build this system's packages with electron-builder (electron-builder.yml); never publishes.
// Without a certificate (CSC_LINK), macOS builds are signed ad hoc: an arm64 Mac does not run
// an app whose signature no longer matches it. With one, electron-builder signs with it.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const args = ["--publish", "never"];
if (process.platform === "darwin" && !process.env.CSC_LINK) args.push("-c.mac.identity=-");
const cli = join(import.meta.dirname, "..", "node_modules", "electron-builder", "cli.js");
const result = spawnSync(process.execPath, [cli, ...args], { stdio: "inherit", cwd: join(import.meta.dirname, "..") });
process.exit(result.status ?? 1);
