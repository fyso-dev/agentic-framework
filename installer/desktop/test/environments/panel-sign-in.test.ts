import assert from "node:assert/strict";
import { test } from "node:test";
import { authMode, authOrigin, bizReturnTarget, inPanelSite, isBizConnectionLogin, signInToPanel, type SignInDeps } from "../../src/environments/panel-sign-in.ts";
import type { PasswordRead } from "../../src/environments/password.ts";

const PANEL = "http://panel.demo-8500.localhost:8500";

function deps(over: Partial<SignInDeps> & { logins?: [string, string][] } = {}): SignInDeps & { logins: [string, string][]; reads: number } {
  const logins: [string, string][] = over.logins ?? [];
  const d = {
    logins,
    reads: 0,
    check: over.check ?? (async () => ({ status: 200, url: "http://auth.demo-8500.localhost:8500/login" })),
    password: over.password ?? (async (): Promise<PasswordRead> => (d.reads++, { kind: "read", password: "kfmt-pwze-rqsu-7dnx" })),
    login: over.login ?? (async (url: string, body: string) => (logins.push([url, body]), 200)),
    read: over.read ?? (async () => ({ status: 200, body: '{"version":1,"mode":"local"}' })),
  };
  return d;
}

test("the web login sits next to the panel, on the same port", () => {
  assert.equal(authOrigin(PANEL), "http://auth.demo-8500.localhost:8500");
  assert.equal(authOrigin("https://panel.example.org"), "https://auth.example.org");
  assert.equal(authOrigin("http://127.0.0.1:8500"), null);
  assert.equal(authOrigin("not a url"), null);
});

test("the environment's own site stays in the window; anything else goes to the browser", () => {
  assert.equal(inPanelSite(`${PANEL}/#/bots`, PANEL), true);
  assert.equal(inPanelSite("http://auth.demo-8500.localhost:8500/login", PANEL), true);
  assert.equal(inPanelSite("http://dagu.demo-8500.localhost:8500/", PANEL), true);
  assert.equal(inPanelSite("http://panel.other-8520.localhost:8520/", PANEL), false);
  assert.equal(inPanelSite("http://panel.demo-8500.localhost:8501/", PANEL), false);
  assert.equal(inPanelSite("http://evil.localhost:8500/?x=.demo-8500.localhost", PANEL), false);
  assert.equal(inPanelSite("https://fyso.biz/oauth", PANEL), false);
  assert.equal(inPanelSite("javascript:alert(1)", PANEL), false);
});

test("the Biz connection starts in the external browser, separate from the panel login", () => {
  assert.equal(isBizConnectionLogin("http://biz.demo-8500.localhost:8500/login", PANEL), true);
  assert.equal(isBizConnectionLogin("https://biz.example.org/login", "https://panel.example.org"), true);
  assert.equal(isBizConnectionLogin("http://auth.demo-8500.localhost:8500/login", PANEL), false);
  assert.equal(isBizConnectionLogin("http://biz.demo-8500.localhost:8500/callback", PANEL), false);
  assert.equal(isBizConnectionLogin("http://biz.demo-8500.localhost:8501/login", PANEL), false);
});

test("a Biz sign-in returns only to the environment's own pages", () => {
  assert.equal(bizReturnTarget("/work?a=1#/b", PANEL), `${PANEL}/work?a=1#/b`);
  assert.equal(bizReturnTarget("http://omb.demo-8500.localhost:8500/chat", PANEL), "http://omb.demo-8500.localhost:8500/chat");
  for (const value of [
    null, "", "//evil.test/x", "https://evil.test/", "javascript:alert(1)", "http://user:pw@panel.demo-8500.localhost:8500/",
    "http://panel.demo-8500.localhost:8501/", "/extensions/biz/sign-in", "/api/ext/biz/profile/login",
    "http://biz.demo-8500.localhost:8500/login",
  ]) assert.equal(bizReturnTarget(value, PANEL), null, String(value));
});

test("a session the panel already accepts is used as it is, without reading the password", async () => {
  const d = deps({ check: async () => ({ status: 200, url: `${PANEL}/` }) });
  assert.equal(await signInToPanel(PANEL, "admin", d), "already");
  assert.equal(d.reads, 0);
  assert.deepEqual(d.logins, []);
});

test("signed out (sent to the login page, or 401): signs in with the stored password through the login API", async () => {
  for (const check of [async () => ({ status: 200, url: "http://auth.demo-8500.localhost:8500/login?redirect_uri=x" }), async () => ({ status: 401, url: `${PANEL}/` })]) {
    const d = deps({ check });
    assert.equal(await signInToPanel(PANEL, "owner", d), "signed-in");
    assert.deepEqual(d.logins, [["http://auth.demo-8500.localhost:8500/api/user/login", JSON.stringify({ username: "owner", password: "kfmt-pwze-rqsu-7dnx" })]]);
  }
});

