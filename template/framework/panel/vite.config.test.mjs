import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import config, { backendRouteProxyPattern, checkGatewaySession, createDevSessionGate, isBackendRoute, parseDevPort, parsePanelTarget, rewriteGatewayLocation } from "./vite.config.ts";

const panelUrl = "http://panel.develop-c4f32d0-10400.localhost:10400";

test("dev target is the explicit project gateway panel on localhost", () => {
  assert.equal(parsePanelTarget(undefined), undefined);
  assert.equal(parsePanelTarget(panelUrl).host, "panel.develop-c4f32d0-10400.localhost:10400");
  for (const value of ["https://panel.example.com:10400", "http://panel.localhost", "http://user:secret@panel.localhost:10400", "http://panel.localhost:10400/admin", "http://127.0.0.1:10400"]) {
    assert.throws(() => parsePanelTarget(value), /FYSO_PANEL_URL/);
  }
});

test("PORT drives the Vite origin and backend route prefixes match only whole paths", () => {
  assert.equal(parseDevPort(undefined), 5173);
  assert.equal(parseDevPort("5187"), 5187);
  assert.throws(() => parseDevPort("0"), /PORT/);
  assert.equal(isBackendRoute("/api"), true);
  assert.equal(isBackendRoute("/api/session"), true);
  assert.equal(isBackendRoute("/apiX/session"), false);
  assert.equal(isBackendRoute("/config.json"), false);
  const panel = new URL(panelUrl);
  assert.equal(rewriteGatewayLocation(`${panel.origin}/api/session`, panel, 5187), "http://panel.develop-c4f32d0-10400.localhost:5187/api/session");
});

test("backend proxy route patterns escape prefixes and reject near matches", () => {
  const fixtures = [
    { route: "/api", matching: ["/api", "/api/session"], rejected: ["/apiX", "/x/api"] },
    { route: "/config", matching: ["/config", "/config/project.json"], rejected: ["/config.json", "/x/config"] },
    { route: "/extensions", matching: ["/extensions", "/extensions/catalog"], rejected: ["/extensionsX", "/x/extensions"] },
    { route: "/.well-known", matching: ["/.well-known", "/.well-known/openid-configuration"], rejected: ["/xwell-known", "/xwell-known/openid-configuration"] },
    { route: "/mcp", matching: ["/mcp", "/mcp/"], rejected: ["/mcpX", "/x/mcp"] },
    { route: "/fyso-brand", matching: ["/fyso-brand", "/fyso-brand/logo.png"], rejected: ["/fyso-brandish", "/x/fyso-brand"] },
    { route: "/resource.v1", matching: ["/resource.v1", "/resource.v1/item"], rejected: ["/resource-v1", "/x/resource.v1"] },
  ];

  for (const { route, matching, rejected } of fixtures) {
    const pattern = new RegExp(backendRouteProxyPattern(route));
    for (const pathname of matching) assert.equal(pattern.test(pathname), true, `${route} should match ${pathname}`);
    for (const pathname of rejected) assert.equal(pattern.test(pathname), false, `${route} should reject ${pathname}`);
  }
  assert.equal(isBackendRoute("/xwell-known/openid-configuration"), false);
});

function runSessionGate({ pathname = "/", method = "GET", accept = "text/html", acceptLanguage = "es-AR,es;q=0.9", host = "panel.develop-c4f32d0-10400.localhost:5187", remoteAddress = "127.0.0.1", cookie, result = { status: 200, authenticated: true }, error } = {}) {
  let checks = 0;
  let receivedCookie;
  const gate = createDevSessionGate(new URL(panelUrl), 5187, async value => {
    checks++;
    receivedCookie = value;
    if (error) throw error;
    return result;
  });
  return new Promise(resolve => {
    const response = {
      statusCode: 200,
      headers: {},
      body: "",
      setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
      end(body = "") { this.body = body; resolve({ status: this.statusCode, headers: this.headers, body: this.body, checks, receivedCookie }); },
    };
    gate({ method, url: pathname, headers: { accept, "accept-language": acceptLanguage, host, cookie }, socket: { remoteAddress } }, response, () => resolve({ next: true, checks, receivedCookie }));
  });
}

