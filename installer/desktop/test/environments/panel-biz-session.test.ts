import assert from "node:assert/strict";
import { test } from "node:test";
import { loopback } from "../../src/biz/oauth.ts";
import { bizPanelSession, bizSignInForm, bizSignInPage, isBizWebAuthorization, type BizSessionDeps } from "../../src/environments/panel-biz-session.ts";

const PANEL = "http://panel.demo-8520.localhost:8520/";
const BIZ = "https://fyso.biz";
const CLAIM_SECRET = "s".repeat(43);

test("every form of the extension's sign-in page is recognized, with what it asks for", () => {
  const form = (path: string) => bizSignInForm(`${PANEL}${path}`, PANEL);
  assert.deepEqual(form("api/ext/biz/profile/login"), { consent: false, returnTo: null });
  assert.deepEqual(form("api/ext/biz/profile/login?return_to=%2Fwork%3Fa%3D1"), { consent: false, returnTo: "/work?a=1" });
  assert.deepEqual(form("api/ext/biz/profile/login?consent=1"), { consent: true, returnTo: null });
  assert.deepEqual(form("api/ext/biz/profile/login?consent=1&return_to=%2Fwork"), { consent: true, returnTo: "/work" });
  // Another account needs Biz's consent screen, where the person can leave the browser's account.
  assert.deepEqual(form("api/ext/biz/profile/switch-account"), { consent: true, returnTo: null });
  assert.deepEqual(form("api/ext/biz/profile/switch-account?return_to=%2Fwork"), { consent: true, returnTo: "/work" });
});

test("a callback, another origin or an unknown query is not a sign-in form", () => {
  for (const url of [
    `${PANEL}extensions/biz/oauth/callback`, `${BIZ}/api/ext/biz/profile/login`, `${PANEL}api/ext/biz/profile/login?consent=0`,
    `${PANEL}api/ext/biz/profile/login?other=1`, `${PANEL}api/ext/biz/profile/switch-account?consent=1`, "not a url",
  ]) assert.equal(bizSignInForm(url, PANEL), null, url);
});

test("only the extension's own authorization at the environment's Biz is held back", () => {
  const callback = encodeURIComponent(`${new URL(PANEL).origin}/extensions/biz/oauth/callback`);
  const webLogin = encodeURIComponent("http://auth.demo-8520.localhost:8520/callback");
  assert.equal(isBizWebAuthorization(`${BIZ}/oauth/authorize?redirect_uri=${callback}&state=s`, PANEL, BIZ), true);
  assert.equal(isBizWebAuthorization(`${BIZ}/oauth/authorize?redirect_uri=${callback}`, PANEL, null), true);
  // The web login's authorization, another Biz, another page.
  assert.equal(isBizWebAuthorization(`${BIZ}/oauth/authorize?redirect_uri=${webLogin}`, PANEL, BIZ), false);
  assert.equal(isBizWebAuthorization(`https://evil.test/oauth/authorize?redirect_uri=${callback}`, PANEL, BIZ), false);
  assert.equal(isBizWebAuthorization(`${BIZ}/login?redirect_uri=${callback}`, PANEL, BIZ), false);
});

test("the held sign-in page keeps the return destination", () => {
  assert.equal(bizSignInPage(PANEL, null), `${PANEL}extensions/biz/sign-in?error=desktop_sign_in`);
  assert.equal(new URL(bizSignInPage(PANEL, "/work?a=1")).searchParams.get("return_to"), "/work?a=1");
});

test("a renewal asks Biz for consent again in the browser", async () => {
  for (const consent of [false, true]) {
    const pages: string[] = [];
    const w = world(
      { status: { status: 200, body: '{"connected":false}' }, afterCallback: { status: 200, body: '{"connected":true}' }, handoff: handoff("s1"), callback: { status: 200 } },
      async (page, redirect) => { pages.push(page); await signsIn("s1")(page, redirect); },
    );
    assert.equal(await bizPanelSession(PANEL, BIZ, w.deps, { reauthorize: true, consent }), "signed-in");
    assert.equal(new URL(pages[0]!).searchParams.get("prompt"), consent ? "consent" : null);
  }
});

type Reply = { status: number; body?: string; cookieChanged?: boolean };
const ok = (status: number) => status >= 200 && status < 300;

