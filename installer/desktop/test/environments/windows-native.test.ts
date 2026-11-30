// Native Windows environments (windows-native.ts): the tools' paths, the environment `mise run`
// gets, and the supervisor's state files read the way pc-windows.ps1 writes them.
import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { missingNative, NATIVE_MIN_FREE_BYTES, windowsBuild } from "../../src/create/preflight.ts";
import { ageKeyFile, askSupervisor, nativeMiseArgs, clearStaleSupervisor, isNativeWindows, nativeEnv, parseToolPaths, powershellArgs } from "../../src/environments/windows-native.ts";
import { scratch } from "../registry/helpers.ts";

test("native means Windows and no WSL distribution", () => {
  assert.equal(isNativeWindows({ folder: "C:\\p" }, "win32"), true);
  assert.equal(isNativeWindows({ folder: "/srv/fyso/p", distribution: "Ubuntu" }, "win32"), false);
  assert.equal(isNativeWindows({ folder: "/srv/fyso/p" }, "linux"), false);
  assert.deepEqual(powershellArgs("C:\\s.ps1", ["-X"]), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "C:\\s.ps1", "-X"]);
});

test("native mise tasks run raw, so a supervisor holding their output never keeps them open", () => {
  assert.deepEqual(nativeMiseArgs(["run", "up"]), ["run", "--raw", "up"]);
  assert.deepEqual(nativeMiseArgs(["exec", "--", "x"]), ["exec", "--", "x"]);
});

test("the bootstrap's output names git and mise; anything less is no answer", () => {
  const out = "Downloading MinGit\r\nC:\\Users\\a b\\AppData\\Local\\Fyso\\tools\\mingit\\cmd\\git.exe\r\nC:\\Users\\a b\\AppData\\Local\\Fyso\\tools\\mise\\mise.exe\r\n";
  assert.deepEqual(parseToolPaths(out), { git: "C:\\Users\\a b\\AppData\\Local\\Fyso\\tools\\mingit\\cmd\\git.exe", mise: "C:\\Users\\a b\\AppData\\Local\\Fyso\\tools\\mise\\mise.exe" });
  assert.equal(parseToolPaths("C:\\t\\git.exe\n"), null);
});

test("mise runs with both tools first on PATH (whatever its spelling), the pinned SOPS and the age key", () => {
  const env = nativeEnv({ PATH: "C:\\Users\\a\\AppData\\Local\\mise\\shims;C:\\Git\\usr\\bin", SystemRoot: "C:\\Windows", Other: "1" }, { git: "C:\\g\\git.exe", mise: "C:\\m\\mise.exe" }, "C:\\Users\\a");
  // Windows' own tar.exe before GNU tar from Git's Unix tools; no mise shims (a second process-compose.exe).
  assert.equal(env.Path, "C:\\g;C:\\m;C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Git\\usr\\bin");
  assert.equal(env.PATH, undefined);
  assert.deepEqual([env.MISE_SOPS_ROPS, env.MISE_YES, env.SOPS_AGE_KEY_FILE, env.Other], ["false", "1", "C:\\Users\\a\\.config\\mise\\age.txt", "1"]);
  assert.equal(ageKeyFile({ MISE_SOPS_AGE_KEY_FILE: "C:\\k.txt" }), "C:\\k.txt");
});

async function supervisorFiles(folder: string, port: number, token = "secret"): Promise<string> {
  const dir = join(folder, ".data", "windows-supervisor");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "port"), `${port}\r\n`);
  await writeFile(join(dir, "token"), token);
  await writeFile(join(dir, "endpoints.json"), "{}");
  return dir;
}

test("the supervisor is asked over loopback with its token; a dead one's files are cleared", async () => {
  const folder = await scratch();
  assert.deepEqual(await askSupervisor(folder, "/processes"), { kind: "absent" });
  assert.equal(await clearStaleSupervisor(folder), true, "never started: nothing left to stop");
  const server: Server = createServer((req, res) => {
    if (req.headers["x-pc-token-key"] !== "secret") return void res.writeHead(401).end();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ name: "caddy", status: "Running" }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const dir = await supervisorFiles(folder, port);
  assert.deepEqual(await askSupervisor(folder, "/processes"), { kind: "json", body: { data: [{ name: "caddy", status: "Running" }] } });
  assert.equal(await clearStaleSupervisor(folder), false, "a live supervisor keeps its files");
  await supervisorFiles(folder, port, "wrong");
  assert.deepEqual(await askSupervisor(folder, "/processes"), { kind: "no-answer" });
  await new Promise((r) => server.close(r));
  assert.deepEqual(await askSupervisor(folder, "/processes"), { kind: "refused" });
  assert.equal(await clearStaleSupervisor(folder), true);
  assert.deepEqual(await readdir(dir), []);
});

test("native Windows needs Windows 11, room on the disk and the internet", () => {
  assert.equal(windowsBuild("10.0.22631"), 22631);
  assert.equal(windowsBuild("6.1"), 0);
  assert.deepEqual(missingNative({ build: 26100, freeBytes: NATIVE_MIN_FREE_BYTES, internet: true }), []);
  assert.deepEqual(missingNative({ build: 26100, freeBytes: null, internet: true }), [], "unknown space is not refused");
  assert.deepEqual(missingNative({ build: 19045, freeBytes: 0, internet: false }), ["windows11", "disk", "internet"]);
});