test("Vite dev HTML gate requires a session and links to the normal gateway login", async () => {
  const english = await runSessionGate({ pathname: "/", acceptLanguage: "en-US,en;q=0.9,es;q=0.8", cookie: "tinyauth-session-fixture=opaque", result: { status: 401 } });
  assert.equal(english.status, 401);
  assert.equal(english.receivedCookie, "tinyauth-session-fixture=opaque");
  assert.match(english.body, /Sign in through the project gateway, then reload this Vite page/);
  assert.match(english.body, /href="http:\/\/panel\.develop-c4f32d0-10400\.localhost:10400\/"/);
  assert.equal(english.headers.location, undefined, "the response must not redirect to Vite or edit the gateway login URL");

  const spanish = await runSessionGate({ pathname: "/index.html", result: { status: 401 } });
  assert.equal(spanish.status, 401);
  assert.match(spanish.body, /Inicia sesión en la puerta de enlace del proyecto y vuelve a cargar esta página de Vite/);
  const unauthenticated = await runSessionGate({ result: { status: 200, authenticated: false } });
  assert.equal(unauthenticated.status, 401);
  const authenticated = await runSessionGate({ result: { status: 200, authenticated: true } });
  assert.deepEqual(authenticated, { next: true, checks: 1, receivedCookie: undefined });
});

test("Vite dev HTML gate gives stable forbidden and unavailable responses", async () => {
  const forbidden = await runSessionGate({ acceptLanguage: "en", result: { status: 403 } });
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.body, /Project access denied/);
  assert.match(forbidden.body, /href="http:\/\/panel\.develop-c4f32d0-10400\.localhost:10400\/"/);

  for (const options of [{ acceptLanguage: "en", result: { status: 500 } }, { acceptLanguage: "en", error: new Error("fixture outage") }]) {
    const unavailable = await runSessionGate(options);
    assert.equal(unavailable.status, 503);
    assert.match(unavailable.body, /Project gateway unavailable/);
    assert.doesNotMatch(unavailable.body, /fixture outage/);
  }
});

test("Vite dev HTML gate requires loopback and the configured Host, and skips assets", async () => {
  let result = await runSessionGate({ host: "attacker.localhost:5187" });
  assert.equal(result.status, 403);
  assert.equal(result.checks, 0);
  result = await runSessionGate({ remoteAddress: "192.0.2.10" });
  assert.equal(result.status, 403);
  assert.equal(result.checks, 0);
  for (const options of [{ pathname: "/@vite/client", accept: "text/javascript" }, { method: "POST" }]) {
    result = await runSessionGate(options);
    assert.equal(result.next, true);
    assert.equal(result.checks, 0);
  }
});

test("gateway session check forwards the browser cookie and configured Host to loopback with a timeout", async t => {
  let seen;
  const gateway = createServer((request, response) => {
    seen = { method: request.method, path: request.url, host: request.headers.host, cookie: request.headers.cookie };
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ auth: { authenticated: true } }));
  });
  await new Promise((resolve, reject) => gateway.listen(0, "127.0.0.1", error => error ? reject(error) : resolve()));
  t.after(() => new Promise(resolve => gateway.close(resolve)));
  const port = gateway.address().port;
  const panel = new URL(`http://panel.fixture.localhost:${port}`);
  assert.deepEqual(await checkGatewaySession(panel, "tinyauth-session-fixture=opaque", 500), { status: 200, authenticated: true });
  assert.deepEqual(seen, { method: "GET", path: "/api/session", host: panel.host, cookie: "tinyauth-session-fixture=opaque" });

  const slow = createServer(() => {});
  await new Promise((resolve, reject) => slow.listen(0, "127.0.0.1", error => error ? reject(error) : resolve()));
  t.after(() => { slow.closeAllConnections(); return new Promise(resolve => slow.close(resolve)); });
  const slowPanel = new URL(`http://panel.fixture.localhost:${slow.address().port}`);
  assert.deepEqual(await checkGatewaySession(slowPanel, undefined, 20), { status: 0 });
});