test("no stored password, a refusal or no answer leaves the web login to the person", async () => {
  for (const kind of ["not-stored", "shared", "failed"] as const) {
    assert.equal(await signInToPanel(PANEL, "admin", deps({ password: async () => ({ kind }) })), "no-password");
  }
  assert.equal(await signInToPanel(PANEL, "admin", deps({ password: async () => Promise.reject(new Error("mise")) })), "no-password");
  assert.equal(await signInToPanel(PANEL, "admin", deps({ login: async () => 401 })), "refused");
  assert.equal(await signInToPanel(PANEL, "admin", deps({ login: async () => Promise.reject(new Error("down")) })), "unreachable");
  assert.equal(await signInToPanel(PANEL, "admin", deps({ check: async () => Promise.reject(new Error("down")) })), "unreachable");
});

test("one authority per environment (D115): a managed gateway is never entered with the local password", async () => {
  const checks: string[] = [];
  const d = deps({
    read: async () => ({ status: 200, body: '{"version":1,"mode":"managed"}' }),
    check: async (url) => (checks.push(url), { status: 200, url: `${PANEL}/` }),
  });
  assert.equal(await signInToPanel(PANEL, "admin", d), "managed");
  assert.equal(d.reads, 0, "the password is not even read");
  assert.deepEqual(d.logins, []);
  assert.deepEqual(checks, [], "an existing local session is not taken as signed in");
});

test("the mode comes from the gateway; an older gateway is local; anything unexpected signs nobody in", async () => {
  const at: string[] = [];
  const reply = (status: number, body = "") => async (url: string) => (at.push(url), { status, body });
  assert.equal(await authMode(PANEL, reply(200, '{"version":1,"mode":"managed"}')), "managed");
  assert.equal(at[0], `${PANEL}/.well-known/fyso-auth`);
  assert.equal(await authMode(PANEL, reply(200, '{"version":1,"mode":"local"}')), "local");
  assert.equal(await authMode(PANEL, reply(404)), "local", "pre-D115 gateways only have the local login");
  for (const answer of [reply(200, '{"mode":"admin"}'), reply(200, "not json"), reply(200, "<div>"), reply(500), reply(401), reply(302), reply(0)]) {
    assert.equal(await authMode(PANEL, answer), null);
  }
  assert.equal(await authMode(PANEL, async () => Promise.reject(new Error("down"))), null);
  const d = deps({ read: reply(503) });
  assert.equal(await signInToPanel(PANEL, "admin", d), "unreachable");
  assert.deepEqual(d.logins, []);
  assert.equal(d.reads, 0);
});

test("a pre-D115 gateway behind the web login is local: signed out (redirected to the login) or signed in (the panel's HTML)", async () => {
  const LOGIN = "http://auth.demo-8500.localhost:8500/login?redirect_uri=x";
  const landing = (status: number, url: string) => async () => ({ status, url });
  // Signed out: Tinyauth redirects the unknown route to the web login (some clients see the redirect as status 0).
  for (const status of [302, 303, 307, 0]) {
    assert.equal(await authMode(PANEL, async () => ({ status, body: "" }), landing(200, LOGIN)), "local", String(status));
  }
  const signedOut = deps({ read: async () => ({ status: 302, body: "" }), check: landing(200, LOGIN) });
  assert.equal(await signInToPanel(PANEL, "admin", signedOut), "signed-in");
  assert.equal(signedOut.logins.length, 1);
  // Signed in: the panel's SPA answers the route with its HTML; the session is used as it is.
  for (const body of ["<!doctype html><html><head>", "\n<!DOCTYPE HTML>\n<html lang=\"es\">", "<html lang=\"es\">"]) {
    assert.equal(await authMode(PANEL, async () => ({ status: 200, body })), "local", body);
  }
  const signedIn = deps({ read: async () => ({ status: 200, body: "<!doctype html><html></html>" }), check: landing(200, `${PANEL}/`) });
  assert.equal(await signInToPanel(PANEL, "admin", signedIn), "already");
  assert.equal(signedIn.reads, 0);
  // Anything else is still not a mode: a redirect elsewhere, a failed landing, a client that cannot follow, no answer.
  for (const check of [landing(200, "https://evil.example/login"), landing(200, `${PANEL}/login`), landing(200, "http://auth.demo-8500.localhost:8500/"),
    landing(500, LOGIN), landing(0, LOGIN), async () => Promise.reject(new Error("down"))]) {
    assert.equal(await authMode(PANEL, async () => ({ status: 302, body: "" }), check), null);
  }
  assert.equal(await authMode(PANEL, async () => ({ status: 302, body: "" })), null, "no way to follow");
  assert.equal(await authMode("http://127.0.0.1:8500", async () => ({ status: 302, body: "" }), landing(200, LOGIN)), null, "no web login next to it");
  const down = deps({ read: async () => ({ status: 0, body: "" }), check: async () => Promise.reject(new Error("down")) });
  assert.equal(await signInToPanel(PANEL, "admin", down), "unreachable");
  assert.equal(down.reads, 0);
});

test("a local gateway that reports its mode still signs in with the stored password (regression)", async () => {
  const d = deps({ check: async () => ({ status: 401, url: `${PANEL}/` }) });
  assert.equal(await signInToPanel(PANEL, "admin", d), "signed-in");
  assert.equal(d.logins.length, 1);
});
