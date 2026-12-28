// Ask a stack's Unix sockets (Node's http, the same request the Swift app sends with curl):
// its process-compose socket for its processes, and fyso-ext-biz's panel socket for its access.
import { request, type RequestOptions } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseProcesses, type Probe } from "./state.ts";
import { askSocketsInWsl, type Place } from "./wsl.ts";

const TIMEOUT_MS = 2000;
/** No reply the app asks for comes near this; more than it is no answer. */
const MAX_REPLY = 4 * 1024 * 1024;

export type Asked = { readonly kind: "absent" | "refused" | "no-answer" } | { readonly kind: "json"; readonly body: unknown };

/** GET `path` on a Unix socket and parse the JSON reply. Never throws. */
export async function askSocket(socket: string, path: string, timeoutMs = TIMEOUT_MS): Promise<Asked> {
  try {
    if (!(await stat(socket)).isSocket()) return { kind: "absent" };
  } catch {
    return { kind: "absent" };
  }
  return ask({ socketPath: socket, path, timeout: timeoutMs });
}

function ask(options: RequestOptions): Promise<Asked> {
  return new Promise((resolve) => {
    const req = request(options, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > MAX_REPLY) res.destroy();
      });
      // Cut before its end (the process stopped, or too long): "end" never comes. Harmless after it.
      res.on("close", () => resolve({ kind: "no-answer" }));
      res.on("end", () => {
        try {
          resolve(res.statusCode === 200 ? { kind: "json", body: JSON.parse(body) } : { kind: "no-answer" });
        } catch {
          resolve({ kind: "no-answer" });
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ECONNREFUSED" || error.code === "ENOENT" ? { kind: "refused" } : { kind: "no-answer" }),
    );
    req.end();
  });
}

/**
 * GET `path` on an extension's private API of a project running natively on Windows: the
 * authenticated loopback address and token its supervisor gave it (windows-stack.cjs writes them
 * to endpoints.json while the stack runs). Never throws.
 */
export async function askWindowsExtension(folder: string, id: string, path: string, timeoutMs = TIMEOUT_MS): Promise<Asked> {
  let api: { port?: unknown; token?: unknown } | undefined;
  try {
    const endpoints = JSON.parse(await readFile(join(folder, ".data", "windows-supervisor", "endpoints.json"), "utf8")) as { extensions?: Record<string, typeof api> };
    api = endpoints.extensions?.[id];
  } catch {
    return { kind: "absent" };
  }
  const port = api?.port, token = api?.token;
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535 || typeof token !== "string" || !token) return { kind: "absent" };
  return ask({ host: "127.0.0.1", port: port as number, path, timeout: timeoutMs, headers: { "X-Fyso-Ext-Token": token } });
}

/** What a process-compose socket's answer says about the stack. */
export function toProbe(asked: Asked): Probe {
  if (asked.kind !== "json") return asked;
  const processes = parseProcesses(asked.body);
  return processes === null ? { kind: "no-answer" } : { kind: "processes", processes };
}

export async function probe(socket: string): Promise<Probe> {
  return toProbe(await askSocket(socket, "/processes"));
}

/** Ask a socket of an environment's host: this machine, or its WSL distribution. */
export async function probeAt(place: Place, socket: string): Promise<Probe> {
  if (!place.distribution && process.platform === "win32") return probeWindows(place.folder);
  if (!place.distribution) return probe(socket);
  const [asked] = await askSocketsInWsl(place.distribution, [socket], "/processes", TIMEOUT_MS);
  return toProbe(asked ?? { kind: "absent" });
}

/** Use the same authenticated loopback endpoint as the project's Windows supervisor CLI. */
export async function probeWindows(folder: string): Promise<Probe> {
  const state = join(folder, ".data", "windows-supervisor");
  const port = Number((await readFile(join(state, "port"), "utf8").catch(() => "")).trim());
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return { kind: "absent" };
  const token = (await readFile(join(state, "token"), "utf8").catch(() => "")).trim();
  if (!/^[a-f0-9]{32}$/.test(token)) return { kind: "no-answer" };
  return toProbe(await ask({ host: "127.0.0.1", port, path: "/processes", timeout: TIMEOUT_MS, headers: { "X-PC-Token-Key": token } }));
}
