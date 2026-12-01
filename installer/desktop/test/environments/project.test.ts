import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { projectInfo } from "../../src/environments/project.ts";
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

test("a project without answers falls back to its folder name for the socket", () => {
  const info = projectInfo(localEnvironment("a", "/srv/other", 8420), { answers: null, panelProject: null });
  assert.equal(info.socket, "/tmp/fyso-other-8420.sock");
});
