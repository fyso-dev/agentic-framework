// Sign-in as a native app: PKCE, the one-shot loopback callback, the origin rule, and the
// whole exchange against a stand-in Biz on a real local port.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BizFailure, loopback, metadata, pkce, revoke, signIn } from "../../src/biz/oauth.ts";
import { bizTarget, parseBizUrl, PRODUCTION_BIZ } from "../../src/biz/origin.ts";
import { fakeBiz } from "./fake-biz.ts";

const page = (ok: boolean) => (ok ? "signed in" : "not signed in");

test("PKCE: the challenge is the S256 of a fresh verifier", () => {
  const a = pkce();
  const b = pkce();
  assert.notEqual(a.verifier, b.verifier);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(a.challenge, createHash("sha256").update(a.verifier).digest("base64url"));
});

test("Biz origin: HTTPS anywhere, HTTP only on localhost or 127.0.0.1, an origin with no path", () => {
  assert.equal(parseBizUrl("https://fyso.biz"), "https://fyso.biz");
  assert.equal(parseBizUrl("https://fyso.biz/"), "https://fyso.biz");
  assert.equal(parseBizUrl("https://staging.fyso.biz:8443"), "https://staging.fyso.biz:8443");
  assert.equal(parseBizUrl("http://localhost:3000"), "http://localhost:3000");
  assert.equal(parseBizUrl("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  for (const refused of ["http://fyso.biz", "http://192.168.1.10:3000", "http://[::1]:3000", "https://fyso.biz/app", "https://u:p@fyso.biz", "https://fyso.biz?x=1", "ftp://fyso.biz", "fyso.biz", ""]) {
    assert.equal(parseBizUrl(refused), null, refused);
  }
  assert.deepEqual(bizTarget({}), { url: PRODUCTION_BIZ, dev: false });
  assert.deepEqual(bizTarget({ FYSO_BIZ_URL: "http://localhost:3000/" }), { url: "http://localhost:3000", dev: true });
  assert.deepEqual(bizTarget({ FYSO_BIZ_URL: "http://evil.example" }), { invalid: "http://evil.example" });
});

async function callback(redirectUri: string, query: Record<string, string>, path = "/callback"): Promise<number> {
  const url = new URL(redirectUri);
  url.pathname = path;
  url.search = new URLSearchParams(query).toString();
  return (await fetch(url)).status;
}

test("loopback: listens on 127.0.0.1 only and takes the code when the state matches", async () => {
  const l = await loopback({ state: "s1", timeoutMs: 5000, page });
  assert.match(l.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.equal(await callback(l.redirectUri, { code: "abc", state: "s1" }), 200);
  assert.deepEqual(await l.result, { kind: "code", code: "abc" });
});

test("loopback: a state mismatch fails the sign-in instead of using the code", async () => {
  const l = await loopback({ state: "s1", timeoutMs: 5000, page });
  await callback(l.redirectUri, { code: "abc", state: "forged" });
  assert.deepEqual(await l.result, { kind: "failed", reason: "invalid_callback" });
});

test("loopback: an error callback is a denial", async () => {
  const l = await loopback({ state: "s1", timeoutMs: 5000, page });
  await callback(l.redirectUri, { error: "access_denied", state: "s1" });
  assert.deepEqual(await l.result, { kind: "failed", reason: "denied" });
});

test("loopback: other paths change nothing, and after the first callback the listener is gone", async () => {
  const l = await loopback({ state: "s1", timeoutMs: 5000, page });
  assert.equal(await callback(l.redirectUri, { code: "x", state: "s1" }, "/favicon.ico"), 404);
  await callback(l.redirectUri, { code: "first", state: "s1" });
  await assert.rejects(callback(l.redirectUri, { code: "second", state: "s1" }), "a second callback finds no listener");
  assert.deepEqual(await l.result, { kind: "code", code: "first" });
});

test("loopback: times out and closes", async () => {
  const l = await loopback({ state: "s1", timeoutMs: 150, page });
  assert.deepEqual(await l.result, { kind: "failed", reason: "timeout" });
  await assert.rejects(callback(l.redirectUri, { code: "late", state: "s1" }));
});

test("metadata: refuses endpoints outside the Biz origin or without S256", async () => {
  const meta = (value: unknown) => (async () => new Response(JSON.stringify(value), { status: 200 })) as typeof fetch;
  const origin = parseBizUrl("https://fyso.biz")!;
  const good = { authorization_endpoint: "https://fyso.biz/a", token_endpoint: "https://fyso.biz/t", registration_endpoint: "https://fyso.biz/r", code_challenge_methods_supported: ["S256"] };
  assert.equal((await metadata(origin, meta(good))).revocation_endpoint, null);
  await assert.rejects(metadata(origin, meta({ ...good, token_endpoint: "https://evil.example/t" })), (e: BizFailure) => e.reason === "oauth_not_supported");
  await assert.rejects(metadata(origin, meta({ ...good, code_challenge_methods_supported: ["plain"] })), (e: BizFailure) => e.reason === "oauth_not_supported");
  const down = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  await assert.rejects(metadata(origin, down), (e: BizFailure) => e.reason === "unreachable");
});

test("sign-in: a new client each time, scope mcp, a grant in the extension's format, and revocation", async () => {
  const biz = await fakeBiz();
  try {
    const opened: string[] = [];
    const run = () =>
      signIn({
        origin: biz.origin,
        clientName: "Fyso desktop",
        timeoutMs: 5000,
        page,
        open: async (url) => {
          opened.push(url);
          void biz.browser(url);
        },
      });
    const first = await run();
    const second = await run();
    assert.deepEqual(biz.registered, ["client-1", "client-2"]);
    assert.deepEqual(biz.scopes, ["mcp", "mcp"]);
    assert.equal(first.grant.origin, biz.origin);
    assert.equal(first.grant.clientId, "client-1");
    assert.equal(second.grant.clientId, "client-2");
    assert.match(first.grant.refreshToken ?? "", /^rt-/);
    assert.ok(first.grant.expiresAt > Date.now() + 3500_000);
    assert.deepEqual(Object.keys(first.grant).sort(), ["accessToken", "clientId", "connectedAt", "expiresAt", "origin", "refreshToken"]);
    assert.ok(opened.every((u) => u.startsWith(`${biz.origin}/oauth/authorize?`)));
    assert.equal(await revoke(first.meta, first.grant), true);
    assert.deepEqual(biz.revoked, [first.grant.refreshToken]);
  } finally {
    await biz.close();
  }
});

test("sign-in: the person's panel session is asked in the same tab, as its own grant", async () => {
  const biz = await fakeBiz();
  try {
    const opened: string[] = [];
    const signed = await signIn({
      origin: biz.origin, clientName: "Fyso desktop", timeoutMs: 2000, page, panel: true,
      open: async (url) => {
        opened.push(url);
        void biz.browser(url);
      },
    });
    assert.equal(opened.length, 1, "one trip to the browser");
    const panel = await signed.panel;
    assert.deepEqual(biz.scopes, ["mcp", "framework_access"]);
    assert.ok(panel);
    assert.equal(panel.clientId, signed.grant.clientId);
    assert.notEqual(panel.refreshToken, signed.grant.refreshToken, "two grants, one owner each");
  } finally {
    await biz.close();
  }
});

test("sign-in: a panel session refused or never answered leaves the environment's grant as it was", async () => {
  const biz = await fakeBiz();
  try {
    for (const then of ["deny", "ignore"] as const) {
      const signed = await signIn({ origin: biz.origin, clientName: "x", timeoutMs: 300, page, panel: true, open: async (url) => void biz.browser(url, "approve", then) });
      assert.match(signed.grant.accessToken, /./);
      assert.equal(await signed.panel, null, then);
    }
    // Cancelled: no wait left behind.
    const signed = await signIn({ origin: biz.origin, clientName: "x", timeoutMs: 5000, page, panel: true, open: async (url) => void biz.browser(url, "approve", "ignore") });
    signed.cancelPanel();
    assert.equal(await signed.panel, null);
  } finally {
    await biz.close();
  }
});

test("sign-in: denied, forged state and a browser that never returns are three failures", async () => {
  const biz = await fakeBiz();
  try {
    const attempt = (mode: "deny" | "wrong-state" | "ignore") =>
      signIn({ origin: biz.origin, clientName: "x", timeoutMs: 300, page, open: async (url) => void biz.browser(url, mode) }).then(
        () => "signed in",
        (e: BizFailure) => e.reason,
      );
    assert.equal(await attempt("deny"), "denied");
    assert.equal(await attempt("wrong-state"), "invalid_callback");
    assert.equal(await attempt("ignore"), "timeout");
  } finally {
    await biz.close();
  }
});

test("loopback: two callbacks at once, only the first is answered as the sign-in", async () => {
  const l = await loopback({ state: "s1", timeoutMs: 5000, page });
  const statuses = await Promise.all([
    callback(l.redirectUri, { code: "one", state: "s1" }).catch(() => 0),
    callback(l.redirectUri, { code: "two", state: "s1" }).catch(() => 0),
  ]);
  const result = await l.result;
  assert.equal(result.kind, "code");
  assert.equal(statuses.filter((s) => s === 200).length, 1, "one 200, the other refused or not connected");
});
