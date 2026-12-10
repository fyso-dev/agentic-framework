// The Fyso mod for the Herdr app (docs/herdr-shell.md): its pure helpers.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const modDir = path.join(__dirname, "..", "installer", "herdr", "mods", "fyso");
const load = () => import(pathToFileURL(path.join(modDir, "lib.js")).href);

test("registry path follows the desktop app's data folder", async () => {
  const { registryPath } = await load();
  assert.equal(registryPath("macos", "/h"), "/h/Library/Application Support/Fyso/environments.json");
  assert.equal(registryPath("linux", "/h"), "/h/.config/Fyso/environments.json");
  assert.equal(registryPath("linux", "/h", { XDG_CONFIG_HOME: "/x" }), "/x/Fyso/environments.json");
  assert.equal(registryPath("macos", "/h", { FYSO_HOME: "/f" }), "/f/environments.json");
  assert.equal(registryPath("windows", "/h"), null);
});

test("registry: environments, skipped invalid entries, corrupt and newer files", async () => {
  const { parseRegistry } = await load();
  assert.deepEqual(parseRegistry(null), { environments: [] });
  assert.deepEqual(parseRegistry("{"), { error: "corrupt" });
  assert.deepEqual(parseRegistry('{"version":3,"environments":[]}'), { error: "newer" });
  const text = JSON.stringify({
    version: 2,
    environments: [
      { id: "a", name: "Local", folder: "/p/local/", port: 8400, origin: { kind: "local" } },
      { id: "b", name: "Biz", folder: "/p/biz", port: 8420, origin: { kind: "biz", bizUrl: "https://fyso.biz" } },
      { id: "c", name: "Wsl", folder: "/srv/wsl-project", port: 8440, distribution: "Ubuntu", origin: { kind: "local" } },
      { id: "d", name: "Broken", folder: "/p/x" },
    ],
  });
  const { environments } = parseRegistry(text);
  assert.deepEqual(environments.map((e) => [e.id, e.folder, e.biz, e.distribution]), [
    ["a", "/p/local", false, null],
    ["b", "/p/biz", true, null],
    ["c", "/srv/wsl-project", false, "Ubuntu"],
  ]);
});

test("project info: slug, panel address and socket as the desktop app derives them", async () => {
  const { projectInfo, answer } = await load();
  const e = { folder: "/p/my-folder", port: 8430 };
  assert.deepEqual(projectInfo(e, "project_slug: test2\nweb_domain: null\n", null), {
    slug: "test2",
    panelUrl: "http://panel.test2-8430.localhost:8430",
    urls: {
      panel: "http://panel.test2-8430.localhost:8430",
      dagu: "http://dagu.test2-8430.localhost:8430",
      omb: "http://omb.test2-8430.localhost:8430",
    },
    engine: null,
    socket: "/tmp/fyso-test2-8430.sock",
  });
  assert.equal(projectInfo(e, null, null).slug, "my-folder");
  assert.equal(projectInfo(e, "project_slug: a\nweb_domain: 'acme.example'\n", null).panelUrl, "http://panel.acme.example:8430");
  const recorded = JSON.stringify({ urls: { panel: "https://panel.acme.example" } });
  assert.equal(projectInfo(e, "project_slug: a\n", recorded).panelUrl, "https://panel.acme.example");
  assert.equal(projectInfo(e, "project_slug: a\n", "{bad").panelUrl, "http://panel.a-8430.localhost:8430");
  assert.equal(answer("project_name: \"Mi proyecto\" # comment\n", "project_name"), "Mi proyecto");
});

test("legacy gateway metadata and effective mise settings determine public addresses", async () => {
  const { projectInfo } = await load();
  const environment = { folder: "/p/test2", port: 8430 };
  const answers = "project_slug: test2\nengine: codex\n";
  const legacy = JSON.stringify({ urls: {
    dagu: "http://dagu.localhost:8430",
    omb: "http://omb.localhost:8430",
  } });
  const info = projectInfo(environment, answers, legacy);
  assert.equal(info.panelUrl, "http://panel.localhost:8430");
  assert.equal(info.urls.omb, "http://omb.localhost:8430");
  assert.equal(info.engine, "codex");
  const current = projectInfo(environment, answers, null, { domain: "example.test", scheme: "https", engine: "pi" });
  assert.equal(current.panelUrl, "https://panel.example.test");
  assert.equal(current.urls.dagu, "https://dagu.example.test");
  assert.equal(current.engine, "pi");
});

test("stack state from process-compose's process list", async () => {
  const { stackState } = await load();
  const list = (...data) => JSON.stringify({ data });
  assert.equal(stackState(7, ""), "stopped");
  assert.equal(stackState(0, "nope"), "stopped");
  assert.equal(stackState(0, list()), "stopped");
  assert.equal(stackState(0, list({ status: "Running", is_ready: "Ready" }, { status: "Disabled" })), "running");
  assert.equal(stackState(0, list({ status: "Running", has_ready_probe: false })), "running");
  assert.equal(stackState(0, list({ status: "Running", is_ready: "Not Ready", has_ready_probe: true })), "starting");
  assert.equal(stackState(0, list({ status: "Launching" })), "starting");
  assert.equal(stackState(0, list({ status: "Completed", exit_code: 0 })), "running");
  assert.equal(stackState(0, list({ status: "Completed", exit_code: 1 })), "failed");
  assert.equal(stackState(0, list({ status: "Running", is_ready: "Ready" }, { status: "Error" })), "failed");
});

test("project agent roles use herdr-core's template format", async () => {
  const { parseRole, withProjectEnv } = await load();
  const role = parseRole("revisor", "---\ndescription: Revisión de solo lectura\ncommand: claude --model opus\n---\nSos un revisor.\nNo edites archivos.\n");
  assert.deepEqual(role, {
    name: "revisor",
    description: "Revisión de solo lectura",
    argv: ["claude", "--model", "opus"],
    instructions: "Sos un revisor.\nNo edites archivos.",
  });
  assert.equal(parseRole("x", "no header"), null);
  assert.equal(parseRole("x", "---\ndescription: d\n---\nbody"), null);
  assert.deepEqual(withProjectEnv(["codex"]), ["mise", "exec", "--", "codex"]);
});

test("spaces and agents are grouped by environment folder", async () => {
  const { inFolder, agentSummary } = await load();
  assert.equal(inFolder("/p/env", "/p/env"), true);
  assert.equal(inFolder("/p/env/project/", "/p/env"), true);
  assert.equal(inFolder("/p/env-2", "/p/env"), false);
  const agents = [
    { space: "s1", status: "working" },
    { space: "s1", status: "blocked" },
    { space: "s2", status: "working" },
    { space: "s1", status: "done" },
  ];
  assert.deepEqual(agentSummary(agents, new Set(["s1"])), { blocked: 1, working: 1, done: 1, idle: 0 });
});

