const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const dir = path.join(__dirname, "../installer/herdr/mods/fyso");

test("the web bootstrap selects the original OMB bot without exposing a host bridge", async () => {
  const { botWebPane } = await import(pathToFileURL(path.join(dir, "lib.js")).href);
  const config = botWebPane({ id: "environment-a", panelUrl: "https://panel.fixture.test" }, 'bot-"a');
  assert.equal(config.url, "https://omb.fixture.test");
  const window = {};
  vm.runInNewContext(config.script, { window, document: {
    documentElement: { appendChild() {} }, createElement: () => ({}),
  } });
  const received = [];
  window.ogb.onChatLink((value) => received.push(value));
  assert.deepEqual(received, ["openmausbot://bot/bot-%22a"]);
  assert.deepEqual(Object.keys(window.ogb), ["onChatLink"]);
  assert.equal(botWebPane({ id: "a", panelUrl: "http://127.0.0.1:8799" }, "bot"), null);
  assert.equal(botWebPane({ id: "a", panelUrl: "https://panel.fixture.test" }, "a/b"), null);
});

for (const platform of ["macos", "darwin"]) test(`Conversar on ${platform} opens a pane in the owning space, never an external app`, async () => {
  const calls = [], notices = [], jobs = [];
  const source = ["redactor.js", "remote-redactor.js", "lib.js", "project.js", "main.js"].map((name) => fs.readFileSync(path.join(dir, name), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "").replace("default class", "class"));
  const Fyso = vm.runInNewContext(source.join("\n") + "\nFyso", {
    View: class {}, Map, Set,
    shared: () => ({}), setShared() {}, localStorage: { setItem() {} }, appHome: () => "/app",
    commands: () => [{ name: "web.open" }],
    exec: () => { throw new Error("must not launch an app"); },
    run: (name, args) => calls.push({ name, args }),
    notify: (notice) => notices.push(notice),
  });
  const view = new Fyso();
  view.platform = platform;
  view.t = (key) => key;
  view.accessOf = () => ({ state: "signed-in", capabilities: ["app:omb", "app:panel"] });
  view.projectSpace = async () => ({ id: "owning-space" });
  const cx = { spawn: (job) => jobs.push(job(cx)) };
  const project = { id: "fixture", folder: "/fixture", panelUrl: "http://panel.fixture.localhost:8430" };
  view.openBotChat(cx, project, { id: "bot-a", name: "Builder" });
  await Promise.all(jobs.splice(0));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "web.open");
  assert.equal(calls[0].args.space, "owning-space");
  assert.equal(calls[0].args.url, "http://omb.fixture.localhost:8430");
  assert.equal(calls[0].args.name, "message · Builder");
  assert.equal(notices.length, 0);
  view.accessOf = () => ({ state: "signed-in", capabilities: ["app:panel"] });
  view.openBotChat(cx, project, { id: "bot-a", name: "Builder" });
  await Promise.all(jobs.splice(0));
  assert.equal(calls.length, 1);
  assert.equal(notices.at(-1).title, "access.locked");
});
