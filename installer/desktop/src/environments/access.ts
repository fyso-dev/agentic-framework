// Whether a running Fyso Business environment still has its access, as fyso-ext-biz tells it:
// GET /access on the extension's panel socket (D79; authenticated loopback on native Windows),
// which asks Biz with the environment's own connection. The app holds no Biz token and never calls Biz itself.
import { askSocket } from "./probe.ts";
import { askExtension } from "./windows-native.ts";
import { askSocketsInWsl } from "./wsl.ts";

/**
 * What the extension answered. `unknown`: no answer the app understands (the extension is not
 * up yet, or is too old to have the route); nothing is said about access then.
 */
export type Access = "connected" | "no-access" | "revoked" | "unreachable" | "not-connected" | "unknown";

const VERDICTS: Readonly<Record<string, Access>> = {
  connected: "connected",
  no_access: "no-access",
  revoked: "revoked",
  unreachable: "unreachable",
  not_connected: "not-connected",
};

/** Map the extension's reply; only its closed set of answers counts, anything else is unknown. */
export function parseAccess(body: unknown): Access {
  const value = typeof body === "object" && body !== null ? (body as { access?: unknown }).access : undefined;
  return (typeof value === "string" && Object.hasOwn(VERDICTS, value) && VERDICTS[value]) || "unknown";
}

/** Same name as the framework gives the extension (D79): /tmp/fyso-ext-<id>-<FYSO_HTTP_PORT>.sock. */
export function bizSocket(port: number): string {
  return `/tmp/fyso-ext-biz-${port}.sock`;
}

// The extension asks Biz (token renewal plus two MCP round trips, each bounded at 30 s there).
const TIMEOUT_MS = 20_000;

/**
 * `distribution`: the WSL distribution the environment runs in (Windows), where its socket is.
 * `folder`: the project, for one that runs natively on Windows, where the extension answers on
 * authenticated loopback instead of its socket.
 */
export async function checkAccess(socket: string, distribution?: string, folder?: string, platform: NodeJS.Platform = process.platform): Promise<Access> {
  const asked = distribution
    ? ((await askSocketsInWsl(distribution, [socket], "/access", TIMEOUT_MS))[0] ?? { kind: "absent" })
    : platform === "win32" && folder
      ? await askExtension(folder, "biz", "/access", TIMEOUT_MS)
      : await askSocket(socket, "/access", TIMEOUT_MS);
  return asked.kind === "json" ? parseAccess(asked.body) : "unknown";
}