/** The panel's routes as the Biz extension answers them; the browser is a function of the authorize page. */
function world(routes: { status: Reply; afterCallback?: Reply; handoff?: Reply | ((redirect: string) => Reply); callback?: Reply; logout?: Reply }, browser: (page: string, redirect: string) => Promise<void>) {
  const calls: string[] = [];
  let redirect = "";
  let receivedCallback = false;
  let loggedOut = false;
  const deps: BizSessionDeps = {
    request: async (url, method, headers) => {
      const u = new URL(url);
      calls.push(`${method} ${u.pathname}${u.pathname.endsWith("/callback") ? u.search : ""}`);
      const reply = (r: Reply | undefined) => ({ status: r?.status ?? 404, body: r?.body ?? "" });
      if (u.pathname === "/api/ext/biz/profile/status") {
        return reply(receivedCallback ? routes.afterCallback ?? routes.status : loggedOut ? { status: 200, body: '{"connected":false}' } : routes.status);
      }
      if (u.pathname === "/api/ext/biz/profile/logout") {
        const answer = routes.logout ?? { status: 200 };
        loggedOut = ok(answer.status);
        return reply(answer);
      }
      if (u.pathname === "/api/ext/biz/profile/handoff") {
        redirect = u.searchParams.get("redirect_uri") ?? "";
        return reply(typeof routes.handoff === "function" ? routes.handoff(redirect) : routes.handoff);
      }
      return reply(undefined);
    },
    finishCallback: async (url) => {
      const u = new URL(url);
      calls.push(`GET ${u.pathname}${u.search}`);
      receivedCallback = routes.callback?.status === 200;
      return { status: routes.callback?.status ?? 404, cookieChanged: routes.callback?.cookieChanged ?? receivedCallback };
    },
    loopback: (expected) => loopback({ state: expected, timeoutMs: 2000, page: (ok) => (ok ? "done" : "failed") }),
    openBrowser: (page) => browser(page, redirect),
  };
  return { deps, calls };
}

const handoff = (state = "s1") => ({ status: 200, body: JSON.stringify({ url: `${BIZ}/oauth/authorize?state=${state}`, state }) });
/** The person's browser: Biz signs them in and sends the code to the app's loopback. */
const signsIn = (state: string, code = "c1") => async (page: string, redirect: string) => {
  assert.ok(page.startsWith(`${BIZ}/oauth/authorize`));
  void fetch(`${redirect}?state=${state}&code=${code}`);
};

test("a window that already has the Biz session opens the panel without the browser", async () => {
  const w = world({ status: { status: 200, body: '{"connected":true}' } }, async () => assert.fail("no browser"));
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "already");
  assert.deepEqual(w.calls, ["GET /api/ext/biz/profile/status", "GET /api/panel-access"]);
});

test("a session whose Biz consent expired is renewed in the browser, never kept as it is", async () => {
  const w = world({ status: { status: 200, body: '{"connected":true}' }, handoff: handoff(), callback: { status: 200 } }, signsIn("s1"));
  const request = w.deps.request;
  const deps: BizSessionDeps = {
    ...w.deps,
    request: async (url, method) => new URL(url).pathname === "/api/panel-access"
      ? { status: 200, body: '{"capabilities":[],"reauthorizeRequired":true}' }
      : request(url, method),
  };
  assert.equal(await bizPanelSession(PANEL, BIZ, deps), "signed-in");
  assert.ok(w.calls.indexOf("POST /api/ext/biz/profile/logout") < w.calls.indexOf("POST /api/ext/biz/profile/handoff"),
    "the stale session is revoked before the new authorization");
  assert.ok(!w.calls.includes("POST /api/ext/biz/profile/handoff/claim"));
});

test("the panel's explicit sign-in opens the browser even with an existing local session", async () => {
  const w = world({ status: { status: 200, body: '{"connected":true}' }, handoff: handoff(), callback: { status: 200 } }, signsIn("s1"));
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps, { reauthorize: true }), "signed-in");
  assert.ok(w.calls.includes("POST /api/ext/biz/profile/handoff"));
  assert.ok(!w.calls.includes("POST /api/ext/biz/profile/handoff/claim"));
  // Another account never inherits the previous one: its session is revoked before the browser opens.
  assert.ok(w.calls.indexOf("POST /api/ext/biz/profile/logout") < w.calls.indexOf("POST /api/ext/biz/profile/handoff"));
});

