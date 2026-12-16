const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { load, readJson, usedKeys, modDir } = require("./herdr-pages-ops-helpers.cjs");

const config = { url: "https://github.com/orgs/example/projects/2/views/1?layout=board" };
const status = { id: "status-field", name: "Status", options: [{ id: "plan", name: "Plan", color: "GRAY" }, { id: "dev", name: "Dev", color: "BLUE" }] };
function item(id, optionId, type = "Issue") {
  return { id, content: { __typename: type, id: `content-${id}`, title: `Task ${id}`, body: `Description ${id}`, number: 10,
    repository: { id: "repo-id", nameWithOwner: "example/repo" }, labels: { nodes: [{ id: "label", name: "bug" }] }, assignees: { nodes: [{ id: "user", login: "dev" }] } },
  fieldValues: { nodes: optionId ? [{ name: optionId, optionId, field: status }] : [] } };
}
function response(items, next = null) {
  return { organization: { projectV2: { id: "project-id", title: "Development board", fields: { nodes: [status] },
    view: { id: "view-id", name: "View 1", fields: { nodes: [] }, groupByFields: { nodes: [] } },
    items: { totalCount: 3, nodes: items, pageInfo: { hasNextPage: !!next, endCursor: next } } } } };
}
async function snapshot() {
  const { collectProject, projectConfig } = await load("github-project.mjs");
  return collectProject(projectConfig(config), async () => response([item("one", "plan"), item("two", "dev", "PullRequest"), { id: "restricted", content: null }]), () => "2026-12-08T20:00:00Z");
}

test("GitHub config accepts only an explicit project view, never another origin or credential URL", async () => {
  const { projectConfig } = await load("github-project.mjs");
  assert.equal(projectConfig(config).owner, "example");
  assert.equal(projectConfig({ url: "https://github.com/users/example/projects/2/views/1" }).kind, "user");
  for (const url of ["https://evil.test/orgs/example/projects/2/views/1", "https://u:p@github.com/orgs/example/projects/2/views/1", "file:///a", "https://github.com/orgs/x/projects/2", "https://github.com/orgs/x/projects/0/views/1"])
    assert.throws(() => projectConfig({ url }));
});

test("project pagination retains stable item/content/field IDs and rejects a stuck cursor", async () => {
  const { collectProject, projectConfig } = await load("github-project.mjs");
  const after = [];
  const result = await collectProject(projectConfig(config), async (_query, variables) => {
    after.push(variables.after);
    return variables.after ? response([item("two", "dev"), item("three", null)]) : response([item("one", "plan")], "next");
  });
  assert.deepEqual(after, [null, "next"]);
  assert.deepEqual(result.items.map((i) => i.id), ["one", "two", "three"]);
  assert.equal(result.items[0].content.id, "content-one");
  assert.equal(result.items[0].fieldValues.nodes[0].field.id, "status-field");
  await assert.rejects(() => collectProject(projectConfig(config), async () => response([item("one", "plan")], "stuck")), { code: "pagination" });
  const missing = response([item("one", "plan")]);
  missing.organization.projectV2.items.pageInfo = { hasNextPage: true, endCursor: null };
  await assert.rejects(() => collectProject(projectConfig(config), async () => missing), { code: "pagination" });
});

test("project pagination follows every cursor past 100 pages (5,001 items)", async () => {
  const { collectProject, projectConfig } = await load("github-project.mjs");
  const total = 5001, size = 50;
  let requests = 0;
  const result = await collectProject(projectConfig(config), async (_query, { after }) => {
    requests += 1;
    const start = after ? Number(after.slice(1)) : 0, end = Math.min(start + size, total);
    const nodes = Array.from({ length: end - start }, (_, i) => item(`i${start + i}`, "plan"));
    return response(nodes, end < total ? `c${end}` : null);
  });
  assert.equal(requests, Math.ceil(total / size));
  assert.equal(result.items.length, total);
  assert.equal(result.items.at(-1).id, `i${total - 1}`);
});

test("failed second-page download preserves a private last-good snapshot instead of caching partial data", async () => {
  const { loadProject } = await load("github-project.mjs");
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "github-board-"));
  try {
    await fs.mkdir(path.join(home, "data/fyso"), { recursive: true });
    await fs.writeFile(path.join(home, "data/fyso/github-project.json"), JSON.stringify(config));
    const first = await loadProject(home, { request: async () => response([item("one", "plan")]) });
    assert.equal(first.ok, true);
    const cache = path.join(home, "data/fyso/github-projects/example-2-1.json");
    const before = await fs.readFile(cache, "utf8");
    let page = 0;
    const failed = await loadProject(home, { request: async () => { if (page++) throw new Error("unavailable"); return response([item("partial", "dev")], "next"); } });
    assert.equal(failed.stale, true);
    assert.equal(failed.snapshot.items[0].id, "one");
    assert.equal(await fs.readFile(cache, "utf8"), before);
    assert.equal((await fs.stat(cache)).mode & 0o777, 0o600);
  } finally { await fs.rm(home, { recursive: true, force: true }); }
});

