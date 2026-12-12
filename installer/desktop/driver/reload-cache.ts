// The panel overlay's force reload (src/main/panel-toolbar.ts) in real Electron: a panel whose script
// changed under the same URL, and was cached for an hour, shows the new script after a reload from
// the panel itself, from an embedded app on a sibling origin, and from a blank view; the session
// cookie and the page's local storage stay. The cached script must never run once the reload is
// pressed, not even for a moment before a fresh copy replaces it (the script logs every run in
// local storage), and the cache works again afterwards. An image of an older page never answers,
// so a load that served the cached page would not finish. Runs as Electron's main process, with a
// throwaway profile that the caller creates and removes once Electron has exited (Windows refuses
// to delete the partition's files while Electron still holds them open):
//
//   data=$(mktemp -d)
//   FYSO_RELOAD_CACHE_DATA="$data" node_modules/electron/dist/electron driver/reload-cache.ts   (on Linux: xvfb-run -a …)
//   rc=$?; rm -rf "$data"; exit $rc
//
// Without FYSO_RELOAD_CACHE_DATA it uses a new directory under the system's temp dir and leaves it.
// Prints the evidence as JSON and exits 1 when a check fails.
import { app, BaseWindow, session, WebContentsView } from "electron";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

app.setPath("userData", process.env.FYSO_RELOAD_CACHE_DATA || mkdtempSync(join(tmpdir(), "fyso-reload-cache-")));

// A 1×1 transparent GIF: an image that loads, so the page's load finishes.
const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
let version = 1;
const requests: string[] = [];
// Requests of an older page's image, held open until the new page asks for its own.
const stalled = new Set<ServerResponse>();
const server = createServer((request, response) => {
  const site = (request.headers.host ?? "").split(".")[0];
  requests.push(`${site}${request.url}`);
  // No keep-alive: a held or reused socket must not delay the next load.
  response.shouldKeepAlive = false;
  const stall = /^\/stall\?v=(\d+)$/.exec(request.url ?? "");
  if (stall) {
    // A resource of an older page never answers, so a load of that page never finishes.
    if (Number(stall[1]) < version) {
      stalled.add(response);
      response.on("close", () => stalled.delete(response));
      return;
    }
    // The new page's image arrived: the old load is replaced, so drop its held requests.
    for (const held of stalled) held.destroy();
    stalled.clear();
    response.writeHead(200, { "Content-Type": "image/gif", "Content-Length": pixel.length, "Cache-Control": "no-store" });
    response.end(pixel);
    return;
  }
  if (request.url === "/app.js") {
    // Cached for an hour, as a bundler's asset under a fixed name would be by a misconfigured server.
    response.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "max-age=3600" });
    // It records every run in the page's local storage: a stale copy that ran even once shows up.
    response.end(`window.assetVersion = ${version}; localStorage.setItem("fyso-runs", JSON.stringify([...JSON.parse(localStorage.getItem("fyso-runs") ?? "[]"), ${version}]));`);
    return;
  }
  if (request.url === "/seed") {
    // The person's session and a local setting, as the panel's sign-in and the page would leave them.
    response.writeHead(200, { "Content-Type": "text/html", "Set-Cookie": "fyso_session=kept; Path=/; HttpOnly" });
    response.end(`<!doctype html><script>localStorage.setItem("fyso-setting", "kept")</script>`);
    return;
  }
  // The page tells what it runs in its title: the script's version and its local setting.
  response.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "max-age=3600" });
  response.end(site === "panel"
    ? `<!doctype html><script src="/app.js"></script><script>document.title = JSON.stringify({ assetVersion: window.assetVersion, localStorage: localStorage.getItem("fyso-setting"), runs: JSON.parse(localStorage.getItem("fyso-runs")) })</script><img src="/stall?v=${version}">`
    : `<!doctype html><title>embedded app</title>`);
});

async function run(): Promise<Record<string, unknown>> {
  // Not before `ready`: a top-level await in Electron's main module holds `ready` back.
  const { forceReload } = await import("../src/main/panel-toolbar.ts");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const panelUrl = `http://panel.demo.localhost:${port}/`;
  const embeddedUrl = `http://omb.demo.localhost:${port}/chat`;
  const panels = session.fromPartition("persist:panels");
  const window = new BaseWindow({ show: false });
  const view = new WebContentsView({ webPreferences: { session: panels, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  window.contentView.addChildView(view);
  const contents = view.webContents;
  // Read from the page's title, not executeJavaScript: right after a navigation that can still
  // target the frame it replaced and never answer.
  const state = async () => ({
    ...(JSON.parse(contents.getTitle()) as { assetVersion: number; localStorage: string | null; runs: number[] }),
    cookie: (await panels.cookies.get({ url: panelUrl, name: "fyso_session" }))[0]?.value ?? null,
  });
  const evidence: Record<string, unknown> = { electron: process.versions.electron, platform: process.platform };

  await contents.loadURL(new URL("/seed", panelUrl).toString());
  await contents.loadURL(panelUrl);
  evidence.first = await state();
  assert.equal((evidence.first as { assetVersion: number }).assetVersion, 1);
  let runs = 1;

  const steps: [string, () => Promise<unknown>, number][] = [
    ["from the panel", async () => undefined, 2],
    ["from an embedded app", () => contents.loadURL(embeddedUrl), 3],
    ["from a blank view", () => contents.loadURL("about:blank"), 4],
  ];
  for (const [name, before, expected] of steps) {
    // The same URL, a new script; a plain load would still run the cached one.
    version = expected;
    await before();
    requests.length = 0;
    const finished = new Promise<void>((resolve) => contents.once("did-finish-load", () => resolve()));
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      forceReload(contents, panelUrl),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`force reload ${name} did not finish`)), 15_000))),
    ]).finally(() => clearTimeout(timer));
    // A reload of the page on screen is started, not awaited; a load from elsewhere ends with its reload.
    if (result === "reloaded") await finished;
    const { runs: all, ...after } = await state();
    // The scripts that ran since the reload was pressed: only the new one, never the cached copy.
    const ran = all.slice(runs);
    runs = all.length;
    evidence[name] = { result, ...after, ran, requests: [...requests] };
    assert.deepEqual(after, { assetVersion: expected, localStorage: "kept", cookie: "kept" }, `force reload ${name}`);
    assert.deepEqual(ran, [expected], `force reload ${name} ran only the new script`);
    assert.ok(requests.includes("panel/app.js"), `force reload ${name} fetched the script again`);
  }

  // The cache is back on once the reload ended: a plain load of the same page serves the script
  // from it again, and the debugger the fresh load used is detached.
  requests.length = 0;
  await contents.loadURL(panelUrl);
  evidence.afterwards = { debuggerAttached: contents.debugger.isAttached(), requests: [...requests] };
  assert.equal(contents.debugger.isAttached(), false, "the fresh load detached the debugger");
  assert.ok(!requests.includes("panel/app.js"), "the cache is on again after a fresh load");
  return evidence;
}

let code = 1;
app.whenReady()
  .then(run)
  .then((evidence) => {
    console.log(JSON.stringify({ ok: true, ...evidence }, null, 2));
    code = 0;
  }, (error) => console.error(error))
  .finally(() => {
    server.closeAllConnections();
    server.close();
    app.exit(code);
  });