test("a panel without Biz-managed access, or with an extension older than the handoff, is left as it is", async () => {
  const none = world({ status: { status: 404 } }, async () => assert.fail("no browser"));
  assert.equal(await bizPanelSession(PANEL, BIZ, none.deps), "unsupported");
  const old = world({ status: { status: 200, body: '{"connected":false}' }, handoff: { status: 404 } }, async () => assert.fail("no browser"));
  assert.equal(await bizPanelSession(PANEL, BIZ, old.deps), "unsupported");
});

test("a new environment's panel claims the grant left at creation, without the browser", async () => {
  const w = world({ status: { status: 200, body: '{"connected":false}' } }, async () => assert.fail("no browser"));
  let claimed = false;
  const deps = Object.assign({}, w.deps, {
    claimSecret: async () => CLAIM_SECRET,
    request: async (url: string, method: "GET" | "POST", options?: { headers?: Record<string, string>; noRedirect?: boolean }) => {
      const path = new URL(url).pathname;
      if (path === "/api/ext/biz/profile/handoff/claim") {
        w.calls.push(`${method} ${path}`);
        assert.equal(new URL(url).origin, new URL(PANEL).origin);
        assert.equal(options?.noRedirect, true, "the secret-bearing request cannot follow a redirect");
        claimed = options?.headers?.["X-Fyso-Grant-Claim"] === CLAIM_SECRET;
        return { status: claimed ? 204 : 404, body: "" };
      }
      assert.equal(options?.headers, undefined, "the secret is only sent to the panel claim route");
      if (claimed && path === "/api/ext/biz/profile/status") {
        w.calls.push(`${method} ${path}`);
        return { status: 200, body: '{"connected":true}' };
      }
      return w.deps.request(url, method);
    },
  });
  assert.equal(await bizPanelSession(PANEL, BIZ, deps), "claimed");
  assert.deepEqual(w.calls, ["GET /api/ext/biz/profile/status", "POST /api/ext/biz/profile/handoff/claim", "GET /api/ext/biz/profile/status"]);
});

test("a local grant secret is never read for a non-panel target", async () => {
  const w = world({ status: { status: 200, body: '{"connected":false}' }, handoff: handoff() }, async () => assert.fail("untrusted target must not receive a claim secret"));
  let reads = 0;
  const deps = Object.assign({}, w.deps, { claimSecret: async () => { reads++; return CLAIM_SECRET; } });
  await bizPanelSession("https://attacker.example/", BIZ, deps);
  assert.equal(reads, 0);
  assert.ok(!w.calls.includes("POST /api/ext/biz/profile/handoff/claim"));
});

test("signs in once in the browser and brings the code to the extension's callback from the window", async () => {
  const w = world(
    { status: { status: 200, body: '{"connected":false}' }, afterCallback: { status: 200, body: '{"connected":true}' }, handoff: (redirect) => (assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/), handoff("s1")), callback: { status: 200 } },
    signsIn("s1", "the-code"),
  );
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "signed-in");
  assert.deepEqual(w.calls, ["GET /api/ext/biz/profile/status", "POST /api/ext/biz/profile/handoff", "GET /extensions/biz/oauth/callback?state=s1&code=the-code", "GET /api/ext/biz/profile/status"]);
});

test("an HTTP 200 login page is not proof the callback opened a session", async () => {
  const w = world({
    status: { status: 200, body: '{"connected":false}' },
    handoff: handoff(),
    callback: { status: 200, body: "<!doctype html><title>Sign in</title>", cookieChanged: false },
  }, signsIn("s1"));
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "failed");
});

test("explicit reauthorization cannot reuse an old cookie as proof of a new session", async () => {
  const w = world({
    status: { status: 200, body: '{"connected":true}' }, handoff: handoff(),
    callback: { status: 200, cookieChanged: false },
  }, signsIn("s1"));
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps, { reauthorize: true }), "failed");
});

test("a 502 at the callback can be followed by a fresh browser authorization", async () => {
  const routes = {
    status: { status: 200, body: '{"connected":false}' },
    handoff: handoff("first"),
    callback: { status: 502 },
    afterCallback: { status: 200, body: '{"connected":false}' },
  };
  const w = world(routes, async (page, redirect) => {
    const state = new URL(page).searchParams.get("state");
    await signsIn(state ?? "", state + "-code")(page, redirect);
  });
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "failed");
  routes.handoff = handoff("second");
  routes.callback = { status: 200 };
  routes.afterCallback = { status: 200, body: '{"connected":true}' };
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "signed-in");
  assert.deepEqual(w.calls.filter((call) => call.includes("/callback?")), [
    "GET /extensions/biz/oauth/callback?state=first&code=first-code",
    "GET /extensions/biz/oauth/callback?state=second&code=second-code",
  ]);
});

