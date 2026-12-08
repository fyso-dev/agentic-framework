// Conectores, Conectar tu IA, Skills and Apps screens of the Fyso mod (docs/herdr-shell.md):
// their pure modules and their locale files.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const modDir = path.join(__dirname, "..", "installer", "herdr", "mods", "fyso");
const load = (file) => import(pathToFileURL(path.join(modDir, "pages", file)).href);
const read = (...parts) => fs.readFileSync(path.join(modDir, ...parts), "utf8");

test("connection states follow the panel's rules", async () => {
  const d = await load("connectors-data.js");
  const catalog = { configured: true, cards: [] };
  assert.equal(d.appConnectionState({ configured: false }, { configured: true, services: {} }, "gmail"), "needsSetup");
  assert.equal(d.appConnectionState(undefined, undefined, "gmail"), "unknownState");
  const accounts = (service, extra = {}) => ({ configured: true, services: { gmail: service }, ...extra });
  assert.equal(d.appConnectionState(catalog, accounts({ connected: true }), "gmail"), "connected");
  assert.equal(d.appConnectionState(catalog, accounts({ connected: false, pending: true }), "gmail"), "pending");
  assert.equal(d.appConnectionState(catalog, accounts({ connected: false, accounts: [{ id: "a", status: "EXPIRED" }] }), "gmail"), "needsAttention");
  assert.equal(d.appConnectionState(catalog, accounts({ connected: false, accounts: [{ id: "a", status: "mystery" }] }), "gmail"), "unknownState");
  assert.equal(d.appConnectionState(catalog, accounts(undefined, { inventoryComplete: false }), "notion"), "unknownState");
  assert.equal(d.appConnectionState(catalog, accounts(undefined), "notion"), "notConnected");
  assert.equal(d.accountConnectionState("Initiated"), "accountPending");
  assert.equal(d.accountConnectionState("revoked"), "accountInactive");
});

test("the apps catalog filters by recommendation, search and connection", async () => {
  const { filterApps } = await load("connectors-data.js");
  const catalog = { configured: true, cards: [{ slug: "zoho", label: "Zoho" }, { slug: "slack", label: "Slack" }, { slug: "gmail", label: "Gmail" }, { slug: "asana", label: "Asana" }] };
  const accounts = { configured: true, services: { asana: { connected: true }, zoho: { connected: false, accounts: [{ id: "1", status: "failed" }] } } };
  const slugs = (options) => filterApps({ catalog, accounts, ...options }).map((c) => c.slug);
  assert.deepEqual(slugs({}), ["gmail", "slack", "zoho", "asana"]);
  assert.deepEqual(slugs({ recommendedOnly: false }), ["gmail", "slack", "zoho", "asana"]);
  assert.deepEqual(slugs({ connectedOnly: true }), ["asana"]);
  assert.deepEqual(slugs({ query: "sl" }), ["slack"]);
});

test("MCP server form: validation and write-only credential", async () => {
  const { serverEntry, safeUrl, hasCredentialQuery } = await load("connectors-data.js");
  assert.equal(serverEntry({ name: "Bad Name", kind: "http", url: "https://x.example" }).error, "invalidName");
  assert.equal(serverEntry({ name: "ok", kind: "command", command: "  " }).error, "invalidCommand");
  assert.equal(serverEntry({ name: "ok", kind: "http", url: "ftp://x" }).error, "invalidUrl");
  assert.equal(serverEntry({ name: "ok", kind: "http", url: "https://user:pw@x.example/mcp" }).error, "invalidUrl");
  assert.equal(serverEntry({ name: "ok", kind: "http", url: "https://x.example/mcp?api_key=1" }).error, "invalidUrl");
  assert.equal(serverEntry({ name: "ok", kind: "sse", url: "https://x.example/sse", header: "X Bad", credential: "v" }).error, "invalidHeader");
  assert.equal(serverEntry({ name: "ok", kind: "sse", url: "https://x.example/sse", header: "Authorization", credential: "a\nb" }).error, "invalidHeader");
  assert.deepEqual(serverEntry({ name: "dagu", kind: "http", url: " https://x.example/mcp ", header: "Authorization", credential: "Bearer t" }).entry,
    { name: "dagu", type: "http", url: "https://x.example/mcp", headers: { Authorization: "Bearer t" } });
  assert.deepEqual(serverEntry({ name: "local", kind: "command", command: " npx ", args: "-y\n\npkg\r\n" }).entry, { name: "local", command: "npx", args: ["-y", "pkg"] });
  assert.equal(safeUrl("https://a.example/x"), "https://a.example/x");
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(hasCredentialQuery("https://a.example/?q=1&token=2"), true);
  assert.equal(hasCredentialQuery("https://a.example/?q=1"), false);
});

