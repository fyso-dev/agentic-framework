import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInstall } from "../../src/create/installer.ts";
import { requestLine } from "../../src/create/request.ts";
import { wslArgs } from "../../src/environments/wsl.ts";

test("Windows: install.py runs through wsl.exe with the password on stdin only, and closing stdin cancels", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fyso-install-wsl-"));
  const record = join(dir, "calls.jsonl");
  const password = 'una "clave" larga ñ\\';
  const request = requestLine(
    { name: "Equipo de ventas", engine: "claude", admin: "admin", password, port: "" },
    { folder: "~/Fyso", lang: "es", source: { source: "gh:fyso-dev/agentic-framework", ref: "main", dev: false }, excludedPorts: [135], wsl: true },
  );
  const args = wslArgs("Ubuntu", null, ["python3", "/mnt/c/Program Files/Fyso/resources/installer/install.py", "--watch-stdin"]);
  const run = await runInstall({
    // The wsl.exe stand-in: node and a script that records what it got.
    command: process.execPath,
    args: [join(import.meta.dirname, "..", "environments", "fake-wsl.ts"), ...args],
    request,
    env: { ...process.env, FAKE_WSL_RECORD: record, FAKE_WSL_STDOUT: '{"fyso": "result", "outcome": "cancelled"}\n', FAKE_WSL_CODE: "130" },
    log: join(dir, "create.log"),
    onEvent: () => {},
  });
  run.cancel();
  assert.equal(await run.exited, 130);
  const [call] = (await readFile(record, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv: string[]; stdin: string });
  assert.deepEqual(call!.argv, args, "the arguments reach wsl.exe unchanged");
  assert.equal(call!.stdin, request);
  assert.equal(JSON.parse(call!.stdin).password, password);
  assert.ok(!call!.argv.some((a) => a.includes("clave")), "no secret in argv");
});
