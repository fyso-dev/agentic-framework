import assert from "node:assert/strict";
import { test } from "node:test";
import { authOrigin, inPanelSite, isBizConnectionLogin, signInToPanel, type SignInDeps } from "../../src/environments/panel-sign-in.ts";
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
