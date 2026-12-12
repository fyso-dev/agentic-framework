import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { autoRedirect, projectInfo, readProjectInfo, signIn } from "../../src/environments/project.ts";
import type { Environment } from "../../src/registry/model.ts";
import { localEnvironment } from "../registry/helpers.ts";

const answers = (extra = "") => ["_commit: v0.1.13", "port_base: 8400", "project_name: Desk", "project_slug: desk", extra, ""].join("\n");

test("without a recorded panel URL the panel is the project's default local domain", () => {
  const info = projectInfo(localEnvironment("a", "/srv/desk", 8400), { answers: answers("web_domain: ''"), panelProject: null });
  assert.equal(info.panelUrl, "http://panel.desk-8400.localhost:8400");
  assert.equal(info.socket, "/tmp/fyso-desk-8400.sock");
  assert.equal(info.log, join("/srv/desk", ".data", "logs", "desktop.log"));
});

test("a configured web domain names the panel", () => {
  const info = projectInfo(localEnvironment("a", "/srv/desk", 8400), { answers: answers("web_domain: agents.example.test"), panelProject: null });
  assert.equal(info.panelUrl, "http://panel.agents.example.test:8400");
});

test("the panel URL the project recorded wins; a broken record is ignored", () => {
  const env = localEnvironment("a", "/srv/desk", 8400);
  const recorded = JSON.stringify({ urls: { panel: "http://panel.desk-8400.localhost:8400/" } });
  assert.equal(projectInfo(env, { answers: answers(), panelProject: recorded }).panelUrl, "http://panel.desk-8400.localhost:8400/");
  assert.equal(projectInfo(env, { answers: answers(), panelProject: "{" }).panelUrl, "http://panel.desk-8400.localhost:8400");
  const notWeb = JSON.stringify({ urls: { panel: "file:///etc/passwd" } });
  assert.equal(projectInfo(env, { answers: answers(), panelProject: notWeb }).panelUrl, "http://panel.desk-8400.localhost:8400");
});

test("legacy gateway metadata supplies the panel host and port", () => {
  const env = localEnvironment("a", "/srv/desk", 8430);
  const panelProject = JSON.stringify({ urls: { dagu: "http://dagu.localhost:8430", omb: "http://omb.localhost:8430" } });
  assert.equal(projectInfo(env, { answers: answers(), panelProject }).panelUrl, "http://panel.localhost:8430");
});

test("a project without answers falls back to its folder name for the socket", () => {
  const info = projectInfo(localEnvironment("a", "/srv/other", 8420), { answers: null, panelProject: null });
  assert.equal(info.socket, "/tmp/fyso-other-8420.sock");
});

// --- Signing in with Fyso Business (D99) ---

/** project/auth/tinyauth.yaml as fyso-ext-biz's connection hook leaves it (web-login.cjs openLogin on the template's file). */
const signedInWithBiz = readFileSync(join(import.meta.dirname, "fixtures", "tinyauth-sign-in-with-biz.yaml"), "utf8");
/** The template's file, as every project starts (no OAuth). */
const template = signedInWithBiz.replace(/\n {4}oauth:\n( {6}.*\n){2}/g, "\n").replace(/^oauth:\n {2}autoRedirect: fyso-biz\n/m, "");
const provider = "fyso-biz:\n  name: Fyso Business\n";
const bizEnvironment = { ...localEnvironment("b", "/srv/biz", 8420), origin: { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: null, account: null, projectId: "p1", projectName: "Demo" } } as unknown as Environment;

test("a Fyso Business environment whose login redirects to the extension's provider signs in with it", () => {
  assert.equal(signIn(bizEnvironment, { answers: null, panelProject: null, tinyauth: signedInWithBiz, bizProvider: provider }), "biz");
  assert.equal(projectInfo(bizEnvironment, { answers: null, panelProject: null, tinyauth: signedInWithBiz, bizProvider: provider }).signIn, "biz");
});

test("anything less keeps the password", () => {
  const cases: [string, Environment, string | null, string | null][] = [
    // brought with fyso-ext-biz v0.8.6: no redirect (its provider, if any, is the publication one)
    ["v0.8.6, no redirect", bizEnvironment, template, provider],
    ["v0.8.6, no provider", bizEnvironment, template, null],
    // the extension removed: the redirect stays in the project, the provider is gone
    ["extension removed", bizEnvironment, signedInWithBiz, null],
    ["the project chose another provider", bizEnvironment, signedInWithBiz.replace("autoRedirect: fyso-biz", "autoRedirect: github"), provider],
    ["no tinyauth.yaml", bizEnvironment, null, provider],
    // a local environment never offers less than its password, whatever its files say
    ["local", localEnvironment("a", "/srv/desk", 8400), signedInWithBiz, provider],
  ];
  for (const [name, environment, tinyauth, bizProvider] of cases) assert.equal(signIn(environment, { answers: null, panelProject: null, tinyauth, bizProvider }), "password", name);
});

test("autoRedirect is read in block style, quoted or not, and only at oauth's own level", () => {
  assert.equal(autoRedirect(signedInWithBiz), "fyso-biz");
  assert.equal(autoRedirect("oauth:\n  autoRedirect: \"fyso-biz\" # chosen by the hook\n"), "fyso-biz");
  assert.equal(autoRedirect("oauth:\r\n  # comment\r\n  autoRedirect: 'fyso-biz'\r\n"), "fyso-biz");
  assert.equal(autoRedirect(template), null);
  assert.equal(autoRedirect("apps:\n  panel:\n    autoRedirect: fyso-biz\n"), null, "not under oauth");
  assert.equal(autoRedirect("oauth:\n  providers:\n    x:\n      autoRedirect: fyso-biz\n"), null, "deeper than oauth's keys");
  assert.equal(autoRedirect("oauth: {autoRedirect: fyso-biz}\n"), null, "flow style: unknown, keeps the password");
  assert.equal(autoRedirect("#oauth:\n#  autoRedirect: fyso-biz\n"), null, "commented out");
});

test("the files are read from the project's folder only for a Fyso Business environment", async () => {
  const folder = await mkdtemp(join(tmpdir(), "fyso-signin-"));
  await mkdir(join(folder, "project", "auth"), { recursive: true });
  await mkdir(join(folder, "extensions", "biz"), { recursive: true });
  await writeFile(join(folder, "project", "auth", "tinyauth.yaml"), signedInWithBiz);
  await writeFile(join(folder, "extensions", "biz", "tinyauth.providers.yaml"), provider);
  assert.equal((await readProjectInfo({ ...bizEnvironment, folder } as Environment)).signIn, "biz");
  assert.equal((await readProjectInfo({ ...localEnvironment("a", folder, 8400) })).signIn, "password");
});
