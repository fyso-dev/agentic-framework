import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { bizSocket, checkAccess, parseAccess } from "../../src/environments/access.ts";
import { scratch } from "../registry/helpers.ts";

test("only the extension's own answers count; anything else is unknown", () => {
  assert.equal(parseAccess({ access: "connected", checkedAt: "2026-11-29T00:00:00Z" }), "connected");
  assert.equal(parseAccess({ access: "no_access" }), "no-access");
  assert.equal(parseAccess({ access: "revoked" }), "revoked");
  assert.equal(parseAccess({ access: "unreachable", error: "connection_failed" }), "unreachable");
  assert.equal(parseAccess({ access: "not_connected" }), "not-connected");
  for (const body of [{ access: "frozen" }, { access: "constructor" }, { error: "not_found" }, null, "revoked", []]) assert.equal(parseAccess(body), "unknown");
});

test("the extension's socket follows the framework's name for its port", () => {
  assert.equal(bizSocket(10420), "/tmp/fyso-ext-biz-10420.sock");
});

test("asked over a real socket: the answer, an older extension's 404, and no socket at all", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const dir = await scratch();
  const socket = join(dir, "biz.sock");
  let reply: { status: number; body: string } = { status: 200, body: JSON.stringify({ access: "revoked", checkedAt: "x" }) };
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(`${req.method} ${req.url}`);
    res.writeHead(reply.status, { "Content-Type": "application/json" }).end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    assert.equal(await checkAccess(socket), "revoked");
    assert.deepEqual(paths, ["GET /access"]);
    reply = { status: 404, body: JSON.stringify({ error: "not_found" }) };
    assert.equal(await checkAccess(socket), "unknown");
  } finally {
    server.close();
  }
  assert.equal(await checkAccess(join(dir, "none.sock")), "unknown");
});
