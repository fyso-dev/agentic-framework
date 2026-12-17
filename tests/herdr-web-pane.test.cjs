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

/** main.js with Herdr's host API replaced by a fixture; `host` overrides any of it. */
function loadMod(host = {}) {
  const source = ["redactor.js", "remote-redactor.js", "lib.js", "project.js", "main.js"].map((name) => fs.readFileSync(path.join(dir, name), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "").replace("default class", "class"));
  return vm.runInNewContext(source.join("\n") + "\nFyso", {
    View: class {}, Map, Set, Promise, JSON, URL, Date,
    shared: () => ({}), setShared() {}, localStorage: { setItem() {} }, appHome: () => "/app",
    commands: () => [{ name: "web.open" }], spaces: () => [], panes: () => [],
    exec: () => { throw new Error("must not launch an app"); },
    randomUUID: () => "uuid", ...host,
  });
}

/** A view with a fixture translator and a cx whose jobs the test awaits. */
function fixtureView(Fyso, platform = "darwin") {
  const view = new Fyso();
  view.platform = platform;
  view.t = (key, values) => values?.name ? `${key}:${values.name}` : key;
  view.projects = [];
  const jobs = [];
  const cx = { spawn: (job) => jobs.push(job(cx)), sleep: async () => {} };
  const settle = async () => { while (jobs.length) await Promise.all(jobs.splice(0)); };
  return { view, cx, settle };
}