test("login stays on the gateway and its panel return is sent to Vite", () => {
  const panel = new URL(panelUrl);
  const auth = new URL("http://auth.develop-c4f32d0-10400.localhost:10400/login");
  auth.searchParams.set("redirect_uri", `${panel.origin}/api/session`);
  const rewritten = new URL(rewriteGatewayLocation(auth.href, panel));
  assert.equal(rewritten.origin, auth.origin);
  assert.equal(rewritten.searchParams.get("redirect_uri"), "http://panel.develop-c4f32d0-10400.localhost:5173/api/session");
  assert.equal(rewriteGatewayLocation("https://identity.example.com/authorize", panel), "https://identity.example.com/authorize");
  assert.equal(rewriteGatewayLocation(`https://identity.example.com/authorize?redirect_uri=${encodeURIComponent(panel.origin)}`, panel), `https://identity.example.com/authorize?redirect_uri=${encodeURIComponent(panel.origin)}`);
  assert.equal(rewriteGatewayLocation(`${panel.origin}/api/session`, panel), "http://panel.develop-c4f32d0-10400.localhost:5173/api/session");
});

test("live proxy is loopback-only, origin-guarded, and absent from demo and production", async () => {
  const previous = process.env.FYSO_PANEL_URL;
  const previousPort = process.env.PORT;
  try {
    delete process.env.FYSO_PANEL_URL;
    const demo = await config({ command: "serve", mode: "development" });
    assert.deepEqual(demo.server.proxy, {});
    assert.equal(demo.plugins.some(plugin => plugin.name === "fyso-panel-dev-session-gate"), false);

    process.env.FYSO_PANEL_URL = panelUrl;
    process.env.PORT = "5187";
    const live = await config({ command: "serve", mode: "development" });
    assert.equal(live.server.host, "127.0.0.1");
    assert.equal(live.server.port, 5187);
    assert.deepEqual(live.server.allowedHosts, ["panel.develop-c4f32d0-10400.localhost"]);
    // Installed extension frames import the gateway SDK and its sibling chunks.
    for (const asset of ["/assets/extension-sdk.js", "/assets/botRoster.js", "/assets/panel.css"]) {
      assert.equal(isBackendRoute(asset), true, asset);
      assert.ok(Object.keys(live.server.proxy).some(pattern => new RegExp(pattern).test(asset)), asset);
    }
    assert.equal(isBackendRoute("/src/assets/brand/fyso-mark.png"), false);
    assert.equal(isBackendRoute("/assets-other/file.js"), false);
    for (const route of ["/api", "/config", "/extensions", "/.well-known", "/mcp", "/fyso-brand"]) {
      assert.equal(live.server.proxy[backendRouteProxyPattern(route)].target, "http://127.0.0.1:10400");
    }
    assert.equal(live.server.proxy["^/\\.well-known(?:/|$)"].target, "http://127.0.0.1:10400");
    assert.equal(live.server.proxy["/api"], undefined);
    assert.ok(live.plugins.some(plugin => plugin.name === "fyso-panel-dev-origin-guard"));
    assert.ok(live.plugins.some(plugin => plugin.name === "fyso-panel-dev-session-gate"));

    const production = await config({ command: "build", mode: "production" });
    assert.deepEqual(production.server.proxy, {});
    assert.equal(production.plugins.some(plugin => plugin.name === "fyso-panel-dev-session-gate"), false);
    assert.equal(production.build.outDir, "dist");
    assert.equal(production.build.cssCodeSplit, false);
  } finally {
    if (previous === undefined) delete process.env.FYSO_PANEL_URL;
    else process.env.FYSO_PANEL_URL = previous;
    if (previousPort === undefined) delete process.env.PORT;
    else process.env.PORT = previousPort;
  }
});