test("strings: es by default, en for English locales, same keys in both", async () => {
  const { language, format } = await load();
  assert.equal(language("es_AR.UTF-8"), "es");
  assert.equal(language(""), "es");
  assert.equal(language("en_US.UTF-8"), "en");
  assert.equal(language("en"), "en");
  assert.equal(format("{n} trabajando", { n: 2 }), "2 trabajando");
  const es = JSON.parse(fs.readFileSync(path.join(modDir, "locales", "es.json"), "utf8"));
  const en = JSON.parse(fs.readFileSync(path.join(modDir, "locales", "en.json"), "utf8"));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort());
  // Every key the view asks for exists.
  const main = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  for (const [, key] of main.matchAll(/this\.t\("([\w.]+)"/g)) assert.ok(key in es, `missing string ${key}`);
});

test("Dagu status mapping preserves partial, active and unknown outcomes", async () => {
  const { workflowStatus } = await load();
  for (const status of ["running", "queued", "waiting"]) assert.equal(workflowStatus(status), "running");
  for (const status of ["failed", "aborted", "rejected", "cancelled"]) assert.equal(workflowStatus(status), "failed");
  assert.equal(workflowStatus("succeeded"), "completed");
  assert.equal(workflowStatus("partially_succeeded"), "partial");
  assert.equal(workflowStatus("not_started"), "never");
  assert.equal(workflowStatus(undefined), "never");
  assert.equal(workflowStatus("other"), "unknown");
});

test("only project-owned workflows appear, excluding reserved prefixes", async () => {
  const { projectWorkflows } = await load();
  const hello = { name: "hello", owner: "project", runnable: true };
  const needsInput = { name: "needs-input", owner: "project", runnable: false };
  assert.deepEqual(projectWorkflows([hello, needsInput,
    { name: "fyso-check", owner: "project" }, { name: "ext-demo", owner: "project" },
    { name: "linked", owner: "framework" }, { name: null, owner: "project" }]), [hello, needsInput]);
  assert.deepEqual(projectWorkflows(null), []);
});

test("OpenMausBot roster uses names and exposes only the native ID and mapped state", async () => {
  const { botRoster } = await load();
  const rows = botRoster({ bots: [
    { id: "a", name: "Chief", title: "A description", activity: "waiting-on-you", busy: true },
    { id: "b", name: "Builder", busy: true },
    { id: "c", name: "Reviewer", waitingForTeammates: true },
    { id: "d", name: "MausBot" },
    { id: "-flag", name: "Invalid" },
  ] });
  assert.deepEqual(rows.map(({ id, name, state }) => ({ id, name, state })), [
    { id: "a", name: "Chief", state: "blocked" }, { id: "b", name: "Builder", state: "working" },
    { id: "c", name: "Reviewer", state: "waiting" }, { id: "d", name: "MausBot", state: "idle" },
  ]);
  assert.equal(rows[0].title, "A description");
  assert.equal(rows[1].title, null);
  assert.equal(botRoster({ ok: false }), null);
  assert.deepEqual(botRoster({ bots: [] }), []);
});

test("consumption uses the current UTC month and preserves zero and unknown separately", async () => {
  const { monthlyUsage } = await load();
  const utc = new Date("2026-12-01T00:00:00Z");
  const usage = { totals: { turns: 0, input: 210, output: null, apiReportedUsd: 0,
    subscriptionEquivalentUsd: 1.2, estimatedApiUsd: -1, unclassifiedUsd: "2" } };
  assert.equal(monthlyUsage(null, utc), null);
  assert.equal(monthlyUsage({ from: "2026-11-01", usage }, utc), null);
  assert.deepEqual(monthlyUsage({ from: "2026-12-01", usage }, utc), {
    turns: 0, input: 210, output: null, api: 0, equivalent: 1.2, estimated: null, unclassified: null, daily: [],
  });
});

test("the documented role fixture loads as a project agent role", async () => {
  const { parseRole } = await load();
  const role = parseRole("project-reviewer", fs.readFileSync(
    path.join(__dirname, "fixtures", "herdr", "project-reviewer.md"), "utf8"));
  assert.deepEqual(role.argv, ["codex"]);
  assert.match(role.instructions, /Do not edit any files/);
});

test("a parameterless run requires a readable workflow with parameter defaults", async () => {
  const { workflowCanRun } = await load();
  assert.equal(workflowCanRun({}), true);
  assert.equal(workflowCanRun({ params: [{ NAME: "world" }] }), true);
  assert.equal(workflowCanRun({ params: { NAME: "world" } }), true);
  assert.equal(workflowCanRun({ params: "NAME=world" }), true);
  assert.equal(workflowCanRun({ params: ["NAME=world"] }), true);
  assert.equal(workflowCanRun({ params: ["NAME"] }), false);
  assert.equal(workflowCanRun({ params: { NAME: null } }), false);
  assert.equal(workflowCanRun({ params: { NAME: { required: true } } }), false);
  assert.equal(workflowCanRun({ paramSchema: "params.json" }), false);
  assert.equal(workflowCanRun(null), false);
});

test("setup readiness has distinct wording from workflow completion", async () => {
  const { setupStep } = await load();
  const es = JSON.parse(fs.readFileSync(path.join(modDir, "locales/es.json"), "utf8"));
  const en = JSON.parse(fs.readFileSync(path.join(modDir, "locales/en.json"), "utf8"));
  assert.equal(es[setupStep(true)], "Listo");
  assert.equal(es[setupStep(false)], "Pendiente");
  assert.equal(es[setupStep(undefined)], "Pendiente");
  assert.equal(en[setupStep(true)], "Ready");
  assert.equal(en[setupStep(false)], "Pending");
  assert.notEqual(setupStep(true), "state.completed");
});

test("bot merge keeps declaration order and adds unmatched live bots once", async () => {
  const { mergeBots } = await load();
  const renamed = { id: "builder", name: "Builder Live", state: "working" };
  const reviewer = { id: "123", name: "Reviewer", state: "blocked" };
  const added = { id: "extra", name: "Extra", state: "idle" };
  const declared = ["builder", "Reviewer", "Planned"].map((name) => ({ name }));
  assert.deepEqual(mergeBots(declared, [added, reviewer, renamed]), [
    renamed, reviewer, { name: "Planned", state: "unavailable" }, added,
  ]);
  assert.deepEqual(mergeBots([{ name: "Planned" }], null), [{ name: "Planned", state: "unavailable" }]);
  assert.deepEqual(mergeBots(undefined, [added]), [added]);
});

test("metric summary keeps zero usage, unavailable state and save progress distinct", async () => {
  const { metricSummary } = await load();
  const counts = { blocked: 2, working: 1 };
  assert.deepEqual(metricSummary("running", counts, { turns: 0 }, {
    status: "succeeded", finishedAt: "2026-12-06T13:00:00Z",
  }), { state: "running", ...counts, turns: 0, savedAt: "2026-12-06", saveState: "completed" });
  assert.deepEqual(metricSummary("stopped", counts, null, undefined), {
    state: "stopped", ...counts, turns: null, savedAt: null, saveState: "unknown",
  });
  assert.equal(metricSummary("running", counts, null, null).saveState, "never");
  assert.equal(metricSummary("running", counts, null, null, true).saveState, "running");
});