for (const platform of ["macos", "darwin"]) test(`Conversar on ${platform} opens a pane in the owning space, never an external app`, async () => {
  const calls = [], notices = [], jobs = [];
  const Fyso = loadMod({
    run: (name, args) => calls.push({ name, args }),
    notify: (notice) => notices.push(notice),
  });
  const view = new Fyso();
  view.platform = platform;
  view.t = (key) => key;
  view.projects = [];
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

test("Conversar without web.open keeps the authenticated fallback: herdr-chat with the environment's session", async () => {
  const calls = [], notices = [];
  const spaces = [{ id: "owning-space", name: "Fixture", folder: "/fixture", machine: null, active: true, tabs: [] }];
  const Fyso = loadMod({
    commands: () => [],
    spaces: () => spaces,
    readTextFile: async (file) => file === "/app/mods/chat/config.json" ? JSON.stringify({ host: "x", providers: ["omb"] }) : null,
    run: (name, args) => { calls.push({ name, args }); if (name === "tab.new") spaces[0].tabs.push({ id: "t1", name: args.name }); },
    notify: (notice) => notices.push(notice),
  });
  const { view, cx, settle } = fixtureView(Fyso);
  const project = { id: "fixture", name: "Fixture", folder: "/fixture", panelUrl: "http://panel.fixture.localhost:8430" };
  view.projects = [project];
  view.accessOf = () => ({ state: "signed-in", capabilities: ["app:omb", "app:panel"] });
  view.openBotChat(cx, project, { id: "bot-a", name: "Builder" });
  await settle();
  assert.equal(calls.some(({ name }) => name === "web.open"), false);
  const tab = calls.find(({ name }) => name === "tab.new");
  assert.equal(tab.args.space, "owning-space");
  assert.equal(tab.args.mod, "chat");
  assert.equal(tab.args.props.provider, "omb");
  const args = tab.args.props.agentArgs;
  assert.equal(args[args.indexOf("--url") + 1], "http://omb.fixture.localhost:8430");
  assert.equal(args[args.indexOf("--cookie-jar") + 1], "/app/data/fyso/sessions/fixture.cookies");
  assert.equal(notices.length, 0);
});

test("Conversar with web.open and no space or shell opens the original client in a pane and reuses it", async () => {
  const calls = [], notices = [];
  const spaces = [];
  const Fyso = loadMod({
    spaces: () => spaces,
    readTextFile: async () => null,
    run: (name, args) => {
      calls.push({ name, args });
      if (name === "space.new") spaces.push({ id: "holder", name: args.name, folder: args.folder, machine: args.machine, tabs: [{ id: "t0", name: "x" }] });
    },
    notify: (notice) => notices.push(notice),
  });
  const { view, cx, settle } = fixtureView(Fyso);
  const project = { id: "fixture", name: "Fixture", folder: "/fixture", panelUrl: "http://panel.fixture.localhost:8430" };
  view.projects = [project];
  // Chat allowed, no `framework:shell`: the pane's space holds no interactive shell.
  view.accessOf = () => ({ state: "signed-in", policy: true, capabilities: ["app:omb", "app:panel"] });
  view.openBotChat(cx, project, { id: "bot-a", name: "Builder" });
  await settle();
  assert.equal(notices.some(({ title }) => title.startsWith("spaceFailed")), false);
  const space = calls.find(({ name }) => name === "space.new");
  assert.ok(space, "a space without a shell holds the pane");
  assert.doesNotMatch(space.args.argv.join(" "), /services\.mjs message/, "never the message helper");
  const first = calls.filter(({ name }) => name === "web.open");
  assert.equal(first.length, 1);
  assert.equal(first[0].args.space, "holder");
  assert.equal(first[0].args.url, "http://omb.fixture.localhost:8430");
  assert.equal(first[0].args.cookieJar, "/app/data/fyso/sessions/fixture.cookies");
  // Opening the same bot again reuses the space and the pane key: no second space, same pane.
  view.openBotChat(cx, project, { id: "bot-a", name: "Builder" });
  await settle();
  assert.equal(calls.filter(({ name }) => name === "space.new").length, 1);
  const opens = calls.filter(({ name }) => name === "web.open");
  assert.equal(opens.length, 2);
  assert.equal(opens[1].args.space, "holder");
  assert.equal(opens[1].args.key, opens[0].args.key);
});

test("opening a thread without a space or shell uses the pane and keeps the thread id", async () => {
  const { calls, notices, spaces, host } = remoteHost();
  const { view, cx, settle } = fixtureView(loadMod(host));
  view.projects = [local];
  view.accessOf = () => ({ state: "signed-in", policy: true, capabilities: ["app:omb", "app:panel"] });
  view.openBotChat(cx, local, { id: "bot-a", name: "Builder" }, "thread-1");
  await settle();
  assert.deepEqual(notices, []);
  const open = calls.find(({ name }) => name === "web.open");
  assert.equal(open.args.space, spaces[0].id);
  assert.equal(open.args.name, "Builder · thread-1");
  assert.match(open.args.key, /:thread-open:uuid$/);
});

test("Conversar with web.open and no shell reuses an open space of the environment", async () => {
  const calls = [];
  const spaces = [{ id: "open-space", name: "Other", folder: "/fixture/sub", machine: null, active: false, tabs: [] }];
  const Fyso = loadMod({ spaces: () => spaces, run: (name, args) => calls.push({ name, args }), notify() {} });
  const { view, cx, settle } = fixtureView(Fyso);
  const project = { id: "fixture", name: "Fixture", folder: "/fixture", panelUrl: "http://panel.fixture.localhost:8430" };
  view.projects = [project];
  view.accessOf = () => ({ state: "signed-in", policy: true, capabilities: ["app:omb", "app:panel"] });
  view.openBotChat(cx, project, { id: "bot-a", name: "Builder" });
  await settle();
  assert.deepEqual(calls.map(({ name }) => name), ["web.open"]);
  assert.equal(calls[0].args.space, "open-space");
  assert.equal(calls[0].args.cookieJar, "/app/data/fyso/sessions/fixture.cookies");
});

/** A Herdr fixture that materializes space.new and tab.new as spaces, tabs and mod panes. */
function remoteHost() {
  const calls = [], notices = [], spaces = [], panes = [];
  let next = 0;
  const host = {
    spaces: () => spaces, panes: () => panes,
    run: (name, args) => {
      calls.push({ name, args });
      if (name === "space.new") spaces.push({ id: `s${++next}`, name: args.name, folder: args.folder, machine: args.machine, tabs: [{ id: `t${++next}`, name: "first" }] });
      if (name === "tab.new") {
        const tab = { id: `t${++next}`, name: args.name };
        spaces.find(({ id }) => id === args.space).tabs.push(tab);
        if (args.mod) panes.push({ tab: tab.id, mod: args.mod });
      }
    },
    notify: (notice) => notices.push(notice),
  };
  return { calls, notices, spaces, host };
}

const remote = { id: "remote-a", name: "Remote", folder: "/srv/remote", machine: "box", runtime: { scheme: "https" },
  panelUrl: "https://panel.remote.fixture.test", urls: {} };

test("SSH: the board opens on the first try, creating the local companion space, then reuses it", async () => {
  const { calls, notices, spaces, host } = remoteHost();
  const { view, cx, settle } = fixtureView(loadMod(host));
  view.projects = [remote];
  view.routeOf = () => ({ id: "home" });
  view.openGithubProject(cx, remote);
  await settle();
  assert.deepEqual(notices, []);
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].name, "Remote (local)");
  assert.equal(spaces[0].folder, "/app");
  assert.equal(spaces[0].machine, "");
  const holder = calls.find(({ name }) => name === "space.new").args.argv;
  assert.equal(holder.includes("bash") || holder.includes("zsh"), false);
  const tab = calls.find(({ name }) => name === "tab.new");
  assert.equal(tab.args.space, spaces[0].id);
  assert.equal(tab.args.mod, "fyso-github-project");
  calls.length = 0;
  view.openGithubProject(cx, remote);
  await settle();
  assert.deepEqual(calls.map(({ name }) => name), ["space.select", "tab.select"]);
});

