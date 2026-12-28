import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { parseReading, readNotices } from "../../src/notices/reading.ts";
import { scratch } from "../registry/helpers.ts";

const HILO = "0f8fad5b-d9cb-469f-a165-70867728950e";
const aviso = (more: Record<string, unknown> = {}) => ({ clave: "k", marca: "m", tipo: "consulta", hilo: HILO, titulo: "Precio", persona: "Bruno", cuantos: 1, ...more });
const body = (avisos: unknown, more: Record<string, unknown> = {}) => ({ disponible: true, yo: "ana", pendientes: 2, avisos, ...more });
const one = (more: Record<string, unknown>) => parseReading(body([aviso(more)]))!.notices[0];

test("a reading in the extension's shape", () => {
  assert.deepEqual(parseReading(body([aviso()])), {
    person: "ana", pending: 2, notices: [{ key: "k", mark: "m", type: "consulta", thread: HILO, title: "Precio", person: "Bruno", count: 1 }],
  });
  assert.deepEqual(parseReading({ disponible: false, yo: null, pendientes: 0, avisos: [] }), { person: null, pending: 0, notices: [] });
});

test("a shape the app does not know says nothing", () => {
  for (const value of [null, 3, "x", [], {}, { disponible: "yes" }, body(null), body({}), body([], { yo: null }), body([], { yo: "" }), body([], { pendientes: -1 }), body([], { pendientes: 1.5 }), body([], { pendientes: "2" })]) {
    assert.equal(parseReading(value), null, JSON.stringify(value));
  }
});

test("a notice that cannot be told apart is dropped, and the others stay", () => {
  const bad = [null, 3, {}, aviso({ clave: "" }), aviso({ marca: 7 }), aviso({ clave: "x".repeat(201) }), aviso({ clave: "a\nb" })];
  assert.deepEqual(parseReading(body([...bad, aviso()]))!.notices.map((n) => n.key), ["k"]);
});

test("only a UUID names a thread", () => {
  for (const hilo of [null, undefined, 3, "", "../x", `${HILO}&a=b`, `${HILO}\n`, "'); alert(1); ('"]) assert.equal(one({ hilo })!.thread, null, String(hilo));
});

test("what other people wrote becomes short plain text", () => {
  assert.equal(one({ titulo: "a\u0000b\r\n\tc\u202Ed\u2066  e" })!.title, "a b c d e");
  assert.equal(one({ persona: " \u0007 " })!.person, null);
  assert.equal(one({ persona: 3 })!.person, null);
  const long = one({ titulo: "👩‍🚀".repeat(5000) })!.title;
  assert.equal([...long].length, 120);
  assert.ok(long.isWellFormed() && long.endsWith("…"));
  assert.ok(one({ titulo: "\ud83d" })!.title.isWellFormed());
});

test("numbers and the list are bounded", () => {
  assert.equal(parseReading(body([], { pendientes: 1e9 }))!.pending, 9999);
  assert.deepEqual([0, 1e9, "3", null].map((cuantos) => one({ cuantos })!.count), [1, 9999, 1, 1]);
  assert.equal(parseReading(body(Array.from({ length: 1000 }, (_, i) => aviso({ clave: `k${i}` }))))!.notices.length, 200);
});

test("asked over a real socket; an extension without the route is no reading", { skip: process.platform === "win32" && "a Unix socket of this machine; on Windows the sockets are inside WSL (wsl.test.ts)" }, async () => {
  const socket = join(await scratch(), "biz.sock");
  let status = 200;
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body([aviso()])));
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    assert.equal((await readNotices(socket))?.notices.length, 1);
    status = 404;
    assert.equal(await readNotices(socket), null);
    assert.deepEqual(asked, Array(2).fill("GET /colaboracion/avisos"));
  } finally {
    server.close();
  }
});
