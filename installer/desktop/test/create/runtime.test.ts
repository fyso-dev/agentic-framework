import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { machine, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareRuntime } from "../../src/create/runtime.ts";
import type { RuntimeProgress } from "../../src/shared/api.ts";

test("reports ZIP download bytes and rejects a corrupt archive before extraction", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fyso-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const platform = ({ darwin: "macos", linux: "linux", win32: "windows" } as Record<string, string>)[process.platform];
  const arch = /^(arm64|aarch64)$/i.test(process.env.PROCESSOR_ARCHITEW6432 ?? machine()) ? "arm64" : "x64";
  const revision = "a".repeat(40);
  const version = "fyso-runtime-" + revision.slice(0, 12);
  const base = `https://github.com/fyso-dev/agentic-framework/releases/download/${version}`;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("runtime-manifest.json")) {
      return Response.json({
        schemaVersion: 1, version, frameworkRevision: revision,
        assets: [{ platform, architecture: arch, url: `${base}/fyso-runtime-${platform}-${arch}.zip`, sha256: "b".repeat(64) }],
      });
    }
    return new Response("corrupt", { headers: { "content-length": "7" } });
  });
  const progress: RuntimeProgress[] = [];
  await assert.rejects(prepareRuntime(directory, "unused", new AbortController().signal, event => progress.push(event)), /SHA-256 mismatch/);
  assert.ok(progress.some(event => event.kind === "downloading" && event.received === 7 && event.total === 7));
  assert.equal(progress.at(-1)?.kind, "verifying");
  assert.deepEqual(await readdir(join(directory, "runtimes")), []);
});

test("a preview rejects a replaced release without contacting the current runtime channel", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fyso-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tag = "preview-windows";
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return Response.json({ schemaVersion: 1, version: tag, frameworkRevision: "b".repeat(40), assets: [] });
  });
  await assert.rejects(prepareRuntime(directory, "unused", new AbortController().signal, () => {}, {
    tag, revision: "a".repeat(40),
  }), /Unsupported Fyso runtime manifest/);
  assert.deepEqual(requests, [`https://github.com/fyso-dev/agentic-framework/releases/download/${tag}/runtime-manifest.json`]);
  assert.deepEqual(await readdir(join(directory, "runtimes")), []);
});

const nativePlatform = ({ darwin: "macos", linux: "linux", win32: "windows" } as Record<string, string>)[process.platform]!;
const nativeArch = /^(arm64|aarch64)$/i.test(process.env.PROCESSOR_ARCHITEW6432 ?? machine()) ? "arm64" : "x64";

test("a canary build reads its own commit's versioned manifest, even after fyso-runtime-canary moved on", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fyso-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const revision = "c".repeat(40);
  const version = "fyso-runtime-" + revision.slice(0, 12);
  const base = `https://github.com/fyso-dev/agentic-framework/releases/download/${version}`;
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    if (url.includes("/fyso-runtime-canary/")) {
      // The channel already names a newer commit: a pinned build must not depend on it.
      return Response.json({ schemaVersion: 1, version: "fyso-runtime-" + "e".repeat(12), frameworkRevision: "e".repeat(40), assets: [] });
    }
    if (url === `${base}/runtime-manifest.json`) {
      return Response.json({
        schemaVersion: 1, version, frameworkRevision: revision,
        assets: [{ platform: nativePlatform, architecture: nativeArch, url: `${base}/fyso-runtime-${nativePlatform}-${nativeArch}.zip`, sha256: "b".repeat(64) }],
      });
    }
    return new Response("corrupt");
  });
  await assert.rejects(prepareRuntime(directory, "unused", new AbortController().signal, () => {}, undefined,
    { tag: "fyso-runtime-canary", revision }), /SHA-256 mismatch/);
  assert.deepEqual(requests, [
    `${base}/runtime-manifest.json`,
    `${base}/fyso-runtime-${nativePlatform}-${nativeArch}.zip`,
  ]);
});

test("a canary build refuses a versioned manifest of another full commit and never falls back to stable's", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fyso-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // A bundle of another revision is already here: it must not be used either.
  await mkdir(join(directory, "runtimes", `fyso-runtime-${"d".repeat(12)}-${nativePlatform}-${nativeArch}`), { recursive: true });
  await writeFile(join(directory, "runtimes", `fyso-runtime-${"d".repeat(12)}-${nativePlatform}-${nativeArch}`, "runtime.json"), "{}");
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    // Same 12-character tag, a different full SHA: only the full commit counts.
    return Response.json({ schemaVersion: 1, version: "fyso-runtime-" + "c".repeat(12), frameworkRevision: "c".repeat(39) + "d", assets: [] });
  });
  await assert.rejects(prepareRuntime(directory, "unused", new AbortController().signal, () => {}, undefined,
    { tag: "fyso-runtime-canary", revision: "c".repeat(40) }), /Unsupported Fyso runtime manifest/);
  assert.deepEqual(requests, [`https://github.com/fyso-dev/agentic-framework/releases/download/fyso-runtime-${"c".repeat(12)}/runtime-manifest.json`]);
});

test("offline, a canary build uses a cached bundle only when it is its own commit's", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fyso-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const revision = "c".repeat(40);
  const own = join(directory, "runtimes", `fyso-runtime-${revision.slice(0, 12)}-${nativePlatform}-${nativeArch}`);
  await mkdir(own, { recursive: true });
  await writeFile(join(own, "runtime.json"), "{}");
  t.mock.method(globalThis, "fetch", async () => new Response("down", { status: 503 }));
  t.mock.method(console, "warn", () => {});
  assert.equal(await prepareRuntime(directory, "unused", new AbortController().signal, () => {}, undefined,
    { tag: "fyso-runtime-canary", revision }), own);
});

test("a full disk (ENOSPC) while writing the archive leaves no stage folder or partial archive (#239)", async t => {
  const directory = await mkdtemp(join(tmpdir(), "fyso-runtime-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const platform = ({ darwin: "macos", linux: "linux", win32: "windows" } as Record<string, string>)[process.platform];
  const arch = /^(arm64|aarch64)$/i.test(process.env.PROCESSOR_ARCHITEW6432 ?? machine()) ? "arm64" : "x64";
  const revision = "a".repeat(40);
  const version = "fyso-runtime-" + revision.slice(0, 12);
  const base = `https://github.com/fyso-dev/agentic-framework/releases/download/${version}`;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("runtime-manifest.json")) {
      return Response.json({
        schemaVersion: 1, version, frameworkRevision: revision,
        assets: [{ platform, architecture: arch, url: `${base}/fyso-runtime-${platform}-${arch}.zip`, sha256: "b".repeat(64) }],
      });
    }
    return new Response("x".repeat(64 * 1024));
  });
  const written: string[] = [];
  // A real file stream whose first write lands on disk and then fails as a full disk does.
  const writeStream = ((path: string, options: Parameters<typeof createWriteStream>[1]) => {
    const stream = createWriteStream(path, options);
    written.push(path);
    const write = stream._write.bind(stream);
    stream._write = (chunk, encoding, callback) => write(chunk, encoding, () =>
      callback(Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" })));
    return stream;
  }) as typeof createWriteStream;
  await assert.rejects(
    prepareRuntime(directory, "unused", new AbortController().signal, () => {}, undefined, undefined, { writeStream }),
    (error: NodeJS.ErrnoException) => error.code === "ENOSPC",
  );
  assert.equal(written.length, 1, "the archive was being written");
  assert.deepEqual(await readdir(join(directory, "runtimes")), [], "no stage-* folder and no partial archive");
});
