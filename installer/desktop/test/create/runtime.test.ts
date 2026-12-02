import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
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
    if (url.startsWith("https://api.github.com/")) return Response.json([{ tag_name: version, draft: false, prerelease: false }]);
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
