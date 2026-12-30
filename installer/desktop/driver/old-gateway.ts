// The panel's sign-in in real Electron against each kind of gateway (src/environments/panel-sign-in.ts):
// one from before D115, which has no /.well-known/fyso-auth and redirects it to the web login, a
// current local one, a managed one, one that answers an error and one that is not there. Electron's
// own requests treat redirects differently from any other client's. Runs as Electron's main
// process with a throwaway profile, as driver/reload-cache.ts:
//
//   data=$(mktemp -d)
//   FYSO_OLD_GATEWAY_DATA="$data" node_modules/electron/dist/electron driver/old-gateway.ts   (on Linux: xvfb-run -a …)
//   rc=$?; rm -rf "$data"; exit $rc
//
// Prints the evidence as JSON and exits 1 when a check fails.
import { app, session } from "electron";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signInToPanel } from "../src/environments/panel-sign-in.ts";
import { signInRequests } from "../src/main/panel-requests.ts";

app.setPath("userData", process.env.FYSO_OLD_GATEWAY_DATA || mkdtempSync(join(tmpdir(), "fyso-old-gateway-")));

type Kind = "old" | "local" | "managed" | "broken";

/** A gateway with its panel and web login; a login gives the cookie both hosts share. */
async function gateway(kind: Kind) {
  const logins: string[] = [];
  const server = createServer((request, response) => {
    const port = (server.address() as AddressInfo).port;
    const domain = `${kind}-${port}.localhost`;
    const send = (status: number, headers: Record<string, string>, body = "") => {
      response.shouldKeepAlive = false;
      response.writeHead(status, headers);
      response.end(body);
    };
    const html = { "Content-Type": "text/html" };
    if (request.headers.host === `auth.${domain}:${port}`) {
      if (request.method !== "POST") return send(200, html, "<!doctype html><title>login</title>");
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        logins.push(body);
        send(200, { "Set-Cookie": `demo=1; Path=/; Domain=${domain}; HttpOnly` }, "{}");
      });
      return;
    }
    if (kind === "broken") return send(503, {});
    if (request.url === "/.well-known/fyso-auth" && kind !== "old") return send(200, { "Content-Type": "application/json" }, JSON.stringify({ version: 1, mode: kind }));
    if (request.headers.cookie?.includes("demo=1")) return send(200, html, "<!doctype html><title>panel</title>");
    send(302, { Location: `http://auth.${domain}:${port}/login?redirect_uri=x` });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { panelUrl: `http://panel.${kind}-${port}.localhost:${port}/`, logins, close: () => server.close() };
}

async function main() {
  const requests = signInRequests(session.fromPartition("old-gateway"));
  const signIn = (panelUrl: string) => signInToPanel(panelUrl, "admin", { ...requests, password: async () => ({ kind: "read", password: "example" }) });
  const out: Record<string, unknown> = {};
  for (const [kind, expected, logins] of [
    ["old", ["signed-in", "already"], 1],
    ["local", ["signed-in", "already"], 1],
    ["managed", ["managed", "managed"], 0],
    ["broken", ["unreachable", "unreachable"], 0],
  ] as const) {
    const site = await gateway(kind);
    const got = [await signIn(site.panelUrl), await signIn(site.panelUrl)];
    out[kind] = { got, logins: site.logins.length };
    site.close();
    assert.deepEqual(got, expected, kind);
    assert.equal(site.logins.length, logins, `${kind}: password logins`);
    if (kind === "old") assert.equal(out.stopped = await signIn(site.panelUrl), "unreachable", "a stopped environment is not a local one");
  }
  console.log(JSON.stringify(out));
}

app.whenReady().then(main).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