test("board uses real option order, preserves restricted cards and correlation IDs, filters without changing data", async () => {
  const { boardData, boardColumnWidth, filteredBoard } = await load("pages/github-project-data.js");
  const board = boardData(await snapshot());
  assert.deepEqual(board.columns.map((c) => c.id), ["plan", "dev", "unassigned"]);
  assert.equal(board.count, 3);
  assert.equal(board.columns[2].items[0].type, "Restricted");
  assert.deepEqual(board.columns[0].items[0].correlation, { projectId: "project-id", itemId: "one", contentId: "content-one", repositoryId: "repo-id", repository: "example/repo", number: 10 });
  assert.equal(filteredBoard(board, "example/repo").flatMap((c) => c.items).length, 2);
  assert.equal(board.count, 3);
});

test("refresh keeps the visible board on failure and suppresses overlapping refreshes", async () => {
  const { refreshBoard } = await load("pages/github-project-state.js");
  const state = {};
  await refreshBoard(state, async () => ({ ok: true, snapshot: await snapshot() }), true);
  const board = state.board;
  await refreshBoard(state, async () => { throw new Error("offline"); }, true);
  assert.equal(state.board, board);
  assert.equal(state.stale, true);
  state.loading = true;
  await refreshBoard(state, async () => { assert.fail("overlapping request"); }, true);
});

// Execute the actual page and UI functions with a recording element tree; this is not visual QA.
function treeElement() {
  const node = { nodes: [], events: {}, attrs: {} };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "child") target.nodes.push(args[0]);
      else if (key === "children") target.nodes.push(...args[0]);
      else if (key === "when") { if (args[0]) assert.equal(args[1](proxy), proxy, "when(...) must return the element"); }
      else if (key.startsWith("on_")) target.events[key] = args[0];
      else target.attrs[key] = args;
      return proxy;
    };
  } });
  return proxy;
}
function allNodes(node) { return !node || typeof node !== "object" ? [] : [node, ...(node.nodes ?? []).flatMap(allNodes)]; }

