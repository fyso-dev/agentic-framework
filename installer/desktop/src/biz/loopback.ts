// The one-shot loopback redirect listener of a native sign-in (RFC 8252 §7.3). Shared: the
// desktop app's Biz sign-in (oauth.ts) and panel hand-off (../main/panel-windows.ts) use it, and
// the Herdr shell's session helper (installer/herdr/mods/fyso/session.mjs) runs this same file.
// Keep it dependency-free: Node built-ins and type-only imports, nothing else.
import { createServer } from "node:http";

/** Why a loopback sign-in did not bring back a code. */
export type LoopbackFailure = "timeout" | "denied" | "invalid_callback" | "cancelled";

export type Callback = { readonly kind: "code"; readonly code: string } | { readonly kind: "failed"; readonly reason: LoopbackFailure };

export type Loopback = {
  readonly redirectUri: string;
  /** Settles once: the first GET /callback, the timeout, or cancel. The listener is closed by then. */
  readonly result: Promise<Callback>;
  readonly cancel: () => void;
};

/**
 * A listener on 127.0.0.1 at an ephemeral port that accepts exactly one GET /callback, checks
 * its `state`, answers with a short page and closes. Anything else gets 404 and changes nothing.
 */
export function loopback(options: {
  /** The state to accept; a function when it is known only after the listener has its address. */
  state: string | (() => string | null);
  timeoutMs: number;
  page: (ok: boolean) => string;
  /**
   * After a code arrives, where to send the browser next instead of the page (a redirect), or
   * null for the page. The code is delivered either way; a failure here only shows the page.
   */
  next?: () => Promise<string | null>;
}): Promise<Loopback> {
  return new Promise((resolve, reject) => {
    let settle!: (value: Callback) => void;
    const result = new Promise<Callback>((r) => (settle = r));
    let done = false;
    let accepted = false;
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (accepted || req.method !== "GET" || url.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain", Connection: "close" });
        res.end("Not found");
        return;
      }
      accepted = true; // exactly one callback, even if a second arrives before this one is answered
      const q = url.searchParams;
      const code = q.get("code");
      const outcome: Callback =
        q.get("state") !== (typeof options.state === "function" ? options.state() : options.state) || !q.get("state")
          ? { kind: "failed", reason: "invalid_callback" }
          : q.get("error")
            ? { kind: "failed", reason: "denied" }
            : code && code.length < 2000
              ? { kind: "code", code }
              : { kind: "failed", reason: "invalid_callback" };
      const answer = async () => {
        const next = outcome.kind === "code" && options.next ? await options.next().catch(() => null) : null;
        if (next) {
          res.writeHead(302, { Location: next, "Cache-Control": "no-store", Connection: "close", "Content-Length": 0 });
          return res.end(() => finish(outcome));
        }
        const page = options.page(outcome.kind === "code");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", Connection: "close", "Content-Length": Buffer.byteLength(page) });
        res.end(page, () => finish(outcome));
      };
      void answer();
    });
    const timer = setTimeout(() => finish({ kind: "failed", reason: "timeout" }), options.timeoutMs);
    function finish(outcome: Callback): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      settle(outcome);
    }
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ redirectUri: `http://127.0.0.1:${port}/callback`, result, cancel: () => finish({ kind: "failed", reason: "cancelled" }) });
    });
  });
}
