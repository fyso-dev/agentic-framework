import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { machine } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { RuntimeProgress } from "../shared/api.ts";

const repository = "fyso-dev/agentic-framework";
const downloadBase = `https://github.com/${repository}/releases/download`;
/**
 * The release whose runtime-manifest.json names the runtime bundle. Stable reads
 * fyso-runtime-current. With `revision` (canary, D114) the versioned release of that framework
 * commit is read directly and its manifest must name the full SHA, with no fallback to another one.
 */
export type RuntimeChannel = { readonly tag: string; readonly revision?: string };
export const STABLE_RUNTIME: RuntimeChannel = { tag: "fyso-runtime-current" };
// Keep the first verified bundle reachable while the channel manifest is being replaced.
const bootstrapTag = "fyso-runtime-ff890e684136";
const tagPattern = /^fyso-runtime-[a-f0-9]{12}$/;
const exec = promisify(execFile);

type Asset = { platform: string; architecture: string; url: string; sha256: string };
export type RuntimePreview = { tag: string; revision: string };
type Manifest = { schemaVersion: number; version: string; frameworkRevision: string; assets: Asset[] };

/** The newest bundle already here; with `version`, only that one. */
async function cachedBundle(directory: string, suffix: string, version?: string): Promise<string | null> {
  const entries = await readdir(directory, { withFileTypes: true });
  const candidates = await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.endsWith(suffix)
    && tagPattern.test(entry.name.slice(0, -suffix.length)) && (!version || entry.name === version + suffix)).map(async entry => {
    const folder = join(directory, entry.name);
    try {
      return { folder, time: (await stat(join(folder, "runtime.json"))).mtimeMs };
    } catch {
      return null;
    }
  }));
  return candidates.filter(candidate => candidate !== null).sort((a, b) => b.time - a.time)[0]?.folder ?? null;
}

/**
 * `rolling`: a channel's manifest, which names a versioned release; otherwise the manifest of
 * that release itself. `revision`: the framework commit it must be built from. `preview`: a
 * pull request's release, whose version is its own tag.
 */
async function readManifest(tag: string, signal: AbortSignal, expect: { revision?: string; rolling?: boolean; preview?: boolean } = {}): Promise<Manifest> {
  const metadata = await fetch(`${downloadBase}/${tag}/runtime-manifest.json`, { signal });
  if (!metadata.ok) throw new Error(`Runtime manifest HTTP ${metadata.status}`);
  const manifest = await metadata.json() as Manifest;
  if (manifest.schemaVersion !== 1 || (expect.revision !== undefined && manifest.frameworkRevision !== expect.revision) ||
    (!expect.preview && !tagPattern.test(manifest.version)) ||
    (!expect.rolling && manifest.version !== tag) ||
    !/^[a-f0-9]{40}$/.test(manifest.frameworkRevision) || !Array.isArray(manifest.assets)) {
    throw new Error("Unsupported Fyso runtime manifest");
  }
  return manifest;
}

