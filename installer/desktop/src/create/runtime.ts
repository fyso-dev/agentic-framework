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
const releases = `https://api.github.com/repos/${repository}/releases`;
const downloadBase = `https://github.com/${repository}/releases/download`;
// The first verified public release also works when GitHub rate-limits the listing API.
const bootstrapTag = "fyso-runtime-ff890e684136";
const tagPattern = /^fyso-runtime-[a-f0-9]{12}$/;
const exec = promisify(execFile);

type Asset = { platform: string; architecture: string; url: string; sha256: string };
type Release = { tag_name: string; draft: boolean; prerelease: boolean };
type Manifest = { schemaVersion: number; version: string; frameworkRevision: string; assets: Asset[] };

async function cachedBundle(directory: string, suffix: string): Promise<string | null> {
  const entries = await readdir(directory, { withFileTypes: true });
  const candidates = await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.endsWith(suffix)
    && tagPattern.test(entry.name.slice(0, -suffix.length))).map(async entry => {
    const folder = join(directory, entry.name);
    try {
      return { folder, time: (await stat(join(folder, "runtime.json"))).mtimeMs };
    } catch {
      return null;
    }
  }));
  return candidates.filter(candidate => candidate !== null).sort((a, b) => b.time - a.time)[0]?.folder ?? null;
}

async function latestManifest(signal: AbortSignal): Promise<Manifest | null> {
  for (let page = 1; ; page += 1) {
    const response = await fetch(`${releases}?per_page=30&page=${page}`, { signal });
    if (!response.ok) throw new Error(`Runtime releases HTTP ${response.status}`);
    const list = await response.json() as Release[];
    const release = list.find(item => !item.draft && !item.prerelease && tagPattern.test(item.tag_name));
    if (!release) {
      if (list.length < 30) return null;
      continue;
    }
    return readManifest(release.tag_name, signal);
  }
}

async function readManifest(tag: string, signal: AbortSignal): Promise<Manifest> {
  const metadata = await fetch(`${downloadBase}/${tag}/runtime-manifest.json`, { signal });
  if (!metadata.ok) throw new Error(`Runtime manifest HTTP ${metadata.status}`);
  const manifest = await metadata.json() as Manifest;
  if (manifest.schemaVersion !== 1 || manifest.version !== tag ||
    !/^[a-f0-9]{40}$/.test(manifest.frameworkRevision) || !Array.isArray(manifest.assets)) {
    throw new Error("Unsupported Fyso runtime manifest");
  }
  return manifest;
}

export async function prepareRuntime(
  dataDir: string, helper: string, signal: AbortSignal, progress: (event: RuntimeProgress) => void,
): Promise<string | null> {
  const platform = ({ darwin: "macos", linux: "linux", win32: "windows" } as Record<string, string>)[process.platform];
  const native = process.env.PROCESSOR_ARCHITEW6432 ?? machine();
  const arch = ({ x64: "x64", amd64: "x64", x86_64: "x64", aarch64: "arm64", arm64: "arm64" } as Record<string, string>)[native.toLowerCase()];
  if (!platform || !arch) return null;

  const directory = join(dataDir, "runtimes");
  const suffix = `-${platform}-${arch}`;
  await mkdir(directory, { recursive: true });
  const cached = await cachedBundle(directory, suffix);
  progress({ kind: "checking" });
  let manifest: Manifest | null = null;
  try {
    manifest = await latestManifest(AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
  } catch (error) {
    signal.throwIfAborted();
    console.warn("Fyso runtime discovery:", error);
  }
  if (!manifest && !cached) manifest = await readManifest(bootstrapTag, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
  if (!manifest) {
    if (cached) progress({ kind: "cached" });
    return cached;
  }

  const name = `fyso-runtime-${platform}-${arch}.zip`;
  const asset = manifest.assets.find(item => item.platform === platform && item.architecture === arch);
  if (!asset) return cached;
  if (!/^[a-f0-9]{64}$/.test(asset.sha256) || asset.url !== `${downloadBase}/${manifest.version}/${name}`) {
    throw new Error("Invalid Fyso runtime asset");
  }
  const destination = join(directory, manifest.version + suffix);
  if (await stat(join(destination, "runtime.json")).then(file => file.isFile(), () => false)) {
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
      meter, createWriteStream(archive, { flags: "wx" }), { signal });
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
        runtime.frameworkRevision !== manifest.frameworkRevision) throw new Error("Fyso runtime metadata mismatch");
    signal.throwIfAborted();
    await rename(payload, destination);
    return destination;
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
