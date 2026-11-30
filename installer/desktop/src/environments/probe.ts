// Ask a stack's Unix sockets (Node's http, the same request the Swift app sends with curl):
// its process-compose socket for its processes, and fyso-ext-biz's panel socket for its access.
import { request } from "node:http";
import { stat } from "node:fs/promises";
import { parseProcesses, type Probe } from "./state.ts";

const TIMEOUT_MS = 2000;

export type Asked = { readonly kind: "absent" | "refused" | "no-answer" } | { readonly kind: "json"; readonly body: unknown };

/** GET `path` on a Unix socket and parse the JSON reply. Never throws. */
export async function askSocket(socket: string, path: string, timeoutMs = TIMEOUT_MS): Promise<Asked> {
  try {
    if (!(await stat(socket)).isSocket()) return { kind: "absent" };
  } catch {
    return { kind: "absent" };
  }
  return new Promise((resolve) => {
    const req = request({ socketPath: socket, path, timeout: timeoutMs }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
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

export async function probe(socket: string): Promise<Probe> {
  const asked = await askSocket(socket, "/processes");
  if (asked.kind !== "json") return asked;
  const processes = parseProcesses(asked.body);
  return processes === null ? { kind: "no-answer" } : { kind: "processes", processes };
}
