// A pinned file downloaded once, resumed after an interruption, and used only when its SHA-256
// matches the pin. The caller passes the fetch (Electron's net.fetch in the app, which follows
// the system proxy; Node's fetch in tests and drivers).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** One file of an official release: where it is (in order of preference), its size and checksum. */
export type Pinned = {
  readonly urls: readonly string[];
  readonly bytes: number;
  readonly sha256: string;
};

export type Fetch = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export type DownloadFailure = "network" | "not-found" | "checksum";

export class DownloadError extends Error {
  readonly reason: DownloadFailure;
  constructor(reason: DownloadFailure, message: string) {
    super(message);
    this.reason = reason;
  }
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function size(file: string): Promise<number> {
  return stat(file).then((s) => s.size, () => 0);
}

/**
 * `pinned` at `dest`, verified. A finished, matching file is reused; a partial `dest.part` is
 * continued with a Range request when the server allows it. A file that does not match is
 * deleted, so the next attempt starts clean.
 */
export async function download(
  pinned: Pinned,
  dest: string,
  fetch: Fetch,
  onProgress: (done: number, total: number) => void = () => {},
  signal?: AbortSignal,
): Promise<void> {
  if ((await size(dest)) === pinned.bytes && (await sha256File(dest)) === pinned.sha256) return;
  await rm(dest, { force: true });
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let notFound = 0;
  let lastError: unknown = null;
  for (const url of pinned.urls) {
    let have = await size(part);
    if (have > pinned.bytes) {
      await rm(part, { force: true });
      have = 0;
    }
    let response: Response;
    try {
      response = await fetch(url, { headers: have > 0 && have < pinned.bytes ? { Range: `bytes=${have}-` } : {}, ...(signal ? { signal } : {}) });
    } catch (error) {
      lastError = error;
      continue;
    }
    if (response.status === 404 || response.status === 410) {
      notFound++;
      await response.body?.cancel();
      continue;
    }
    if (have === pinned.bytes && response.status === 416) {
      // Already complete: verified below.
    } else if (response.status !== 200 && response.status !== 206) {
      lastError = new Error(`HTTP ${response.status} from ${url}`);
      await response.body?.cancel();
      continue;
    } else {
      // 200: the server sent the whole file, whatever was asked.
      if (response.status === 200) have = 0;
      const handle = await open(part, have > 0 ? "a" : "w");
      try {
        onProgress(have, pinned.bytes);
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          await handle.write(chunk);
          have += chunk.byteLength;
          onProgress(have, pinned.bytes);
        }
      } catch (error) {
        lastError = error;
        continue;
      } finally {
        await handle.close();
      }
    }
    if ((await size(part)) !== pinned.bytes || (await sha256File(part)) !== pinned.sha256) {
      await rm(part, { force: true });
      throw new DownloadError("checksum", `the file from ${url} does not match its published checksum`);
    }
    await rename(part, dest);
    return;
  }
  if (notFound === pinned.urls.length) throw new DownloadError("not-found", "the pinned file is no longer published at any known address");
  throw new DownloadError("network", lastError instanceof Error ? lastError.message : String(lastError));
}