test("switcher follows changed spaces and retains explicit choices between changes", async () => {
  const { switcherState } = await load();
  const alpha = { id: "a", state: "stopped" };
  const beta = { id: "b", state: "running" };
  const projects = [alpha, beta];
  assert.equal(switcherState(projects, "b", "a", false), beta);
  assert.equal(switcherState(projects, "b", "a", true), alpha);
  assert.equal(switcherState(projects, "b", undefined, true), beta);
  assert.equal(switcherState(projects, "missing", "b", false), beta);
  assert.equal(switcherState(projects, undefined, undefined, false), alpha);
  assert.equal(switcherState([], "b", "a", true), undefined);
});

for (const installed of [true, false]) test(`Home actions open a focused tab in the owning space (chat installed: ${installed})`, async () => {
  const vm = require("node:vm");
  const commands = [];
  const notices = [];
  const project = { id: "a", folder: "/fixture", name: "Fixture", state: "running", panelUrl: "http://panel.fixture-8434.localhost:8434" };
  const owner = { id: "owner", folder: project.folder, tabs: [] };
  const other = { id: "other", folder: project.folder, active: true, tabs: [] };
  const sources = ["lib.js", "project.js", "main.js"].map((name) => fs.readFileSync(path.join(modDir, name), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "").replace("default class", "class"));
  const Fyso = vm.runInNewContext(sources.join("\n") + "\nFyso", {
    View: class {},
    Map, Set,
    appHome: () => "/app-home",
    shared: () => ({}), setShared() {}, localStorage: { setItem() {} },
    json: JSON.parse,
    randomUUID: () => "chat-id",
    readTextFile: async (file) => {
      assert.equal(file, "/app-home/mods/chat/config.json");
      return JSON.stringify({ host: "herdr-chat-host", providers: installed ? ["omb"] : ["pi"] });
    },
    exec: async (command, args, options) => {
      assert.equal(command, "mise");
      assert.deepEqual(Array.from(args.slice(0, 2)), ["exec", "--"]);
      assert.equal(options.cwd, project.folder);
      return { code: 0, stdout: "8434" };
    },
    spaces: () => [owner, other],
    panes: () => [],
    notify: (notice) => notices.push(notice),
    run(name, args) {
      commands.push({ name, args });
      if (name === "tab.new") owner.tabs.push({ id: String(commands.length), name: args.name });
    },
  });
  const view = new Fyso();
  view.spaceId = owner.id;
  view.projectSpaces = () => [other, owner];
  view.t = (key) => key;
  // Signed in with the chat app (app:omb) granted, as the gateway's access report says.
  view.accessOf = () => ({ state: "signed-in", capabilities: ["app:panel", "app:omb"] });
  const pending = [];
  const cx = { spawn: (job) => pending.push(job(cx)), sleep: async () => {} };
  view.openTab(cx, project, "logs · hello", vm.runInNewContext("(...a) => a", {})(
    ...["sh", "-c", "x", "log", "hello", "run-1", "actionUnavailable"]));
  view.openBotChat(cx, project, { id: "bot-1", name: "Builder" });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(commands.length, 2);
  for (const { name, args } of commands) {
    assert.equal(name, "tab.new");
    assert.equal(args.space, owner.id);
    assert.equal(args.folder, project.folder);
    assert.equal(args.focus, true);
  }
  const chat = commands[1].args;
  if (installed) {
    assert.equal(chat.name, "message · Builder");
    assert.equal(chat.mod, "chat");
    assert.equal(chat.props.provider, "omb");
    assert.equal(chat.props.cwd, project.folder);
    assert.equal(chat.props.chat, "c-chat-id");
    // OpenMausBot through the gateway's omb host with this environment's session, never its port.
    assert.deepEqual(Array.from(chat.props.agentArgs), ["--bot", "bot-1", "--url", "http://omb.fixture-8434.localhost:8434",
      "--cookie-jar", "/app-home/data/fyso/sessions/a.cookies", "--mise"]);
    assert.deepEqual(notices, []);
  } else {
    assert.deepEqual(Array.from(chat.argv.slice(-4)), ["message", "bot-1", "", "actionUnavailable"]);
    assert.equal(notices[0].title, "chatNeedsHerdrChat");
  }
  // Without app:omb the chat stays closed and the person is told why.
  view.accessOf = () => ({ state: "signed-in", capabilities: ["app:panel"] });
  const before = commands.length;
  view.openBotChat(cx, project, { id: "bot-1", name: "Builder" });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(commands.length, before);
  assert.equal(notices.at(-1).title, "access.locked");
});

test("opening a new remote environment starts a terminal only with framework:shell; without it Home opens as a window", async () => {
  const vm = require("node:vm");
  const sources = ["lib.js", "project.js", "main.js"].map((name) => fs.readFileSync(path.join(modDir, name), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "").replace("default class", "class"));
  for (const capabilities of [["app:panel"], ["app:panel", "framework:shell"]]) {
    const commands = [];
    const overlays = [];
    const notices = [];
    const project = { id: "r", folder: "/remote", name: "Remote", machine: "box", engine: "claude", state: "running" };
    const created = [];
    const Fyso = vm.runInNewContext(sources.join("\n") + "\nFyso", {
      View: class {},
      Map, Set,
      appHome: () => "/app-home",
      spaces: () => created,
      panes: () => created.flatMap((space) => space.tabs).filter((tab) => tab.mod).map((tab) => ({ tab: tab.id, mod: tab.mod })),
      notify: (notice) => notices.push(notice),
      openOverlay: (spec) => overlays.push(spec),
      closeOverlay: () => {},
      run(name, args) {
        commands.push({ name, args });
        // Herdr's space.new always starts a terminal: the given argv, else the machine's shell.
        if (name === "space.new") {
          created.push({ id: "space-r", name: args.name, folder: args.folder, machine: args.machine,
            tabs: [{ id: "terminal", index: 1, terminal: args.argv ?? ["$SHELL"] }] });
        }
        if (name === "tab.new") created[0].tabs.push({ id: "home", index: 2, mod: args.mod });
      },
    });
    const view = new Fyso();
    view.projectSpaces = () => created;
    view.t = (key) => key;
    view.accessOf = () => ({ state: "signed-in", capabilities, policy: {} });
    view.ensureAccess = async () => null;
    const pending = [];
    const cx = { spawn: (job) => pending.push(job(cx)), sleep: async () => {} };
    view.openProject(cx, project);
    while (pending.length) await Promise.all(pending.splice(0));
    if (capabilities.includes("framework:shell")) {
      const space = commands.find(({ name }) => name === "space.new").args;
      assert.equal(space.machine, "box");
      assert.deepEqual(Array.from(space.argv), ["mise", "exec", "--", "claude"]);
      const home = commands.find(({ name }) => name === "tab.new").args;
      assert.equal(home.mod, "fyso");
      assert.equal(home.props.part, "home");
      assert.deepEqual(overlays, []);
    } else {
      // No space, tab or terminal on the machine: Home is the mod's own view, in a window.
      assert.deepEqual(commands, []);
      assert.equal(created.length, 0);
      assert.equal(overlays.length, 1);
      assert.equal(overlays[0].mod, "fyso");
      assert.equal(overlays[0].props.part, "home");
      assert.equal(overlays[0].props.projectId, "r");
      assert.equal("spaceId" in overlays[0].props, false);
    }
    assert.deepEqual(notices, []);
  }
});

