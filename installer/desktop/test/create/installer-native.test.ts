import assert from "node:assert/strict";
import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { runInstall } from "../../src/create/installer.ts";

test("native installation closes request input before waiting for a separate cancellation signal", async () => {
  const log = join(await mkdtemp(join(tmpdir(), "fyso-native-install-")), "install.log");
  const inputClosed = Promise.withResolvers<void>();
  const run = await runInstall({
    command: process.execPath,
    args: ["--input-type=commonjs", "-e", `
      const { existsSync } = require("node:fs");
      const [option, flag] = process.argv.slice(1);
      if (option !== "-CancelFile") process.exit(1);
      setTimeout(() => process.exit(1), 5000);
      process.stdin.resume();
      process.stdin.on("end", () => {
        console.log("closed");
        setInterval(() => {
          if (existsSync(flag)) process.exit(130);
        }, 10);
      });
    `, "--"],
    request: '{"password":"fixture-password"}\n',
    env: process.env,
    log,
    nativeWindows: true,
    onEvent: () => {},
    onLine: (line) => { if (line === "closed") inputClosed.resolve(); },
  });
  await Promise.race([inputClosed.promise, run.exited.then(() => assert.fail("installer did not close stdin"))]);
  run.cancel();
  assert.equal(await run.exited, 130);
  await assert.rejects(access(`${log}.cancel`), { code: "ENOENT" });
});

test("native installation completes even when its supervisor holds an output pipe", async () => {
  const log = join(await mkdtemp(join(tmpdir(), "fyso-native-pipes-")), "install.log");
  const run = await runInstall({
    command: process.execPath,
    args: ["--input-type=commonjs", "-e", `
      const { spawn } = require("node:child_process");
      const supervisor = spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], {
        stdio: ["ignore", "inherit", "inherit"], detached: true, windowsHide: true,
      });
      supervisor.unref();
      console.log(JSON.stringify({ fyso: "result", phase: "doctor", outcome: "done" }));
    `, "--"],
    request: "{}\n",
    env: process.env,
    log,
    nativeWindows: true,
    onEvent: () => {},
  });
  assert.equal(await Promise.race([run.exited, sleep(5000, "waiting for pipes", { ref: false })]), 0);
});