test("a code with another state never reaches the callback", async () => {
  const w = world({ status: { status: 200, body: "{}" }, handoff: handoff("s1"), callback: { status: 200 } }, signsIn("forged"));
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "cancelled");
  assert.ok(!w.calls.some((c) => c.includes("callback")));
});

test("an authorization page outside the environment's Biz is never opened", async () => {
  for (const url of ["https://evil.test/oauth/authorize?state=s1", `${BIZ}/other?state=s1`, "javascript:alert(1)"]) {
    const w = world({ status: { status: 200, body: "{}" }, handoff: { status: 200, body: JSON.stringify({ url, state: "s1" }) } }, async () => assert.fail("no browser"));
    assert.equal(await bizPanelSession(PANEL, BIZ, w.deps), "failed", url);
  }
  // Without a known Biz origin, only HTTPS.
  const http = world({ status: { status: 200, body: "{}" }, handoff: { status: 200, body: JSON.stringify({ url: "http://biz.test/oauth/authorize", state: "s1" }) } }, async () => assert.fail("no browser"));
  assert.equal(await bizPanelSession(PANEL, null, http.deps), "failed");
});

test("a refused callback and an unreachable panel are told apart", async () => {
  const refused = world({ status: { status: 200, body: "{}" }, handoff: handoff("s1"), callback: { status: 403 } }, signsIn("s1"));
  assert.equal(await bizPanelSession(PANEL, BIZ, refused.deps), "failed");
  const down = world({ status: { status: 0 } }, async () => assert.fail("no browser"));
  assert.equal(await bizPanelSession(PANEL, BIZ, down.deps), "unreachable");
});

test("switching accounts never opens the browser while the previous session is still there", async () => {
  // The extension refused or could not end the session (503, 500, no answer), or said it did while it is still connected.
  for (const logout of [{ status: 503 }, { status: 500 }, { status: 0 }, { status: 200, still: true }]) {
    const w = world({ status: { status: 200, body: '{"connected":true}' }, handoff: handoff(), callback: { status: 200 }, logout }, async () => assert.fail("no browser"));
    const deps: BizSessionDeps = logout.still
      ? { ...w.deps, request: async (url, method) => (url.endsWith("/profile/logout") ? (w.calls.push(`${method} /api/ext/biz/profile/logout`), { status: 200, body: "" }) : w.deps.request(url, method)) }
      : w.deps;
    assert.equal(await bizPanelSession(PANEL, BIZ, deps, { reauthorize: true }), "logout-failed", JSON.stringify(logout));
    assert.ok(w.calls.includes("POST /api/ext/biz/profile/logout"));
    assert.ok(!w.calls.some((call) => call.includes("/handoff") || call.includes("/callback")), "no hand-off, no callback");
  }
  // Retrying once the extension answers goes through.
  const routes = { status: { status: 200, body: '{"connected":true}' }, handoff: handoff(), callback: { status: 200 }, logout: { status: 503 } };
  const w = world(routes, signsIn("s1"));
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps, { reauthorize: true }), "logout-failed");
  routes.logout = { status: 200 };
  assert.equal(await bizPanelSession(PANEL, BIZ, w.deps, { reauthorize: true }), "signed-in");
});

test("an unreadable status after the logout is not a confirmed logout", async () => {
  // The logout answered 204, then the status check failed or answered something that is not `connected: false`.
  for (const after of [{ status: 503 }, { status: 500 }, { status: 0 }, { status: 200, body: "not json" }, { status: 200, body: "{}" }]) {
    const w = world({ status: { status: 200, body: '{"connected":true}' }, handoff: handoff(), callback: { status: 200 }, logout: { status: 204 } }, async () => assert.fail("no browser"));
    let loggedOut = false;
    const deps: BizSessionDeps = {
      ...w.deps,
      request: async (url, method) => {
        if (url.endsWith("/profile/logout")) loggedOut = true;
        if (loggedOut && url.endsWith("/profile/status")) {
          if (after.status === 0) throw new Error("network");
          return { status: after.status, body: after.body ?? "" };
        }
        return w.deps.request(url, method);
      },
    };
    assert.equal(await bizPanelSession(PANEL, BIZ, deps, { reauthorize: true }), "logout-failed", JSON.stringify(after));
    assert.ok(!w.calls.some((call) => call.includes("/handoff") || call.includes("/callback")), "no hand-off, no callback");
  }
});