test("without framework:shell a viewer opens in a space that starts with the viewer, never a shell", async () => {
  const vm = require("node:vm");
  const sources = ["lib.js", "project.js", "main.js"].map((name) => fs.readFileSync(path.join(modDir, name), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "").replace("default class", "class"));
  for (const machine of [undefined, "box"]) {
    const commands = [];
    const notices = [];
    const created = [];
    const project = { id: "r", folder: "/env", name: "Env", machine, engine: "claude", state: "running",
      panelUrl: "http://panel.env-8434.localhost:8434" };
    const Fyso = vm.runInNewContext(sources.join("\n") + "\nFyso", {
      View: class {},
      Map, Set,
      commands: () => [],
      shared: () => null,
      setShared() {},
      localStorage: { getItem: () => null, setItem() {} },
      appHome: () => "/app-home",
      json: JSON.parse,
      readTextFile: async () => JSON.stringify({ host: "h", providers: ["omb"] }),
      randomUUID: () => "chat-id",
      spaces: () => created,
      panes: () => [],
      notify: (notice) => notices.push(notice),
      openOverlay: () => {},
      closeOverlay: () => {},
      run(name, args) {
        commands.push({ name, args });
        // Herdr's space.new always starts a terminal: the given argv, else the machine's shell.
        if (name === "space.new") created.push({ id: `s${created.length}`, name: args.name, folder: args.folder,
          machine: args.machine, tabs: [{ id: `t${created.length}`, name: "auto", terminal: args.argv ?? ["$SHELL"] }] });
        if (name === "tab.rename") created.flatMap((space) => space.tabs).find((tab) => tab.id === args.id).name = args.name;
      },
    });
    const view = new Fyso();
    view.projectSpaces = () => created.filter((space) => space.folder === project.folder);
    view.t = (key) => key;
    view.accessOf = () => ({ state: "signed-in", capabilities: ["app:panel", "app:omb", "framework:machine:read"], policy: {} });
    const pending = [];
    const cx = { spawn: (job) => pending.push(job(cx)), sleep: async () => {} };
    if (!machine) {
      // Home's process logs with no space open: the log viewer is the space's first process.
      view.openTab(cx, project, "logs · api", vm.runInNewContext("(...a) => a", {})("node", "services.mjs", "process-log", "api"));
      while (pending.length) await Promise.all(pending.splice(0));
      const space = commands.find(({ name }) => name === "space.new").args;
      assert.deepEqual(Array.from(space.argv), ["node", "services.mjs", "process-log", "api"]);
      assert.equal(space.folder, "/env");
      assert.equal(created[0].tabs[0].name, "logs · api");
    }
    view.openBotChat(cx, project, { id: "bot-1", name: "Builder" });
    while (pending.length) await Promise.all(pending.splice(0));
    const spacesNew = commands.filter(({ name }) => name === "space.new").map(({ args }) => args);
    for (const args of spacesNew) assert.ok(Array.isArray(args.argv) || args.argv?.length, "every new space starts with a viewer");
    if (machine) {
      // The remote chat's local companion space starts with the message helper, with no extra shell tab.
      assert.equal(spacesNew.length, 1);
      assert.equal(spacesNew[0].name, "Env (local)");
      assert.deepEqual(Array.from(spacesNew[0].argv.slice(-4)), ["message", "bot-1", "", "actionUnavailable"]);
      assert.equal(commands.some(({ name }) => name === "tab.new"), false);
      assert.equal(created[0].tabs.length, 1);
    } else {
      // The existing viewer space takes the chat as a tab: no second space, no shell.
      assert.equal(spacesNew.length, 1);
      const tab = commands.find(({ name }) => name === "tab.new")?.args;
      assert.equal(tab?.space, created[0].id);
      assert.ok(tab.argv || tab.mod);
    }
    assert.equal(notices.some((notice) => notice.title === "access.locked"), false);
  }
});

test("a remote environment's embedded page and GitHub board create the local companion space on first use", async () => {
  const vm = require("node:vm");
  const sources = ["lib.js", "project.js", "main.js"].map((name) => fs.readFileSync(path.join(modDir, name), "utf8")
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "").replace("default class", "class"));
  for (const open of ["page", "board"]) {
    const commands = [];
    const notices = [];
    const created = [];
    const modPanes = [];
    const project = { id: "r", folder: "/env", name: "Env", machine: "box", engine: "claude", state: "running",
      panelUrl: "https://panel.env.example" };
    const Fyso = vm.runInNewContext(sources.join("\n") + "\nFyso", {
      View: class {},
      Map, Set, JSON,
      commands: () => [{ name: "web.open" }],
      shared: () => null,
      setShared() {},
      localStorage: { getItem: () => null, setItem() {} },
      appHome: () => "/app-home",
      json: JSON.parse,
      spaces: () => created,
      panes: () => modPanes,
      notify: (notice) => notices.push(notice),
      openOverlay: () => {},
      closeOverlay: () => {},
      run(name, args) {
        commands.push({ name, args });
        if (name === "tab.new") {
          const tab = { id: `m${modPanes.length}`, name: args.name };
          created.find((space) => space.id === args.space).tabs.push(tab);
          modPanes.push({ mod: args.mod, tab: tab.id });
        }
        if (name === "space.new") created.push({ id: `s${created.length}`, name: args.name, folder: args.folder,
          machine: args.machine, tabs: [{ id: `t${created.length}`, name: "auto", terminal: args.argv ?? ["$SHELL"] }] });
        if (name === "tab.rename") created.flatMap((space) => space.tabs).find((tab) => tab.id === args.id).name = args.name;
      },
    });
    const view = new Fyso();
    view.platform = "darwin";
    view.t = (key) => key;
    view.routeOf = () => ({ id: "home" });
    const pending = [];
    const cx = { spawn: (job) => pending.push(job(cx)), sleep: async () => {} };
    if (open === "page") view.openEmbeddedPage(cx, project, { url: "https://ext.example/page", name: "Page" });
    else view.openGithubProject(cx, project);
    while (pending.length) await Promise.all(pending.splice(0));
    const spacesNew = commands.filter(({ name }) => name === "space.new").map(({ args }) => args);
    assert.equal(spacesNew.length, 1, open);
    assert.equal(spacesNew[0].name, "Env (local)");
    assert.equal(spacesNew[0].folder, "/app-home");
    assert.equal(spacesNew[0].machine, "");
    assert.ok(Array.isArray(spacesNew[0].argv) && spacesNew[0].argv.length, "the companion starts with a viewer, never a shell");
    const target = commands.find(({ name }) => name === (open === "page" ? "web.open" : "tab.new"))?.args;
    assert.equal(target?.space, created[0].id, open);
    assert.equal(notices.length, 0, open);
  }
});

