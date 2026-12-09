import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { passwordFrom, readPanelPassword } from "../../src/environments/password.ts";
import type { WslExe } from "../../src/environments/wsl.ts";

test("the password is the task's last line on stdout, spaces kept", () => {
  assert.deepEqual(passwordFrom(0, "kfmt-pwze-rqsu-7dnx\n", "[web-auth:password] $ framework/scripts/web-auth-users.sh password\n"), { kind: "read", password: "kfmt-pwze-rqsu-7dnx" });
  assert.deepEqual(passwordFrom(0, "a profile line\r\nuna clave de prueba larga\r\n", ""), { kind: "read", password: "una clave de prueba larga" });
  assert.deepEqual(passwordFrom(0, "\n", ""), { kind: "failed" }, "nothing printed");
  assert.deepEqual(passwordFrom(0, "x".repeat(73), ""), { kind: "failed" }, "longer than any panel password");
});

test("a failure says why when the task does", () => {
  const notStored = "The password of admin is not stored: it was set before passwords were kept. Set a new one with: mise run web-auth:password -- --new\n";
  assert.deepEqual(passwordFrom(1, "", notStored), { kind: "not-stored" });
  assert.deepEqual(passwordFrom(1, "", "✗ this project uses the shared login at 127.0.0.1:9100: manage users and app permissions there\n"), { kind: "shared" });
  // The native Windows script says it its own way.
  assert.deepEqual(passwordFrom(1, "", "Manage users on the shared web login project.\n"), { kind: "shared" });
  assert.deepEqual(passwordFrom(127, "", "mise: command not found"), { kind: "failed" });
  assert.deepEqual(passwordFrom(null, "kfmt-pwze-rqsu-7dnx\n", ""), { kind: "failed" }, "timed out: nothing it printed is trusted");
});

test("inside WSL the task runs in the project's folder through wsl.exe, with mise from the login PATH", { skip: process.platform === "win32" && "the fake wsl.exe is a node script" }, async () => {
  const fake: WslExe = [process.execPath, join(import.meta.dirname, "fake-wsl.ts")];
  const record = join(await mkdtemp(join(tmpdir(), "fyso-password-test-")), "calls.jsonl");
  const saved = { ...process.env };
  Object.assign(process.env, { FAKE_WSL_RECORD: record, FAKE_WSL_STDOUT: "kfmt-pwze-rqsu-7dnx\n", FAKE_WSL_CODE: "0" });
  try {
    assert.deepEqual(await readPanelPassword({ folder: "/work/ana/Fyso/equipo", distribution: "Ubuntu" }, fake), { kind: "read", password: "kfmt-pwze-rqsu-7dnx" });
    const call = JSON.parse((await readFile(record, "utf8")).trim()) as { argv: string[] };
    assert.deepEqual(call.argv.slice(0, 5), ["--distribution", "Ubuntu", "--cd", "/work/ana/Fyso/equipo", "--exec"]);
    assert.deepEqual(call.argv.slice(-3), ["mise", "run", "web-auth:password"]);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});