test("base64 of UTF-8 matches Buffer", async () => {
  const { base64Utf8 } = await load("connectors-data.js");
  for (const text of ["", "a", "ab", "abc", '{"gmail":"read"}', "Conexión ñ — 日本語 😀"]) {
    assert.equal(base64Utf8(text), Buffer.from(text, "utf8").toString("base64"));
  }
});

test("per-bot app grants: level and rows", async () => {
  const { appLevel, grantRows } = await load("connectors-data.js");
  const profile = { composio: true, connectorScopes: { apps: { gmail: "read" } }, connectorTools: null };
  assert.equal(appLevel(profile, "gmail"), "read");
  assert.equal(appLevel(profile, "slack"), "off");
  assert.equal(appLevel({ composio: true, connectorScopes: null, connectorTools: null }, "slack"), "write");
  assert.equal(appLevel({ composio: false }, "gmail"), "off");
  assert.equal(appLevel(null, "gmail"), "off");
  const accounts = { configured: true, services: { slack: { connected: true }, notion: { connected: false } } };
  const rows = grantRows(profile, accounts, { configured: true, cards: [{ slug: "slack", label: "Slack" }] });
  assert.deepEqual(rows.map((r) => [r.slug, r.connected]), [["gmail", false], ["slack", true]]);
});

test("a workflow action polls to its output and rejects a failed run", async () => {
  const { runAction } = await load("connectors-data.js");
  const calls = [];
  const dag = (statuses, outputs) => ({
    start: async (name, params) => { calls.push([name, params]); return "r1"; },
    run: async () => ({ status: statuses.shift() }),
    outputs: async () => outputs,
  });
  const slept = [];
  const out = await runAction(dag(["running", "running", "succeeded"], { RESULT: '{"planId":"p1"}' }), "fyso-app-access", { OP: "plan" }, "RESULT", async (ms) => slept.push(ms));
  assert.deepEqual(out, { planId: "p1" });
  assert.equal(slept.length, 2);
  assert.deepEqual(calls[0], ["fyso-app-access", { OP: "plan" }]);
  assert.equal(await runAction(dag(["succeeded"], { result: "plain" }), "x", {}, "RESULT", async () => {}), "plain");
  await assert.rejects(() => runAction(dag(["failed"], {}), "x", {}, "RESULT", async () => {}));
  await assert.rejects(() => runAction(dag(["partially_succeeded"], {}), "x", {}, "RESULT", async () => {}));
});

test("MCP: where the screen runs and what it reveals", async () => {
  const d = await load("mcp-data.js");
  assert.equal(d.isLocalPanel("http://panel.skalo-8520.localhost:8520"), true);
  assert.equal(d.isLocalPanel("http://127.0.0.1:8520"), true);
  assert.equal(d.isLocalPanel("https://panel.example.com"), false);
  assert.equal(d.isHttps("https://panel.example.com"), true);
  assert.equal(d.mcpEndpoint("https://panel.example.com/x"), "https://panel.example.com/mcp");
  assert.equal(d.clientState(null), "loading");
  assert.equal(d.clientState({ found: false, connected: false }), "missing");
  assert.equal(d.clientState({ found: true, connected: false }), "off");
  assert.equal(d.clientState({ found: true, connected: true }), "on");
  assert.equal(d.parseStatus({ mode: "other" }), null);
  assert.deepEqual(d.parseStatus({ mode: "status", server: "fyso-skalo", agents: [{ id: "codex", found: true, connected: false, extra: 1 }, null] }),
    { server: "fyso-skalo", agents: [{ id: "codex", found: true, connected: false }] });
  assert.equal(d.credentialPath({ remoteCredentialPath: "/api/ext/biz/mcp/credential" }), "/api/ext/biz/mcp/credential");
  assert.equal(d.credentialPath({ remoteCredentialPath: "/api/ext/biz//x" }), null);
  assert.equal(d.credentialPath({ remoteCredentialPath: "https://evil.example/api/ext/biz/x" }), null);
  assert.equal(d.credentialPath({}), null);
  assert.equal(d.remoteErrorCode({ error: "noToken" }), "noToken");
  assert.equal(d.remoteErrorCode({ error: "<html>secret</html>" }), "failed");
  assert.equal(d.parseRemote({ clients: [{ id: "codex", label: "Codex", note: "weird", commands: ["a"] }, { id: "bad", commands: [1] }] }).clients.length, 1);
  assert.equal(d.parseRemote({ clients: [{ id: "codex", label: "Codex", note: "weird", commands: ["a"] }] }).clients[0].note, null);
  assert.equal(d.parseCredential({ token: "t", expiresAt: 5 }).token, "t");
  assert.equal(d.parseCredential({ token: "t" }), null);
});