test("design data: roster identity, usage days, elapsed time, chips and palette filter", async () => {
  const lib = await load();
  const [bot] = lib.botRoster({ bots: [{ id: "a", name: "Chief", title: "", description: "Does things", color: "chrome",
    mascotBody: "cursor", modelSelection: { model: "m-1" }, chiefOfStaff: true }] });
  assert.equal(bot.title, null);
  assert.equal(lib.botRole(bot), "Does things");
  assert.equal(lib.botRole({ chief: true, title: null, description: null }), "Chief of Staff");
  assert.equal(lib.botRole({ title: null, description: null }), null);
  assert.deepEqual([bot.model, bot.color, bot.mascotBody, bot.chief], ["m-1", "chrome", "cursor", true]);

  const now = new Date("2026-12-07T12:00:00Z");
  const days = lib.recentDays([{ day: "2026-12-07", turns: 4 }, { day: "2026-12-01", turns: 1 }], now);
  assert.equal(days.length, 7);
  assert.deepEqual([days[0].day, days[0].turns, days[6].day, days[6].turns, days[6].label], ["2026-12-01", 1, "2026-12-07", 4, "7"]);
  assert.deepEqual(lib.monthlyUsage({ from: "2026-12-01", usage: { totals: { turns: 3 } },
    daily: [{ day: "2026-12-02", turns: 3 }, { day: "bad", turns: 1 }] }, now).daily, [{ day: "2026-12-02", turns: 3 }]);

  const at = Date.parse("2026-12-07T12:00:00Z");
  assert.deepEqual(lib.elapsed("2026-12-07T11:59:30Z", at), { key: "ago.now", count: 0 });
  assert.deepEqual(lib.elapsed("2026-12-07T11:30:00Z", at), { key: "ago.minutes", count: 30 });
  assert.deepEqual(lib.elapsed("2026-12-07T09:00:00Z", at), { key: "ago.hours", count: 3 });
  assert.deepEqual(lib.elapsed("2026-12-05T12:00:00Z", at), { key: "ago.days", count: 2 });
  assert.equal(lib.elapsed("nope", at), null);
  assert.equal(lib.durationSeconds("2026-12-07T10:00:00Z", "2026-12-07T10:00:04Z"), 4);
  assert.equal(lib.durationSeconds(null, "x"), null);

  const local = new Date(2026, 11, 7, 18, 5);
  assert.deepEqual(lib.clockLabel(new Date(2026, 11, 7, 13, 42).toISOString(), local), { when: "today", time: "13:42", date: lib.clockLabel(new Date(2026, 11, 7, 13, 42).toISOString(), local).date });
  assert.equal(lib.clockLabel(new Date(2026, 11, 6, 9, 0).toISOString(), local).when, "yesterday");
  assert.equal(lib.clockLabel(new Date(2026, 10, 1, 9, 0).toISOString(), local).when, null);

  assert.deepEqual(["Claude Code", "OpenCode", "oh-my-pi", "Cursor", "Pi", "Grok"].map(lib.initials), ["CC", "OC", "OM", "Cu", "Pi", "Gr"]);
  const entries = [{ label: "Fyso: Abrir panel", words: "web" }, { label: "Fyso: Conversar con…", words: "bot" }];
  assert.deepEqual(lib.filterEntries(entries, "con bot").map((e) => e.label), ["Fyso: Conversar con…"]);
  assert.equal(lib.filterEntries(entries, "").length, 2);
  assert.deepEqual(lib.stoppedProcesses([{ name: "a", status: "Completed", exit_code: 1 }, { name: "b", status: "Running", is_ready: "Ready" },
    { name: "c", status: "Error" }, { name: "x y", status: "Error" }]), ["a", "c"]);
});

test("key bindings render as glyphs and layout keys never touch other layouts", async () => {
  const lib = await load();
  assert.equal(lib.formatShortcut("cmd-shift-p"), "⌘⇧P");
  assert.equal(lib.formatShortcut("cmd-,"), "⌘,");
  assert.equal(lib.formatShortcut("ctrl-alt-shift-escape", false), "Ctrl+Alt+⇧+Esc");
  const keys = [{ section: "global", keys: "cmd-n", action: "space.new" }, { section: "layout:fyso", keys: "cmd-n", action: "fyso.newAgent" },
    { section: "global", keys: "cmd-,", action: "app.settings" }];
  assert.equal(lib.bindingFor(keys, "fyso", "fyso.newAgent"), "cmd-n");
  assert.equal(lib.bindingFor(keys, "fyso", "app.settings"), "cmd-,");
  assert.equal(lib.bindingFor(keys, "fyso", "fyso.chat"), null);
  for (const action of Object.values(lib.LAYOUT_KEYS)) assert.match(action, /^fyso\.[a-zA-Z]+$/);
});

test("mascots: stable names, tint from the bot colour, neutral tone without one", async () => {
  const mascot = await import(pathToFileURL(path.join(modDir, "mascot.js")).href);
  const red = mascot.mascotSvg({ tint: mascot.botTint("red"), body: "cursor" });
  assert.match(red, /stop-color="#d94b52"/);
  assert.equal(mascot.botTint("nonsense"), null);
  assert.equal(mascot.botTint(null), null);
  assert.equal(mascot.mascotName({ body: "cursor", tint: "#D94B52" }), mascot.mascotName({ body: "cursor", tint: "#D94B52" }));
  assert.notEqual(mascot.mascotName({ tint: "#D94B52" }), mascot.mascotName({ tint: "#377FE6" }));
  assert.match(mascot.mascotSvg({ tint: "#B3BAC4", color: "chrome" }), /fill="#1e2833"/);
  assert.match(mascot.mascotSvg({ tint: mascot.OMB_COLORS.silver }), /#a8adb4/);
  assert.ok(mascot.mascotSvg({ body: "unknown-body" }).startsWith("<svg"));
});

test("themes: full ANSI palette, hex colours, the same keys in dark and light", () => {
  const dir = path.join(__dirname, "..", "installer", "herdr", "themes");
  const themes = ["fyso-dark", "fyso-light"].map((name) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), "utf8")));
  for (const theme of themes) {
    for (const key of ["background", "foreground", "selection", "cursor"]) assert.match(theme[key], /^#[0-9A-Fa-f]{6}$/);
    assert.equal(theme.ansi.length, 16);
    for (const color of theme.ansi) assert.match(color, /^#[0-9A-Fa-f]{6}$/);
    for (const color of Object.values(theme.colors)) assert.match(color, /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/);
  }
  assert.deepEqual(Object.keys(themes[0].colors).sort(), Object.keys(themes[1].colors).sort());
  assert.equal(themes[0].colors.accent, "#6C5CE7");
  assert.equal(themes[0].colors.surface, "#16181D");
});