test("SSH: an extension link with a public URL opens a pane on the first try in the companion space", async () => {
  const { calls, notices, spaces, host } = remoteHost();
  const { view, cx, settle } = fixtureView(loadMod(host));
  view.projects = [remote];
  view.openEmbeddedPage(cx, remote, { url: "https://ext.remote.fixture.test/page", name: "Docs", key: "docs" });
  await settle();
  assert.deepEqual(notices, []);
  assert.equal(spaces.length, 1);
  const open = calls.find(({ name }) => name === "web.open");
  assert.equal(open.args.space, spaces[0].id);
  assert.equal(open.args.url, "https://ext.remote.fixture.test/page");
  assert.equal(open.args.cookieJar, "/app/data/fyso/sessions/remote-a.cookies");
  view.openEmbeddedPage(cx, remote, { url: "https://ext.remote.fixture.test/other", name: "Other", key: "other" });
  await settle();
  assert.equal(spaces.length, 1, "the companion space is reused");
});

const local = { id: "local-a", name: "Local", folder: "/work/local", panelUrl: "http://panel.local.localhost:8430", urls: {} };
const noShell = () => ({ state: "signed-in", policy: true, capabilities: ["app:panel"] });

test("local without `framework:shell`: the board opens on the first try in a space with no shell, then reuses it", async () => {
  const { calls, notices, spaces, host } = remoteHost();
  const { view, cx, settle } = fixtureView(loadMod(host));
  view.projects = [local];
  view.routeOf = () => ({ id: "home" });
  view.accessOf = noShell;
  view.openGithubProject(cx, local);
  await settle();
  assert.deepEqual(notices, []);
  assert.equal(spaces.length, 1);
  assert.equal(spaces[0].folder, "/work/local");
  const holder = calls.find(({ name }) => name === "space.new").args.argv;
  assert.equal(holder[0], "sh");
  assert.equal(holder.includes("bash") || holder.includes("zsh") || holder.includes("claude"), false);
  const tab = calls.find(({ name }) => name === "tab.new");
  assert.equal(tab.args.space, spaces[0].id);
  assert.equal(tab.args.mod, "fyso-github-project");
  calls.length = 0;
  view.openGithubProject(cx, local);
  await settle();
  assert.deepEqual(calls.map(({ name }) => name), ["space.select", "tab.select"]);
});

test("local without `framework:shell`: an extension page opens a pane on the first try, reusing that space", async () => {
  const { calls, notices, spaces, host } = remoteHost();
  const { view, cx, settle } = fixtureView(loadMod(host));
  view.projects = [local];
  view.accessOf = noShell;
  view.openEmbeddedPage(cx, local, { url: "http://ext.local.localhost:8430/page", name: "Docs", key: "docs" });
  await settle();
  assert.deepEqual(notices, []);
  assert.equal(spaces.length, 1);
  const open = calls.find(({ name }) => name === "web.open");
  assert.equal(open.args.space, spaces[0].id);
  view.openEmbeddedPage(cx, local, { url: "http://ext.local.localhost:8430/other", name: "Other", key: "other" });
  await settle();
  assert.equal(spaces.length, 1, "the space is reused");
});

test("an extension page whose pane cannot open still opens in the browser", async () => {
  const opened = [];
  const { notices, host } = remoteHost();
  const { view, cx, settle } = fixtureView(loadMod({ ...host, run() {},
    exec: async (cmd, args) => { opened.push([cmd, ...args]); return { code: 0 }; } }));
  view.projects = [local];
  view.accessOf = noShell;
  view.openEmbeddedPage(cx, local, { url: "http://ext.local.localhost:8430/page", name: "Docs", key: "docs" });
  await settle();
  assert.deepEqual(opened, [["open", "http://ext.local.localhost:8430/page"]]);
  assert.equal(notices.some(({ title }) => title.startsWith("spaceFailed")), false);
});