test("skills: reader parameters, actions and plain-text limits", async () => {
  const s = await load("skills-data.js");
  const { textLines } = await load("connectors-data.js");
  assert.deepEqual(s.readerParams(s.localReading("pdf")), { NAME: "pdf" });
  assert.deepEqual(s.readerParams({ kind: "source", hit: { name: "pdf", src: "gh:a/b", path: "skills/pdf", commit: "abc" } }),
    { OP: "add", SRC: "gh:a/b", SKILL: "pdf", SKILL_PATH: "skills/pdf", COMMIT: "abc" });
  assert.deepEqual(s.readerParams(s.updateReading({ name: "pdf", src: "gh:a/b" })), { OP: "update", NAME: "pdf", COMMIT: "" });
  const source = { kind: "source", hit: {} };
  assert.equal(s.readerAction(source, { preview: { installed: true } }), "installed");
  assert.equal(s.readerAction(source, { preview: {} }), "install");
  assert.equal(s.readerAction({ ...source, update: true }, { preview: { installed: true } }), "update");
  assert.equal(s.readerAction(s.localReading("pdf"), { local: { state: "review" } }), "confirm");
  assert.equal(s.readerAction(s.localReading("pdf"), { local: { state: "ready" } }), "none");
  assert.equal(s.readerAction(source, { preview: {} }, { op: "add" }), "none");
  assert.equal(s.licenseOf({ license: null, licenseTitle: "Apache License" }), "Apache License");
  assert.equal(s.short("2c5958ecac7cee2b583967a2c4981d0f4a75c579"), "2c5958ecac7c");
  const list = s.parseInstalled([{ name: "pdf", state: "ready", bots: ["a", 1] }, { name: "x", state: "weird" }, null, { nope: 1 }]);
  assert.deepEqual(list.map((k) => [k.name, k.state, k.bots.length]), [["pdf", "ready", 1], ["x", "review", 0]]);
  assert.equal(s.parseInstalled({}), null);
  assert.equal(s.toReview(list), 1);
  const big = textLines("x\n".repeat(1000));
  assert.equal(big.lines.length <= 400, true);
  assert.equal(big.truncated, true);
  assert.equal(textLines("a\nb").truncated, false);
});

test("apps: parsing, probing and health", async () => {
  const a = await load("apps-data.js");
  const apps = a.parseApps([
    { id: "dagu", name: "Dagu", url: "http://dagu.p.localhost:8520", group: "framework", enabled: true, embed: true },
    { id: "mi-app", name: "mi-app", url: "http://x", group: "project", enabled: false },
    { id: "bad", url: "http://x", group: "other" }, null,
  ]);
  assert.deepEqual(apps.map((x) => x.id), ["dagu", "mi-app"]);
  assert.equal(a.parseApps({}), null);
  assert.deepEqual(a.probeFor(apps[0]), { path: "/api/dagu/dags?perPage=1" });
  assert.equal(a.probeFor(apps[1]), null);
  assert.deepEqual(a.probeFor({ id: "agents", url: "http://omb.p.localhost:8520", enabled: true }), { path: "/api/omb/bots?messages=0" });
  assert.equal(a.probeFor({ id: "biz", url: "https://biz.example.com", enabled: true }), null);
  assert.equal(a.healthOf(200), "ok");
  assert.equal(a.healthOf(403), "ok");
  assert.equal(a.healthOf(502), "down");
  assert.equal(a.healthOf(0), "down");
  assert.equal(a.tileHealth(apps[1], {}), "off");
  assert.equal(a.tileHealth(apps[0], {}), "unknown");
  assert.equal(a.tileHealth(apps[0], { dagu: "ok" }), "ok");
  assert.equal(a.localized("en", "Hola", { en: "Hello" }), "Hello");
  assert.equal(a.localized("fr", "Hola", { en: "Hello" }), "Hola");
  assert.equal(a.hostOf("https://Dagu.Example.com:8/x"), "dagu.example.com");
});

// ---- the four screens' locale files ------------------------------------------------------