test("layout: Fyso themes and toast mod exist, the sidebar keeps its id for layout.toggle", () => {
  const root = path.join(__dirname, "..", "installer", "herdr");
  const layout = JSON.parse(fs.readFileSync(path.join(root, "layouts", "fyso.json"), "utf8"));
  assert.deepEqual(layout.theme, { light: "fyso-light", dark: "fyso-dark" });
  assert.equal(layout.titlebar, "none");
  const frame = (function find(n) { return n.content?.pane ?? (n.children ?? []).map(find).find(Boolean); })(layout);
  assert.equal(frame.veil, 0.35);
  assert.equal(frame.header.reveal, "hover");
  assert.ok(fs.existsSync(path.join(root, "mods", layout.toast, "main.js")));
  const ids = [];
  (function walk(node) { ids.push(node.id); (node.children ?? []).forEach(walk); })(layout);
  for (const id of ["sidebar", "tabs", "main", "fyso-status"]) assert.ok(ids.includes(id), id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(layout.options.density.choices.map((c) => c.value), ["comfortable", "compact"]);
  // Every icon the code names ships with the mod.
  const code = ["main.js", "ui.js"].map((f) => fs.readFileSync(path.join(root, "mods", "fyso", f), "utf8")).join("\n")
    + fs.readFileSync(path.join(root, "mods", "fyso-toast", "main.js"), "utf8");
  const icons = new Set([...code.matchAll(/icon\("([a-z-]+)"/g)].map((m) => m[1]));
  for (const nav of code.matchAll(/icon: "([a-z-]+)"/g)) icons.add(nav[1]);
  for (const name of icons) assert.ok(fs.existsSync(path.join(root, "mods", "fyso", "icons", `${name}.svg`)), `icon ${name}`);
});

test("installer merges the layout keys without replacing an existing binding", () => {
  const { execFileSync } = require("node:child_process");
  const os = require("node:os");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-home-"));
  try {
    fs.writeFileSync(path.join(home, "keys.json"), JSON.stringify({ global: { "cmd-n": "space.new" }, "layout:fyso": { "cmd-k": "my.own" } }));
    fs.mkdirSync(path.join(home, "data", "herdr-chat"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "herdr-chat", "settings.json"), JSON.stringify({ language: "en", keep: 1 }));
    const run = () => execFileSync("bash", [path.join(__dirname, "..", "installer", "herdr", "install.sh")],
      { env: { ...process.env, HERDR_APP_HOME: home, NODE_NO_WARNINGS: "1", LANG: "es_AR.UTF-8" }, encoding: "utf8" });
    run();
    const keys = JSON.parse(fs.readFileSync(path.join(home, "keys.json"), "utf8"));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "data", "herdr-chat", "settings.json"), "utf8")), { language: "es", keep: 1 });
    assert.equal(keys.global["cmd-n"], "space.new");
    assert.equal(keys["layout:fyso"]["cmd-k"], "my.own");
    assert.equal(keys["layout:fyso"]["cmd-shift-p"], "fyso.palette");
    assert.equal(keys["layout:fyso"]["cmd-n"], "fyso.newAgent");
    for (const file of ["themes/fyso-dark.json", "themes/fyso-light.json", "layouts/fyso.json", "mods/fyso/icons/home.svg",
      "mods/fyso/ui.js", "mods/fyso/mascot.js", "mods/fyso-toast/main.js", "mods/fyso/LICENSES/lucide.txt"]) {
      assert.ok(fs.existsSync(path.join(home, file)), file);
    }
    const before = fs.readFileSync(path.join(home, "keys.json"), "utf8");
    run();
    assert.equal(fs.readFileSync(path.join(home, "keys.json"), "utf8"), before);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("numbers group by UI language and counts pick singular strings", async () => {
  const { formatNumber } = await load();
  assert.equal(formatNumber(1010070, "es"), "1.010.070");
  assert.equal(formatNumber(1010070, "en"), "1,010,070");
  assert.equal(formatNumber(1234, "es"), "1234");
  assert.equal(formatNumber(1234, "en"), "1,234");
  assert.equal(formatNumber(0, "es"), "0");
  assert.equal(formatNumber(12.5, "es"), "12,5");
  for (const lang of ["es", "en"]) {
    const strings = JSON.parse(fs.readFileSync(path.join(modDir, "locales", `${lang}.json`), "utf8"));
    for (const key of Object.keys(strings).filter((k) => k.endsWith(".one"))) {
      assert.ok(key.slice(0, -4) in strings, `${lang}: ${key} has no plural base`);
      assert.match(strings[key], /\{count\}/);
    }
    assert.match(strings["flowsSub.one"], /^\{count\} (flujo|workflow) /);
  }
});

test("mod imports: no duplicate bindings, and every local import is exported", async () => {
  for (const file of ["main.js", "ui.js", "project.js"]) {
    const source = fs.readFileSync(path.join(modDir, file), "utf8");
    const seen = new Set();
    for (const [, names, from] of source.matchAll(/^import\s+\{([^}]*)\}\s+from\s+"([^"]+)";/gm)) {
      const list = names.split(",").map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean);
      for (const name of list) {
        assert.ok(!seen.has(name), `${file}: ${name} imported twice`);
        seen.add(name);
      }
      if (["./lib.js", "./mascot.js"].includes(from)) {
        const exported = await import(pathToFileURL(path.join(modDir, from)).href);
        for (const name of names.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          assert.ok(name in exported, `${file}: ${from} does not export ${name}`);
        }
      }
    }
  }
});

// ---- identity and access through the gateway (docs/herdr-shell.md, "Identity and access") ----

test("access state: 204 is unmanaged, app:panel signs in, anything unknown fails closed", async () => {
  const { accessState } = await load();
  const ok = (data) => ({ status: 200, data });
  assert.equal(accessState({ access: { status: 204 } }), "unmanaged");
  assert.equal(accessState({ access: ok({ capabilities: ["app:panel"] }) }), "signed-in");
  assert.equal(accessState({ access: ok({ capabilities: [] }), biz: { connected: false } }), "signed-out");
  assert.equal(accessState({ access: ok({ capabilities: [] }), biz: { connected: false }, hadBizCookie: true }), "expired");
  assert.equal(accessState({ access: ok({ capabilities: [], reauthorizeRequired: true }) }), "expired");
  assert.equal(accessState({ access: ok({ capabilities: [] }), biz: { connected: true } }), "no-access");
  assert.equal(accessState({ access: ok({ capabilities: [] }), biz: { connected: true }, previous: "signed-in" }), "revoked");
  assert.equal(accessState({ access: ok({ capabilities: [] }), biz: { connected: false }, signedOut: true }), "signed-out");
  assert.equal(accessState({ access: { status: 401 } }), "expired");
  assert.equal(accessState({ access: { status: 401 }, signedOut: true }), "signed-out");
  for (const access of [{ status: 0 }, { status: 503 }, ok({ capabilities: "app:panel" }), ok(null), ok({ capabilities: [1] })]) {
    assert.equal(accessState({ access }), "unreachable");
  }
});