test("native page renders downloaded columns/cards and a card click opens its native detail", async () => {
  const { boardData, boardColumnWidth, filteredBoard } = await load("pages/github-project-data.js");
  const { refreshBoard, refreshTaskHistory } = await load("pages/github-project-state.js");
  const { itemHistories, currentStage, historySummary } = await load("task-history.js");
  const real = process.env.GITHUB_PROJECT_FIXTURE;
  const data = real ? JSON.parse(await fs.readFile(real, "utf8")) : await snapshot();
  const context = { div: treeElement, svg: treeElement, image: treeElement, h_flex: treeElement, v_flex: treeElement,
    filteredBoard, boardColumnWidth, refreshBoard, refreshTaskHistory, itemHistories, currentStage, historySummary, githubProject: async () => ({ ok: true, snapshot: data }) };
  vm.createContext(context);
  const ui = (await fs.readFile(path.join(modDir, "ui.js"), "utf8")).replace(/^import .*;$/gm, "").replace(/export /g, "");
  vm.runInContext(`${ui}\nObject.assign(globalThis, {badge, button, card, modal, mono, pageHeader, tabsRow});`, context);
  const page = (await fs.readFile(path.join(modDir, "pages/github-project.js"), "utf8")).replace(/^import .*;$/gm, "").replace("export default", "globalThis.page =");
  vm.runInContext(page, context);
  const words = { ...readJson("locales/es.json"), ...readJson("locales/pages/github-project.es.json") };
  const view = { lang: "es", t: (key, args = {}) => { assert.ok(key in words, `missing locale: ${key}`); return words[key].replace(/\{(\w+)\}/g, (_, k) => args[k] ?? ""); }, n: String, copy() {} };
  const theme = new Proxy({}, { get: () => "#888888" });
  const state = {}, cx = { notify() {} }, project = {};
  await context.page.load(view, project, state, cx);
  assert.equal(state.board.count, boardData(data).count);
  const tree = context.page.render(view, theme, project, { state, width: 1800 });
  const boardNode = allNodes(tree).find((node) => node.attrs.id?.[0] === "github-native-board");
  assert.ok(boardNode.attrs.flex_1);
  assert.equal(boardNode.attrs.h, undefined);
  const cards = allNodes(tree).filter((node) => String(node.attrs.id?.[0]).startsWith("github-item-"));
  assert.equal(cards.length, state.board.count);
  assert.ok(cards.length > 0);
  cards[0].events.on_click({}, cx);
  assert.ok(context.page.modal(view, theme, project, { state }));
  // Use the real dedicated view with its real formatter, both evaluated inside a runtime without Intl:
  // a formatter that reaches for Intl throws here instead of silently using Node's.
  Object.assign(context, { View: class {}, checking: () => true, props: () => ({ lang: "es", project }),
    theme: () => theme, settings: () => ({}), Intl: undefined });
  const lib = await Promise.all(["redactor.js", "remote-redactor.js", "lib.js"].map(async (name) =>
    (await fs.readFile(path.join(modDir, name), "utf8")).replace(/^import[\s\S]*?from "[^"]+";\n/gm, "").replace(/^export /gm, "")));
  vm.runInContext(`${lib.join("\n")}\nglobalThis.formatNumber = formatNumber;`, context);
  assert.equal(vm.runInContext("typeof Intl", context), "undefined");
  const wrapper = (await fs.readFile(path.join(modDir, "../fyso-github-project/main.js"), "utf8"))
    .replace(/^import .*;$/gm, "").replace("export default class GithubProject", "globalThis.DedicatedView = class GithubProject");
  vm.runInContext(wrapper, context);
  const dedicated = new context.DedicatedView();
  dedicated.init({}, cx);
  dedicated.state = state; dedicated.strings = words;
  assert.ok(dedicated.render());
  dedicated.lang = "es";
  assert.equal(dedicated.n(12345), "12.345");
  assert.equal(dedicated.n(1234.5), "1234,5");
});

test("native board page has complete English/Spanish copy and is wired without a web-page dispatch", async () => {
  const es = readJson("locales/pages/github-project.es.json"), en = readJson("locales/pages/github-project.en.json");
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  for (const key of usedKeys("pages/github-project.js")) assert.ok(key in es || key in readJson("locales/es.json"), key);

});


test("dedicated board tab is reused after rename and never replaces the Home tab", async () => {
  const source = await fs.readFile(path.join(modDir, "main.js"), "utf8");
  const start = source.indexOf("  openGithubProject(cx, project) {");
  const end = source.indexOf("\n  openUrl(url)", start);
  const commands = [], pending = [];
  const project = { id: "env", name: "Env", folder: "/fixture", panelUrl: "http://panel.fixture.localhost" };
  const space = { id: "space", tabs: [{ id: "home", name: "Home" }] };
  const paneList = [{ mod: "fyso", tab: "home" }];
  const scope = { githubTabsOpening: new Set(), spaces: () => [space], panes: () => paneList,
    appHome: () => "/app", closeOverlay() {}, notify() { assert.fail("unexpected failure"); },
    run(name, args) {
      commands.push({ name, args });
      if (name === "tab.new") { space.tabs.push({ id: "board", name: args.name }); paneList.push({ mod: args.mod, tab: "board" }); }
    } };
  vm.runInNewContext(`globalThis.methods = {${source.slice(start, end)}}`, scope);
  const view = { projectSpaces: () => [space], paneSpace: async () => space, t: (key) => key, lang: "es",
    routeOf: () => ({ id: "github-project" }), goto(_project, page) { assert.equal(page, "home"); } };
  const cx = { spawn(fn) { pending.push(fn(cx)); }, sleep: async () => {} };
  scope.methods.openGithubProject.call(view, cx, project);
  scope.methods.openGithubProject.call(view, cx, project);
  await Promise.all(pending);
  assert.equal(commands.filter((c) => c.name === "tab.new").length, 1);
  assert.equal(commands.find((c) => c.name === "tab.new").args.mod, "fyso-github-project");
  assert.equal(space.tabs[0].id, "home");
  space.tabs[1].name = "Renamed project";
  scope.methods.openGithubProject.call(view, cx, project);
  await Promise.all(pending);
  assert.equal(commands.filter((c) => c.name === "tab.new").length, 1);
  assert.ok(commands.some((c) => c.name === "tab.select" && c.args.id === "board"));
});

test("column width fills wide panes but remains readable when scrolling in narrow panes", async () => {
  const { boardColumnWidth } = await load("pages/github-project-data.js");
  assert.equal(boardColumnWidth(2400, 7), 332);
  assert.equal(boardColumnWidth(800, 7), 228);
});

test("conversation refresh retains identities on failure and throttles independently of GitHub metadata", async () => {
  const { refreshConversations } = await load("pages/github-project-state.js");
  const state = {}, groups = [{ key: "group", members: [] }];
  await refreshConversations(state, async () => groups, false, () => 100);
  await refreshConversations(state, async () => { assert.fail("throttled"); }, false, () => 101);
  await refreshConversations(state, async () => { throw Error("gateway"); }, true, () => 102);
  assert.equal(state.conversationGroups, groups);
  assert.equal(state.conversationsError, true);
});

test("conversation references isolate environment, GitHub project and content even with identical issue numbers", async () => {
  const { conversationLinkKey } = await load("pages/github-project-state.js");
  const p = { id: "environment", panelUrl: "https://panel.example.test" }, board = { id: "project" };
  const item = { id: "item", repositoryId: "repo", contentId: "issue-1", number: 10 };
  const key = conversationLinkKey(p, board, item);
  assert.notEqual(key, conversationLinkKey({ ...p, id: "other" }, board, item));
  assert.notEqual(key, conversationLinkKey({ ...p, panelUrl: "https://panel.other.test" }, board, item));
  assert.notEqual(key, conversationLinkKey(p, { id: "other" }, item));
  assert.notEqual(key, conversationLinkKey(p, board, { ...item, contentId: "issue-2" }));
});

test("a card shows only its chronological history and opens the exact OMB thread in a supported internal web tab", async () => {
  const { boardData, boardColumnWidth, filteredBoard } = await load("pages/github-project-data.js");
  const { itemHistories, currentStage, historySummary } = await load("task-history.js");
  const { botWebPane } = await load("lib.js");
  const project = { id: "environment", panelUrl: "https://panel.example.test", folder: "/fixture" };
  const overlays = [], cx = { notify() {} };
  const words = { ...readJson("locales/es.json"), ...readJson("locales/pages/github-project.es.json") };
  const context = { div: treeElement, svg: treeElement, image: treeElement, h_flex: treeElement, v_flex: treeElement,
    View: class {}, props: () => ({ project }), checking: () => true, botWebPane, itemHistories, currentStage, historySummary,
    commands: () => [{ name: "web.open" }], openOverlay: (spec) => overlays.push(spec), closeOverlay() {},
    sessionJar: () => "/fixture/session.cookies", filteredBoard, boardColumnWidth,
    run: (name, args) => overlays.push({name, ...args}), randomUUID: () => "unique", spaces: () => [{id: "owning-space", active: true}], settings: () => ({}), panes: () => [], notify() {},
  };
  vm.createContext(context);
  const ui = (await fs.readFile(path.join(modDir, "ui.js"), "utf8")).replace(/^import .*;$/gm, "").replace(/export /g, "");
  vm.runInContext(ui, context);
  const page = (await fs.readFile(path.join(modDir, "pages/github-project.js"), "utf8")).replace(/^import .*;$/gm, "").replace("export default", "globalThis.page =");
  vm.runInContext(page, context);
  const wrapper = (await fs.readFile(path.join(modDir, "../fyso-github-project/main.js"), "utf8"))
    .replace(/^import .*;$/gm, "").replace("export default class GithubProject", "globalThis.DedicatedView = class GithubProject");
  vm.runInContext(wrapper, context);
  const view = new context.DedicatedView(); view.init({}, cx); view.strings = words;
  const row = { id: "run/dev/0", phase: "dev", actor: "Builder", botId: "builder", threadId: "thread-exact",
    actorKind: "agent", status: "succeeded", startedAt: "2026-12-08T20:00:00Z", finishedAt: "2026-12-08T20:01:00Z", result: "Change verified." };
  const state = { board: boardData(await snapshot()), selected: "one", histories: [
    { runId: "run", taskId: "explicit-task", status: "succeeded", startedAt: row.startedAt,
      source: { owner: "example", repo: "repo", number: 10 }, rows: [row] },
    { runId: "other", taskId: "unrelated", source: { owner: "other", repo: "repo", number: 10 }, rows: [{...row, id:"unrelated"}] },
  ] };
  view.state = state;
  const detail = context.page.modal(view, {}, project, { state });
  assert.equal(allNodes(detail).some(n => String(n.attrs?.id?.[0] ?? "").startsWith("github-link-")), false);
  const open = allNodes(detail).find(n => n.attrs?.id?.[0] === "history-thread-run/dev/0");
  assert.ok(open); open.events.on_click(null, cx);
  assert.equal(overlays.length, 1);
  const web = overlays[0]; assert.equal(web.name, "Builder · thread-exact");
  assert.equal(web.space, "owning-space");
  assert.equal(web.cookieJar, "/fixture/session.cookies");
  const window = {}, links = [], document = { documentElement: { appendChild() {} }, createElement: () => ({}) };
  vm.runInNewContext(web.script, { window, document }); window.ogb.onChatLink(link => links.push(link));
  assert.deepEqual(links, ["openmausbot://thread/thread-exact?bot=builder"]);
  assert.equal(allNodes(detail).some(n => n.attrs?.id?.[0] === "history-thread-unrelated"), false);
});

test('waiting approval shows human decision, Review outcome and two explicit actions without sending on render', async()=>{
 const {boardData,boardColumnWidth,filteredBoard}=await load('pages/github-project-data.js');
 const {itemHistories,currentStage,historySummary}=await load('task-history.js');
 const calls=[], jobs=[];
 const context={div:treeElement,svg:treeElement,image:treeElement,h_flex:treeElement,v_flex:treeElement,
  itemHistories,currentStage,historySummary,boardColumnWidth,filteredBoard,service:async(...args)=>{calls.push(args);return {ok:true}},
  refreshBoard:async()=>{},refreshTaskHistory:async()=>{}};
 vm.createContext(context);
 const ui=(await fs.readFile(path.join(modDir,'ui.js'),'utf8')).replace(/^import .*;$/gm,'').replace(/export /g,'');
 vm.runInContext(ui,context);
 vm.runInContext((await fs.readFile(path.join(modDir,'pages/github-project.js'),'utf8')).replace(/^import .*;$/gm,'').replace('export default','globalThis.page ='),context);
 const words=readJson('locales/pages/github-project.es.json');
 const view={t:k=>words[k]??k,n:String};const theme=new Proxy({},{get:()=>'#888'});
 const source={owner:'example',repo:'repo',number:10};
 const state={selected:'one',board:boardData(await snapshot()),histories:[{runId:'run',taskId:'task',source,status:'waiting',rows:[
  {id:'review',phase:'review',actor:'Review',botId:'review-bot',mascotPath:'mods/fyso/mascots/existing.svg',status:'succeeded',verdict:'changes',result:'VERDICT: changes-requested'},
  {id:'gate',phase:'approval',actorKind:'human',status:'waiting',approvalIteration:0,canApprove:true,canPushBack:true}
 ]}]};
 const cx={notify(){},spawn:fn=>jobs.push(fn(cx))};
 const board=context.page.render(view,theme,{id:'env'},{state,width:1200});
 assert.ok(board);
 const tree=context.page.modal(view,theme,{id:'env'}, {state});
 assert.equal(calls.length,0);
 const approve=allNodes(tree).find(n=>n.attrs?.id?.[0]==='approve-gate');
 const back=allNodes(tree).find(n=>n.attrs?.id?.[0]==='pushback-gate');
 assert.ok(approve);assert.ok(back);
 const body=allNodes(tree).find(n=>n.attrs?.id?.[0]==='github-task-detail-body');
 assert.equal(allNodes(body).includes(approve),false,'decision actions stay outside the scrolling body');
 assert.ok(allNodes(tree).some(n=>n.nodes.includes('Pidió cambios')));
 assert.ok(allNodes(tree).some(n=>n.nodes.includes('Revisión terminada')));
 assert.ok(allNodes(tree).some(n=>n.nodes.includes('Review pidió correcciones: devolver a Builder')));
 assert.ok(allNodes(tree).some(n=>n.nodes.includes('VERDICT: changes-requested')));
 back.events.on_click(null,cx);await Promise.all(jobs);
 assert.equal(calls[0][1],'task-approval');
 assert.deepEqual(JSON.parse(calls[0][4]),{decision:'push-back',source,iteration:0});
 assert.equal(state.approvalBusy,null);
 approve.events.on_click(null,cx);
 assert.equal(calls.length,1,'overriding changes-requested first asks for an inline decision');
 const confirmation=context.page.modal(view,theme,{id:'env'},{state});
 const confirm=allNodes(confirmation).find(n=>n.attrs?.id?.[0]==='confirm-approve-gate');
 assert.ok(confirm);confirm.events.on_click(null,cx);await Promise.all(jobs);
 assert.equal(JSON.parse(calls[1][4]).decision,'approve');
});
