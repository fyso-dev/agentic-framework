import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { probe } from "../../src/environments/probe.ts";
import { scratch } from "../registry/helpers.ts";

async function serve(socket: string, body: string): Promise<Server> {
  const server = createServer((_req, res) => res.end(body));
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return server;
}

test("a missing socket is absent", async () => {
  assert.deepEqual(await probe(join(await scratch(), "none.sock")), { kind: "absent" });
});

test("a plain file where the socket should be is absent", async () => {
  const file = join(await scratch(), "file.sock");
  await writeFile(file, "");
  assert.deepEqual(await probe(file), { kind: "absent" });
});

test("a socket left by a stack that was killed is refused", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const socket = join(await scratch(), "pc.sock");
  // A killed process cannot unlink its socket, as with a crashed process-compose.
  const child = spawn(process.execPath, ["-e", `require("node:http").createServer().listen(${JSON.stringify(socket)}, () => console.log("up"))`]);
  await once(child.stdout, "data");
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.deepEqual(await probe(socket), { kind: "refused" });
});

test("a live socket returns its processes", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const socket = join(await scratch(), "pc.sock");
  const server = await serve(socket, JSON.stringify({ data: [{ name: "caddy", status: "Running", is_ready: "Ready", has_ready_probe: true, exit_code: 0 }] }));
  try {
    assert.deepEqual(await probe(socket), { kind: "processes", processes: [{ name: "caddy", status: "Running", ready: true, exitCode: 0 }] });
  } finally {
    server.close();
  }
});

test("a socket that answers something else is no answer", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const socket = join(await scratch(), "pc.sock");
  const server = await serve(socket, "<html>");
  try {
    assert.deepEqual(await probe(socket), { kind: "no-answer" });
  } finally {
    server.close();
  }
});

test("a reply cut before its end, or endless, is no answer instead of waiting forever", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  for (const endless of [false, true]) {
    const socket = join(await scratch(), "pc.sock");
    const server = createServer((_req, res) => {
      res.write('{"data":[');
      if (!endless) return void setTimeout(() => res.destroy(), 20);
      const more = () => {
        while (!res.destroyed && res.write(" ".repeat(64 * 1024)));
      };
      res.on("drain", more);
      more();
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      assert.deepEqual(await probe(socket), { kind: "no-answer" });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
});