test("capabilities: the panel's exact names; host actions follow the freedom policy only when Biz sends one", async () => {
  const { allowed, hostAllowed, navAllowed } = await load();
  const unmanaged = { state: "unmanaged" };
  assert.equal(allowed(unmanaged, "workflow:x:run"), true);
  assert.equal(hostAllowed(unmanaged, "shell"), true);
  for (const state of ["signed-out", "expired", "unreachable", "checking", "no-access", "revoked"]) {
    assert.equal(allowed({ state, capabilities: ["app:panel", "workflow:x:run"] }, "workflow:x:run"), false);
    assert.equal(hostAllowed({ state, capabilities: ["app:panel"] }, "machine:read"), false);
  }
  const member = { state: "signed-in", policy: { preset: "cuidado" },
    capabilities: ["app:panel", "page:panel:bots", "action:workflows:list", "workflow:x:read", "framework:machine:read"] };
  assert.equal(allowed(member, "workflow:x:run"), false);
  assert.equal(allowed(member, "workflow:x:read"), true);
  assert.equal(hostAllowed(member, "machine:read"), true);
  assert.equal(hostAllowed(member, "machine:write"), false);
  assert.equal(hostAllowed(member, "shell"), false);
  assert.equal(hostAllowed({ ...member, capabilities: [...member.capabilities, "framework:shell:ask"] }, "shell"), true);
  assert.equal(hostAllowed({ ...member, policy: null }, "shell"), true);
  assert.deepEqual(["home", "bots", "flows", "processes", "logs", "usage"].filter((id) => navAllowed(member, id)),
    ["home", "bots", "flows", "processes", "logs"]);
});

const gatewayModule = () => import(pathToFileURL(path.join(modDir, "gateway.mjs")).href);

test("cookie jar: Netscape lines for the host, its parent domain, unexpired, HttpOnly included", async () => {
  const { cookieHeader } = await gatewayModule();
  const jar = [
    "# Netscape HTTP Cookie File",
    "#HttpOnly_.app-8520.localhost\tTRUE\t/\tFALSE\t0\tweb\tw1",
    "panel.app-8520.localhost\tFALSE\t/\tFALSE\t0\tprofile\tp1",
    ".app-8520.localhost\tTRUE\t/\tFALSE\t1\told\tgone",
    ".other.localhost\tTRUE\t/\tFALSE\t0\tforeign\tf",
  ].join("\n");
  assert.equal(cookieHeader(jar, "http://omb.app-8520.localhost:8520/api/bots"), "web=w1");
  assert.equal(cookieHeader(jar, "http://panel.app-8520.localhost:8520/x"), "web=w1; profile=p1");
  assert.equal(cookieHeader("", "http://panel.a.localhost/"), "");
});