const SCREENS = { connectors: "connectors.js", mcp: "mcp.js", skills: "skills.js", apps: "apps.js" };
const strings = (name, lang) => JSON.parse(read("locales", "pages", `${name}.${lang}.json`));
const base = (lang) => JSON.parse(read("locales", `${lang}.json`));

test("each screen's es and en files have the same keys and plural pairs", () => {
  for (const name of Object.keys(SCREENS)) {
    const es = strings(name, "es"), en = strings(name, "en");
    assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort(), name);
    for (const key of Object.keys(es)) assert.ok(typeof es[key] === "string" && es[key] && typeof en[key] === "string" && en[key], `${name}:${key}`);
    for (const lang of [es, en]) for (const key of Object.keys(lang)) {
      if (key.endsWith(".one")) assert.ok(key.slice(0, -4) in lang, `${name}: plural without base ${key}`);
    }
  }
});

test("every literal string key a screen asks for exists (own file or the base locale)", () => {
  for (const [name, file] of Object.entries(SCREENS)) {
    const source = read("pages", file);
    const own = strings(name, "es"), baseEs = base("es");
    const keys = new Set();
    for (const m of source.matchAll(/view\.t\(\s*"([^"]+)"/g)) keys.add(m[1]);
    for (const m of source.matchAll(/view\.t\(\s*[^"`)]*\?\s*"([^"]+)"\s*:\s*"([^"]+)"/g)) { keys.add(m[1]); keys.add(m[2]); }
    for (const key of keys) assert.ok(key in own || key in baseEs, `${name}: missing ${key}`);
  }
});

test("dynamic keys resolve for every value they can take", () => {
  const conn = strings("connectors", "es"), mcp = strings("mcp", "es"), sk = strings("skills", "es"), apps = strings("apps", "es");
  const need = (map, keys) => keys.forEach((key) => assert.ok(key in map, key));
  need(conn, ["connected", "notConnected", "pending", "needsSetup", "needsAttention", "unknownState", "accountActive", "accountPending", "accountExpired", "accountFailed",
    "accountInactive", "accountUnknown", "toolCount", "signInRequired", "testFailed"].map((k) => `conn.${k}`));
  need(conn, ["authorized", "authorizationPending", "authorizationFailed", "saved", "removed", "requestFailed", "unreachable", "expired", "forbidden", "testPassed", "testFailed",
    "signInRequired", "created", "createdSignIn", "createdOff", "aliasRequired", "invalidName", "invalidCommand", "invalidUrl", "invalidHeader"].map((k) => `conn.notice.${k}`));
  need(conn, ["apps", "accounts", "mcp"].map((k) => `conn.failed.${k}`));
  need(conn, ["ready", "activationPending", "invalidInput", "invalidKey", "providerUnavailable", "pendingSecrets", "busy", "saveFailed"].map((k) => `conn.composio.${k}`));
  need(conn, ["off", "read", "write"].map((k) => `conn.level.${k}`));
  need(conn, ["http", "sse", "stdio"].map((k) => `conn.transport.${k}`));
  need(mcp, ["claude-desktop", "codex", "claude-code"].flatMap((id) => [`mcp.kind.${id}`, `mcp.after.${id}`]));
  need(mcp, ["on", "off", "missing"].map((k) => `mcp.state.${k}`));
  need(mcp, ["connect", "disconnect", "open"].map((k) => `mcp.busy.${k}`));
  need(mcp, ["httpsRequired", "noToken", "origin", "unauthorized", "failed"].map((k) => `mcp.remoteError.${k}`));
  need(mcp, ["env", "json", "oauth", "oauthHub", "oauthCli"].map((k) => `mcp.remoteNote.${k}`));
  need(mcp, ["url", "clientId", "clientSecret"].map((k) => `mcp.remoteField.${k}`));
  need(sk, ["modified", "scan", "review", "ready"].map((k) => `sk.state.${k}`));
  need(sk, ["source", "directory"].map((k) => `sk.origin.${k}`));
  need(apps, ["ok", "down", "unknown", "off"].map((k) => `apps.health.${k}`));
});

test("the screens never print or store a secret and use only gateway calls", () => {
  for (const file of Object.values(SCREENS)) {
    const source = read("pages", file);
    assert.ok(!/console\.|FYSO_DAGU_PORT|FYSO_OMB_PORT|DAGU_MCP_AUTH|--port|\/api\/v1/.test(source), file);
    assert.ok(!/\bfetch\(|localStorage|writeTextFile/.test(source), file);
  }
});
