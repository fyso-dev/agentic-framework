// scripts/publish-release.sh --dry-run on a fixture dist: the stable release carries the Windows
// script install (install.ps1, both Windows ZIPs and a SHA256SUMS over them) and refuses a dist
// without one of the ZIPs. `gh` is a stub on PATH: a dry run only reads the current releases.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const desktop = join(import.meta.dirname, "..", "..");
const script = join(desktop, "scripts", "publish-release.sh");
const commit = "0123456789abcdef0123456789abcdef01234567";
const feed = (file: string) => `version: 0.1.7\nfiles:\n  - url: ${file}\n    sha512: x\n    size: 1\npath: ${file}\nsha512: x\nreleaseDate: '2026-12-10'\n`;

function fixture(t: test.TestContext, omit?: string) {
  const root = mkdtempSync(join(tmpdir(), "fyso-publish-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, "dist");
  const bin = join(root, "bin");
  mkdirSync(dist);
  mkdirSync(bin);
  const files: Record<string, string> = {
    "Fyso-0.1.7.AppImage": "appimage", "fyso_0.1.7_amd64.deb": "deb",
    "Fyso-0.1.7-arm64.dmg": "dmg", "Fyso-0.1.7-x64.dmg": "dmg",
    "Fyso-0.1.7-mac-arm64.zip": "mac", "Fyso-0.1.7-mac-x64.zip": "mac",
    "Fyso-Setup-0.1.7-x64.exe": "exe", "Fyso-Setup-0.1.7-x64.exe.blockmap": "map",
    "Fyso-windows-x64.zip": "windows x64", "Fyso-windows-arm64.zip": "windows arm64",
    "latest.yml": feed("Fyso-Setup-0.1.7-x64.exe"), "latest-linux.yml": feed("Fyso-0.1.7.AppImage"),
    "latest-mac-arm64.yml": feed("Fyso-0.1.7-mac-arm64.zip"), "latest-mac-x64.yml": feed("Fyso-0.1.7-mac-x64.zip"),
  };
  for (const [name, body] of Object.entries(files)) if (name !== omit) writeFileSync(join(dist, name), body);
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho \"gh $*\" >&2\nexit 1\n");
  chmodSync(join(bin, "gh"), 0o755);
  return { dist, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_REPO: "example/repo", GH_TOKEN: "none" } };
}

const sha = (body: string | Buffer) => createHash("sha256").update(body).digest("hex");

test("the stable dry run lists the Windows script install with its checksums", { skip: process.platform === "win32" }, t => {
  const { dist, env } = fixture(t);
  const run = spawnSync("bash", [script, "--dry-run", dist, commit], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  for (const name of ["install.ps1", "SHA256SUMS", "Fyso-windows-x64.zip", "Fyso-windows-arm64.zip"]) {
    assert.match(run.stdout, new RegExp(`^  ${name.replace(".", "\\.")} +\\d+ bytes$`, "m"), `${name} is not listed`);
  }
  assert.match(run.stdout, /^release desktop-latest/m);
  assert.match(run.stdout, /dry run: nothing changed/);
});

test("the SHA256SUMS install.ps1 reads covers the script and both ZIPs", { skip: process.platform === "win32" }, t => {
  const { dist, env } = fixture(t);
  const run = spawnSync("bash", [script, "--dry-run", dist, commit], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const sums = run.stdout.split("--- SHA256SUMS ---\n")[1]?.split("--- ")[0] ?? "";
  assert.equal(sums, [
    `${sha(readFileSync(join(desktop, "install.ps1")))}  install.ps1`,
    `${sha("windows x64")}  Fyso-windows-x64.zip`,
    `${sha("windows arm64")}  Fyso-windows-arm64.zip`,
    "",
  ].join("\n"));
});

for (const missing of ["Fyso-windows-x64.zip", "Fyso-windows-arm64.zip"]) {
  test(`the stable dry run fails without ${missing}`, { skip: process.platform === "win32" }, t => {
    const { dist, env } = fixture(t, missing);
    const run = spawnSync("bash", [script, "--dry-run", dist, commit], { env, encoding: "utf8" });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, new RegExp(`expected ${missing.replace(".", "\\.")}`));
  });
}

test("the canary dry run needs no Windows script install", { skip: process.platform === "win32" }, t => {
  const { dist, env } = fixture(t);
  for (const name of ["Fyso-windows-x64.zip", "Fyso-windows-arm64.zip"]) rmSync(join(dist, name));
  for (const name of ["Fyso-Setup-0.1.7-x64.exe", "Fyso-Setup-0.1.7-x64.exe.blockmap"]) {
    const body = readFileSync(join(dist, name));
    rmSync(join(dist, name));
    writeFileSync(join(dist, name.replace("Fyso-", "Fyso-Canary-")), body);
  }
  const run = spawnSync("bash", [script, "--dry-run", "--canary", dist, commit], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /install\.ps1|SHA256SUMS/);
});