test("gateway: a private jar per environment, never under an implicit home", async () => {
  const { gateway, sessionFiles } = await gatewayModule();
  assert.throws(() => sessionFiles(undefined, "a"));
  assert.throws(() => sessionFiles("/h", "../x"));
  const http = require("node:http");
  const os = require("node:os");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-herdr-home-"));
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, cookie: req.headers.cookie ?? "", origin: req.headers.origin });
    res.writeHead(200, { "Set-Cookie": "s=v; Path=/; HttpOnly", "Content-Type": "application/json" }).end('{"ok":true}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = server.address().port;
    const client = gateway({ home, id: "env-1", panel: `http://panel.fixture.localhost:${port}` });
    // curl resolves *.localhost itself; the request reaches the fake gateway on 127.0.0.1.
    // Ordinary requests only read the jar: concurrent helpers must not lose each other's cookies.
    await client.json("GET", "/api/panel-access");
    assert.equal(fs.existsSync(client.files.jar), false);
    // Session changes write it, one process at a time.
    assert.deepEqual(await client.writing(() => client.json("GET", "/api/panel-access")), { ok: true });
    assert.equal(fs.existsSync(`${client.files.jar}.lock`), false);
    await client.json("POST", "/api/x", { body: {} });
    assert.equal(seen[2].cookie, "s=v");
    assert.equal(seen[2].origin, undefined);
    assert.equal(fs.statSync(client.files.dir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(client.files.jar).mode & 0o777, 0o600);
    assert.ok(client.files.jar.startsWith(path.join(home, "data", "fyso", "sessions")));
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("forwarder: only its own bearer passes, the session cookie is added and Set-Cookie never returns", async () => {
  const { forward } = await gatewayModule();
  const http = require("node:http");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-forward-"));
  const jar = path.join(dir, "jar");
  let upstream;
  const server = http.createServer((req, res) => {
    upstream = { auth: req.headers.authorization, cookie: req.headers.cookie, host: req.headers.host };
    res.writeHead(200, { "Set-Cookie": "leak=1", "Content-Type": "text/plain" }).end("bots");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  fs.writeFileSync(jar, `#HttpOnly_.fixture.localhost\tTRUE\t/\tFALSE\t0\tweb\tw1\n`);
  const relay = await forward({ target: `http://omb.fixture.localhost:${port}`, jar });
  try {
    assert.equal((await fetch(`${relay.url}/api/bots`)).status, 401);
    assert.equal((await fetch(`${relay.url}/api/bots`, { headers: { authorization: "Bearer wrong" } })).status, 401);
    const answer = await fetch(`${relay.url}/api/bots`, { headers: { authorization: `Bearer ${relay.token}`, cookie: "x=forged" } });
    assert.equal(await answer.text(), "bots");
    assert.equal(answer.headers.get("set-cookie"), null);
    assert.deepEqual(upstream, { auth: undefined, cookie: "web=w1", host: `omb.fixture.localhost:${port}` });
  } finally {
    relay.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("forwarder: same-origin redirects stay on the relay and other origins are refused", async () => {
  const { forward } = await gatewayModule();
  const http = require("node:http");
  const server = http.createServer((req, res) => {
    const location = req.url === "/same"
      ? `http://omb.fixture.localhost:${server.address().port}/next?step=1`
      : "https://outside.example/next";
    res.writeHead(302, { Location: location }).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const relay = await forward({ target: `http://omb.fixture.localhost:${server.address().port}`, jar: "" });
  const options = { headers: { authorization: `Bearer ${relay.token}` }, redirect: "manual" };
  try {
    const same = await fetch(`${relay.url}/same`, options);
    assert.equal(same.status, 302);
    assert.equal(same.headers.get("location"), "/next?step=1");
    const outside = await fetch(`${relay.url}/outside`, options);
    assert.equal(outside.status, 502);
    assert.equal(outside.headers.has("location"), false);
  } finally {
    relay.close();
    server.close();
  }
});

test("forwarder: the next hop of an admitted redirect keeps the relay's origin", async () => {
  const { forward } = await gatewayModule();
  const http = require("node:http");
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url === "/a/start") {
      res.writeHead(302, { Location: ` http://omb.fixture.localhost:${server.address().port}/a/../b/next?step=1` }).end();
    } else if (req.url === "/b/next?step=1") {
      res.writeHead(302, { Location: "final" }).end();
    } else {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("done");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const relay = await forward({ target: `http://omb.fixture.localhost:${server.address().port}`, jar: "" });
  try {
    const answer = await fetch(`${relay.url}/a/start`, { headers: { authorization: `Bearer ${relay.token}` } });
    assert.equal(await answer.text(), "done");
    assert.equal(new URL(answer.url).origin, relay.url);
    assert.equal(answer.url, `${relay.url}/b/final`);
    assert.deepEqual(seen, ["/a/start", "/b/next?step=1", "/b/final"]);
  } finally {
    relay.close();
    server.close();
  }
});

test("forwarder: redirect and request-path validation keep every destination on the configured upstream", async () => {
  const { relayRedirect, relayTarget, gatewaySite } = await gatewayModule();
  const upstream = new URL("http://omb.fixture.localhost:8500");
  const request = new URL("/a/b?q=1", upstream);
  assert.equal(relayRedirect("http://omb.fixture.localhost:8500/a?b=1#c", request), "/a?b=1#c");
  assert.equal(relayRedirect("/a/b", request), "/a/b");
  // Relative references resolve against the request's upstream URL and come back as a normalized path.
  assert.equal(relayRedirect("next?x=1", request), "/a/next?x=1");
  assert.equal(relayRedirect("?page=2", request), "/a/b?page=2");
  assert.equal(relayRedirect("../up/./x", request), "/up/x");
  // Text the URL parser trims or folds still yields a relay path, never an absolute URL.
  assert.equal(relayRedirect(" http://omb.fixture.localhost:8500/a", request), "/a");
  assert.equal(relayRedirect("HTTP://OMB.fixture.localhost:8500/a", request), "/a");
  for (const bad of ["https://outside.example/", "//outside.example/x", " //outside.example/x", "/\\outside.example",
    "http://u:p@omb.fixture.localhost:8500/", "http://omb.fixture.localhost:9999/", "https://omb.fixture.localhost:8500/",
    "javascript:alert(1)", "/a\r\nSet-Cookie: x=1", "", undefined, ["/a"]]) {
    assert.equal(relayRedirect(bad, request), null, String(bad));
  }
  assert.equal(relayTarget("/api/bots?x=1", upstream).href, "http://omb.fixture.localhost:8500/api/bots?x=1");
  for (const bad of ["api", "//outside.example/x", "/\\outside.example", "http://outside.example/", "/a\nb"]) {
    assert.equal(relayTarget(bad, upstream), null, bad);
  }
  const panel = "https://panel.skalo.example";
  assert.equal(gatewaySite("https://auth.skalo.example/login", panel).hostname, "auth.skalo.example");
  assert.equal(gatewaySite("/next", panel, new URL("https://panel.skalo.example/a")).href, "https://panel.skalo.example/next");
  for (const bad of ["https://skalo.example.evil.test/", "https://evilskalo.example/", "ftp://panel.skalo.example/",
    "https://u:p@panel.skalo.example/", "//outside.example/", "https://panel.skalo.example\\@evil.test/"]) {
    assert.equal(gatewaySite(bad, panel, new URL(panel)), null, bad);
  }
});

test("forwarder: an absolute-form or spoofed request target never leaves for another host", async () => {
  const { forward } = await gatewayModule();
  const http = require("node:http");
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.url, req.headers.host]); res.end("ok"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const configured = `omb.fixture.localhost:${server.address().port}`;
  const relay = await forward({ target: `http://${configured}`, jar: "" });
  const relayPort = Number(new URL(relay.url).port);
  // Raw requests: fetch cannot send an absolute-form target or a foreign Host header.
  const send = (path, host) => new Promise((resolve, reject) => {
    const out = http.request({ host: "127.0.0.1", port: relayPort, path, setHost: false,
      headers: { authorization: `Bearer ${relay.token}`, host } }, (answer) => { answer.resume(); answer.on("end", () => resolve(answer.statusCode)); });
    out.on("error", reject);
    out.end();
  });
  try {
    assert.equal(await send("http://outside.example/steal", "outside.example"), 400);
    assert.equal(await send("//outside.example/steal", "outside.example"), 400);
    assert.deepEqual(seen, [], "nothing reached the upstream for a foreign target");
    assert.equal(await send("/api/bots?x=1", "outside.example"), 200);
    assert.deepEqual(seen, [["/api/bots?x=1", configured]], "the Host header is the configured upstream's");
  } finally {
    relay.close();
    server.close();
  }
});

test("forwarder: relative redirects become relay paths and protocol-relative ones are refused", async () => {
  const { forward } = await gatewayModule();
  const http = require("node:http");
  const server = http.createServer((req, res) => {
    const location = req.url === "/a/relative" ? "next?step=2" : "//outside.example/next";
    res.writeHead(302, { Location: location, "Set-Cookie": "leak=1" }).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const relay = await forward({ target: `http://omb.fixture.localhost:${server.address().port}`, jar: "" });
  const options = { headers: { authorization: `Bearer ${relay.token}` }, redirect: "manual" };
  try {
    const relative = await fetch(`${relay.url}/a/relative`, options);
    assert.equal(relative.status, 302);
    assert.equal(relative.headers.get("location"), "/a/next?step=2");
    assert.equal(relative.headers.get("set-cookie"), null);
    const outside = await fetch(`${relay.url}/protocol-relative`, options);
    assert.equal(outside.status, 502);
    assert.equal(outside.headers.has("location"), false);
  } finally {
    relay.close();
    server.close();
  }
});

test("forwarder: a removal that starts while the token renews sends nothing and answers 410", async () => {
  const { forward } = await gatewayModule();
  const http = require("node:http");
  const os = require("node:os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyso-forward-"));
  let reached = 0;
  const server = http.createServer((req, res) => { reached += 1; res.end("sent"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let alive = true;
  const relay = await forward({ target: `http://omb.fixture.localhost:${server.address().port}`, jar: path.join(dir, "jar"),
    admit: () => alive, bearer: async () => { alive = false; return "fresh"; } });
  try {
    const answer = await fetch(`${relay.url}/api/bots`, { headers: { authorization: `Bearer ${relay.token}` } });
    assert.equal(answer.status, 410);
    assert.equal(reached, 0);
  } finally {
    relay.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no direct service ports: the mod reaches Dagu, OpenMausBot and the setup glue only through the gateway", () => {
  for (const file of ["services.mjs", "project.js", "main.js", "session.mjs"]) {
    const text = fs.readFileSync(path.join(modDir, file), "utf8");
    for (const banned of ["FYSO_DAGU_PORT", "FYSO_OMB_PORT", "DAGU_MCP_AUTH", "FYSO_ADMIN_PASSWORD", "FYSO_CONNECTOR_SETUP", "/api/v1", "--port"]) {
      assert.ok(!text.includes(banned), `${file} uses ${banned}`);
    }
  }
});

test("shared sign-in files are the desktop app's own and stay dependency-free", () => {
  const desktop = path.join(__dirname, "..", "installer", "desktop", "src");
  const files = { "panel-sign-in.ts": "environments", "panel-biz-session.ts": "environments", "loopback.ts": "biz" };
  for (const [file, folder] of Object.entries(files)) {
    const linked = path.join(modDir, "shared", file);
    assert.equal(fs.realpathSync(linked), fs.realpathSync(path.join(desktop, folder, file)));
    const imports = [...fs.readFileSync(linked, "utf8").matchAll(/^import\s+(type\s+)?[^;]*from\s+"([^"]+)";/gm)];
    for (const [, typeOnly, from] of imports) assert.ok(typeOnly || from.startsWith("node:"), `${file} imports ${from}`);
  }
  const install = fs.readFileSync(path.join(modDir, "..", "..", "install.sh"), "utf8");
  assert.match(install, /shared=\(panel-sign-in\.ts panel-biz-session\.ts loopback\.ts\)/);
  assert.match(install, /cp -L/);
});