export async function prepareRuntime(
  dataDir: string, helper: string, signal: AbortSignal, progress: (event: RuntimeProgress) => void, preview?: RuntimePreview,
  channel: RuntimeChannel = STABLE_RUNTIME,
  /** Tests make the archive's write fail (a full disk, #239); the real stream otherwise. */
  io: { readonly writeStream?: typeof createWriteStream } = {},
): Promise<string | null> {
  const platform = ({ darwin: "macos", linux: "linux", win32: "windows" } as Record<string, string>)[process.platform];
  const native = process.env.PROCESSOR_ARCHITEW6432 ?? machine();
  const arch = ({ x64: "x64", amd64: "x64", x86_64: "x64", aarch64: "arm64", arm64: "arm64" } as Record<string, string>)[native.toLowerCase()];
  if (!platform || !arch) {
    if (preview) throw new Error("Unsupported preview runtime target");
    return null;
  }

  const directory = join(dataDir, "runtimes");
  const suffix = `-${platform}-${arch}`;
  await mkdir(directory, { recursive: true });
  if (channel.revision !== undefined && !/^[a-f0-9]{40}$/.test(channel.revision)) throw new Error("Invalid runtime channel revision");
  const pinned = channel.revision === undefined ? undefined : `fyso-runtime-${channel.revision.slice(0, 12)}`;
  const cached = preview ? null : await cachedBundle(directory, suffix, pinned);
  progress({ kind: "checking" });
  let manifest: Manifest | null = null;
  if (preview) {
    if (!/^preview-[a-z0-9][a-z0-9-]{0,62}$/.test(preview.tag) || !/^[a-f0-9]{40}$/.test(preview.revision)) {
      throw new Error("Invalid packaged preview metadata");
    }
    manifest = await readManifest(preview.tag, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), { revision: preview.revision, preview: true });
  } else try {
    // A pinned channel reads the versioned release of its own commit, not the moving channel
    // manifest, so a later canary publication never strands this build (D114).
    manifest = pinned
      ? await readManifest(pinned, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), { revision: channel.revision! })
      : await readManifest(channel.tag, AbortSignal.any([signal, AbortSignal.timeout(12_000)]), { rolling: true });
  } catch (error) {
    signal.throwIfAborted();
    // A pinned channel never falls back to a bundle of another framework revision.
    if (pinned && !cached) throw error;
    console.warn("Fyso runtime discovery:", error);
  }
  if (!manifest && !cached && !pinned) manifest = await readManifest(bootstrapTag, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
  if (!manifest) {
    if (cached) progress({ kind: "cached" });
    return cached;
  }

  const name = `fyso-runtime-${platform}-${arch}.zip`;
  const asset = manifest.assets.find(item => item.platform === platform && item.architecture === arch);
  if (!asset) {
    if (preview) throw new Error("This preview release has no runtime for this architecture");
    return cached;
  }
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || asset.url !== `${downloadBase}/${manifest.version}/${name}`) {
    throw new Error("Invalid Fyso runtime asset");
  }
  const destination = join(directory, manifest.version + (preview ? `-${preview.revision.slice(0, 12)}-${asset.sha256.slice(0, 12)}` : "") + suffix);
  const runtimeExists = () => stat(join(destination, "runtime.json")).then(file => file.isFile(), () => false);
  if (await runtimeExists()) {
    progress({ kind: "cached" });
    return destination;
  }

  const stage = await mkdtemp(join(directory, "stage-"));
  try {
    const archive = join(stage, name);
    const response = await fetch(asset.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20 * 60_000)]) });
    if (!response.ok || !response.body) throw new Error(`Runtime download HTTP ${response.status}`);
    const length = Number(response.headers.get("content-length"));
    const total = length > 0 ? length : null;
    let received = 0;
    let lastUpdate = 0;
    const hash = createHash("sha256");
    progress({ kind: "downloading", received, total });
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        received += chunk.length;
        const now = Date.now();
        if (now - lastUpdate >= 200) {
          lastUpdate = now;
          progress({ kind: "downloading", received, total });
        }
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
      meter, (io.writeStream ?? createWriteStream)(archive, { flags: "wx" }), { signal });
    progress({ kind: "verifying" });
    if (hash.digest("hex") !== asset.sha256) throw new Error("Fyso runtime SHA-256 mismatch");

    progress({ kind: "extracting" });
    const payload = join(stage, "payload");
    await mkdir(payload);
    if (process.platform === "win32") {
      const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
      await exec(tar, ["-xf", archive, "-C", payload], { signal, windowsHide: true });
    } else {
      await exec("python3", [helper, "extract", archive, payload], { signal });
    }
    const runtime = JSON.parse((await readFile(join(payload, "runtime.json"), "utf8")).replace(/^\uFEFF/, ""));
    if (runtime.schemaVersion !== 1 || runtime.platform !== platform || runtime.architecture !== arch ||
        runtime.frameworkRevision !== manifest.frameworkRevision ||
        (preview && runtime.framework?.version !== preview.revision)) throw new Error("Fyso runtime metadata mismatch");
    signal.throwIfAborted();
    await rename(payload, destination).catch(async (error: unknown) => {
      if (!(await runtimeExists())) throw error;
    });
    return destination;
  } finally {
    // The stage holds the partial archive and payload; a failure (ENOSPC included) leaves none.
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
