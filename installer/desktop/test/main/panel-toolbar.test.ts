import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { browserUrl, forceReload, latestSwitch, loadFresh, openEnvironment, selectable, TOOLBAR_HEIGHT, type ReloadContents } from "../../src/main/panel-toolbar.ts";
import { panelSelection } from "../../src/renderer/panel-selector.js";
import type { EnvironmentView, RunState, Snapshot } from "../../src/shared/api.ts";

const root = join(import.meta.dirname, "..", "..");

/**
 * A panel's web contents that records what was asked of it, as Electron's WebContents commits a
 * load (`did-navigate`) and emits a reload's end; it fails on anything that drops state or serves
 * cached assets. `load: "stall"` is a load whose page commits but never finishes (a resource of
 * the cached page left pending), as Electron's `loadURL` does it ends only once another
 * navigation replaces it, as aborted.
 */
function contents(url: string, { reload = "finish" as "finish" | "fail" | "subframe-fail-then-finish", load = "finish" as "finish" | "stall" } = {}) {
  const calls: string[] = [];
  const events = new EventEmitter();
  let shownUrl = url;
  let abort: (() => void) | null = null;
  const fake = Object.assign(events, {
    calls,
    isDestroyed: () => false,
    getURL: () => shownUrl,
    loadURL: (target: string) => {
      calls.push(`loadURL ${target}`);
      return new Promise<void>((resolve, reject) => {
        abort = () => reject(new Error(`ERR_ABORTED (-3) loading '${target}'`));
        setImmediate(() => {
          shownUrl = fake.redirect ?? target;
          events.emit("did-navigate", {}, shownUrl, 200, "OK");
          if (load === "finish") setImmediate(() => (abort = null, resolve()));
        });
      });
    },
    redirect: null as string | null,
    reloadIgnoringCache: () => {
      calls.push("reloadIgnoringCache");
      const replaced = abort;
      abort?.();
      abort = null;
      setImmediate(() => {
        // Electron reports the plain load the reload replaced as aborted, after the reload started.
        if (replaced) events.emit("did-fail-load", {}, -3, "ERR_ABORTED", shownUrl, true);
        if (reload === "fail") events.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", shownUrl, true);
        else {
          if (reload === "subframe-fail-then-finish") events.emit("did-fail-load", {}, -3, "ERR_ABORTED", "http://x/frame", false);
          events.emit("did-finish-load");
        }
      });
    },
    // A plain reload keeps cached assets; clearing the session would sign out and drop settings.
    reload: () => assert.fail("a plain reload would serve cached assets"),
    session: {
      clearCache: () => assert.fail("the session's cache is shared by every environment"),
      clearStorageData: () => assert.fail("clearing storage drops the session cookies and local settings"),
    },
  });
  const typed: ReloadContents = fake;
  return Object.assign(typed, { calls, setUrl: (next: string) => void (shownUrl = next), redirectTo: (next: string) => void (fake.redirect = next) });
}

test("force reload reloads the shown page bypassing the HTTP cache, keeping cookies and storage", async () => {
  const shown = contents("http://panel.demo-20000.localhost:20000/runs");
  assert.equal(await forceReload(shown, "http://panel.demo-20000.localhost:20000/"), "reloaded");
  assert.deepEqual(shown.calls, ["reloadIgnoringCache"]);
});

test("force reload of a blank panel loads its own address, then reloads it bypassing every cache", async () => {
  for (const url of ["", "about:blank"]) {
    const blank = contents(url);
    assert.equal(await forceReload(blank, "http://panel.demo-20000.localhost:20000/"), "loaded");
    assert.deepEqual(blank.calls, ["loadURL http://panel.demo-20000.localhost:20000/", "reloadIgnoringCache"]);
  }
});

test("force reload while an embedded app took the view loads the selected panel's address, not the app", async () => {
  const embedded = contents("http://omb.demo-20000.localhost:20000/chat");
  assert.equal(await forceReload(embedded, "http://panel.demo-20000.localhost:20000/"), "loaded");
  assert.deepEqual(embedded.calls, ["loadURL http://panel.demo-20000.localhost:20000/", "reloadIgnoringCache"]);
});

test("a reload pressed while a panel opens loads that environment's address without the cache", async () => {
  // The page on screen is still A's; B is the one opening.
  const shown = contents("http://panel.a-20000.localhost:20000/runs");
  await loadFresh(shown, "http://panel.b-20020.localhost:20020/");
  assert.deepEqual(shown.calls, ["loadURL http://panel.b-20020.localhost:20020/", "reloadIgnoringCache"]);
});

test("a fresh load ends with its reload: a failed load or reload rejects, a subframe's failure does not", async () => {
  const panel = "http://panel.demo-20000.localhost:20000/";
  const refused = contents("http://omb.demo-20000.localhost:20000/chat");
  refused.loadURL = async (target) => {
    refused.calls.push(`loadURL ${target}`);
    throw new Error("ERR_CONNECTION_REFUSED");
  };
  await assert.rejects(loadFresh(refused, panel), /ERR_CONNECTION_REFUSED/);
  assert.deepEqual(refused.calls, [`loadURL ${panel}`], "nothing to reload once the load failed");

  await assert.rejects(loadFresh(contents("", { reload: "fail" }), panel), /ERR_CONNECTION_REFUSED/);
  const framed = contents("", { reload: "subframe-fail-then-finish" });
  await loadFresh(framed, panel);
  assert.deepEqual(framed.calls, [`loadURL ${panel}`, "reloadIgnoringCache"]);
});

test("a fresh load whose cached page never finishes is replaced by the reload once it commits", async () => {
  const panel = "http://panel.demo-20000.localhost:20000/";
  const stalled = contents("http://omb.demo-20000.localhost:20000/chat", { load: "stall" });
  assert.equal(await forceReload(stalled, panel), "loaded");
  assert.deepEqual(stalled.calls, [`loadURL ${panel}`, "reloadIgnoringCache"]);
  // A reload that fails after replacing the stalled load still rejects.
  await assert.rejects(loadFresh(contents("", { load: "stall", reload: "fail" }), panel), /ERR_CONNECTION_REFUSED/);
});

test("a fresh load sent off the panel's site (a sign-in elsewhere) is not reloaded there", async () => {
  const away = contents("");
  away.redirectTo("https://biz.example/login");
  await loadFresh(away, "http://panel.demo-20000.localhost:20000/");
  assert.deepEqual(away.calls, ["loadURL http://panel.demo-20000.localhost:20000/"]);
});

test("force reload does nothing on a closed panel", async () => {
  const closed = { ...contents("http://x.localhost/"), isDestroyed: () => true };
  assert.equal(await forceReload(closed, "http://x.localhost/"), "none");
  assert.deepEqual(closed.calls, []);
});

test("open in browser gives the selected environment's own panel address, only over http(s)", () => {
  assert.equal(browserUrl("http://panel.demo-20000.localhost:20000"), "http://panel.demo-20000.localhost:20000/");
  assert.equal(browserUrl("https://panel.acme.example/"), "https://panel.acme.example/");
  for (const bad of [null, undefined, "", "not a url", "file:///etc/passwd", "javascript:alert(1)", "app://fyso/"]) assert.equal(browserUrl(bad), null);
});

function environment(id: string, state: RunState, origin: "local" | "biz"): EnvironmentView {
  return {
    id, name: id.toUpperCase(), port: 20000, origin, organization: origin === "biz" ? { slug: "acme", name: "Acme" } : null, state,
    folder: `/envs/${id}`, access: null, signIn: origin === "biz" ? "biz" : "password", log: `/envs/${id}/up.log`, miseMissing: false, claude: null,
  } as unknown as EnvironmentView;
}

/** The app's environments as main.ts gives them to the selector: starting one makes it run. */
function registry(...environments: EnvironmentView[]) {
  let current: EnvironmentView[] = environments;
  const opened: string[] = [];
  const started: string[] = [];
  const snapshot = (): Snapshot => ({ environments: current, traySupported: true, error: null });
  return {
    opened, started,
    deps: {
      snapshot,
      start: async (id: string) => {
        started.push(id);
        current = current.map((e) => (e.id === id && e.state !== "missing" ? { ...e, state: "running" as RunState } : e));
      },
      refresh: async () => snapshot(),
      openPanel: async (id: string) => void opened.push(id),
    },
  };
}

test("with two environments, the selector goes from a non-Pro one to the other panel and back", async () => {
  const app = registry(environment("local", "running", "local"), environment("pro", "running", "biz"));
  assert.equal(await openEnvironment("pro", app.deps), true);
  assert.equal(await openEnvironment("local", app.deps), true);
  assert.deepEqual(app.opened, ["pro", "local"]);
  assert.deepEqual(app.started, []);
});

test("the selector works the same between two non-Pro environments", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "running", "local"));
  assert.equal(await openEnvironment("b", app.deps), true);
  assert.equal(await openEnvironment("a", app.deps), true);
  assert.deepEqual(app.opened, ["b", "a"]);
});

test("a stopped environment is started before its panel opens", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "stopped", "local"));
  assert.equal(await openEnvironment("b", app.deps), true);
  assert.deepEqual(app.started, ["b"]);
  assert.deepEqual(app.opened, ["b"]);
});

test("missing, unknown, not starting or malformed environments do not open", async () => {
  const app = registry(environment("gone", "missing", "local"));
  assert.equal(await openEnvironment("gone", app.deps), false);
  assert.equal(await openEnvironment("other", app.deps), false);
  assert.equal(await openEnvironment(42, app.deps), false);
  const stuck = registry(environment("b", "failed", "local"));
  stuck.deps.start = async (id) => void stuck.started.push(id);
  assert.equal(await openEnvironment("b", stuck.deps), false);
  assert.deepEqual(stuck.opened, []);
  assert.deepEqual([selectable({ state: "running" }), selectable({ state: "stopped" }), selectable({ state: "failed" })], [true, true, true]);
  assert.deepEqual([selectable({ state: "starting" }), selectable({ state: "missing" })], [false, false]);
});

test("TOOLBAR_HEIGHT matches the renderer's toolbar over a panel", async () => {
  const css = await readFile(join(root, "src", "renderer", "style.css"), "utf8");
  const height = /\.panel-open \.topbar \{ height: (\d+)px; \}/.exec(css)?.[1];
  assert.equal(Number(height), TOOLBAR_HEIGHT);
});

test("the toolbar's three controls live in the existing top bar, and every call the window makes has a handler", async () => {
  const html = await readFile(join(root, "src", "renderer", "index.html"), "utf8");
  const topbar = /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? "";
  for (const id of ["reload-panel", "open-panel-in-browser", "panel-environment", "return-to-panel"]) assert.match(topbar, new RegExp(`id="${id}"`));
  assert.equal(html.match(/<header/g)?.length, 1, "no second header over the panel");
  const preload = await readFile(join(root, "src", "preload", "preload.cjs"), "utf8");
  const main = await readFile(join(root, "src", "main", "main.ts"), "utf8");
  const channels = [...preload.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1]!);
  for (const channel of ["fyso:panel-toolbar", "fyso:reload-panel", "fyso:open-panel-in-browser", "fyso:switch-panel"]) assert.ok(channels.includes(channel), channel);
  for (const channel of channels) assert.ok(main.includes(`ipcMain.handle("${channel}"`), `no handler for ${channel}`);
});

/** A promise settled from outside, to hold a switch while it signs in. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

test("the selector stays usable while a panel opens, and the latest choice wins", async () => {
  const switches: { id: string; done: ReturnType<typeof deferred<boolean>> }[] = [];
  const selection = panelSelection((id) => {
    const done = deferred<boolean>();
    switches.push({ id, done });
    return done.promise;
  });
  assert.equal(selection.shown("a"), "a");
  const toB = selection.choose("b", "a");
  assert.equal(selection.shown("a"), "b", "while B opens, the selector names B");
  assert.equal(await Promise.race([selection.choose("b", "a"), "not settled"]), false, "B again: no second switch");
  // Back to A before B finished: A is switched to again, so it wins over B.
  const toA = selection.choose("a", "a");
  assert.equal(selection.shown("a"), "a");
  assert.deepEqual(switches.map((s) => s.id), ["b", "a"]);
  switches[0]!.done.resolve(false);
  await toB;
  assert.equal(selection.shown("a"), "a", "the older switch ending does not undo the latest choice");
  switches[1]!.done.resolve(true);
  assert.equal(await toA, true);
  assert.equal(selection.shown("a"), "a");
  // Nothing under way: choosing the panel on screen does nothing.
  assert.equal(await selection.choose("a", "a"), false);
  assert.equal(switches.length, 2);
});

test("only the latest switch opens its panel, even when an earlier one is still starting", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "stopped", "local"));
  const starting = deferred<void>();
  const start = app.deps.start;
  app.deps.start = async (id) => {
    await starting.promise;
    await start(id);
  };
  const switchTo = latestSwitch(app.deps);
  const toB = switchTo("b");
  assert.equal(await switchTo("a"), true);
  starting.resolve();
  assert.equal(await toB, false, "B was started, but A was chosen after it");
  assert.deepEqual(app.opened, ["a"]);
  assert.deepEqual(app.started, ["b"]);
});

test("the selector gets the first snapshot too, not only later registry updates", async () => {
  const app = await readFile(join(root, "src", "renderer", "app.js"), "utf8");
  // render() takes both the first snapshot and every update (fyso.onSnapshot(render)).
  const render = /\nfunction render\(snapshot\) \{([\s\S]*?)\n\}/.exec(app)?.[1] ?? "";
  assert.match(render, /toolbarEnvironments = snapshot\.environments;\s*renderPanelEnvironments\(\);/);
  assert.match(app, /fyso\.onSnapshot\(render\);/);
  assert.match(app, /render\(first\);/);
  assert.equal(app.match(/\n\s+toolbarEnvironments = /g)?.length, 1, "one place feeds the selector");
});

test("a switch whose project read ends after a later one does not open its panel", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "running", "local"));
  // As main.ts: the panel opening reads the project first, then checks the switch is still the latest.
  const reads = new Map([["a", deferred<void>()], ["b", deferred<void>()]]);
  app.deps.openPanel = async (id: string, latest?: () => boolean) => {
    await reads.get(id)!.promise;
    if (latest && !latest()) return;
    app.opened.push(id);
  };
  const switchTo = latestSwitch(app.deps);
  const toB = switchTo("b");
  await new Promise((r) => setImmediate(r));
  const toA = switchTo("a");
  await new Promise((r) => setImmediate(r));
  reads.get("a")!.resolve();
  await toA;
  reads.get("b")!.resolve();
  await toB;
  assert.deepEqual(app.opened, ["a"], "B's read ended last, but A was chosen after it");
});

test("while a switch is under way, reload and the browser target the environment chosen last", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "stopped", "local"));
  const starting = deferred<void>();
  const start = app.deps.start;
  app.deps.start = async (id) => {
    await starting.promise;
    await start(id);
  };
  const switchTo = latestSwitch(app.deps);
  assert.equal(switchTo.pending(), null);
  const toB = switchTo("b");
  assert.equal(switchTo.pending(), "b", "B is still starting; the selector already names it");
  starting.resolve();
  assert.equal(await toB, true);
  assert.equal(switchTo.pending(), null);
  const main = await readFile(join(root, "src", "main", "main.ts"), "utf8");
  assert.match(main, /panels\.reload\(panels\.toolbar\.pending\)/);
  assert.match(main, /const pending = panels\.toolbar\.pending;\s*return panels\.openInBrowser\(pending && pending !== panels\.toolbar\.current \? await environments\.panelUrl\(pending\)/);
});

test("a switch to stopped B started from the panel's switcher: choosing A in the selector before B runs goes back to A", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "stopped", "local"));
  const starting = deferred<void>();
  const start = app.deps.start;
  app.deps.start = async (id) => {
    await starting.promise;
    await start(id);
  };
  const opened: string[] = [];
  let published: string | null = null;
  const switchTo = latestSwitch({
    ...app.deps,
    openPanel: async (id, latest) => {
      if (latest()) opened.push(id);
    },
    onPending: (id) => (published = id),
  });
  // Both go through the window's one latestSwitch, as main.ts wires them (fyso-panel:open, the toolbar).
  const selection = panelSelection((id) => switchTo(id));
  const toB = switchTo("b");
  assert.equal(selection.shown("a", published), "b");
  const toA = selection.choose("a", "a", published);
  assert.equal(published, "a", "A replaced the pending switch to B");
  assert.equal(await toA, true);
  starting.resolve();
  assert.equal(await toB, false, "B's switch, no longer the latest, does not open its panel");
  assert.deepEqual(opened, ["a"]);
  assert.equal(published, null);
  // Nothing under way: choosing the panel on screen does nothing.
  assert.equal(await selection.choose("a", "a", published), false);
  const appJs = await readFile(join(root, "src", "renderer", "app.js"), "utf8");
  assert.match(appJs, /selection\.choose\(panelEnvironment\.value, panelToolbar\.current, panelToolbar\.pending\)/);
});

test("a switch started from the panel's own switcher: the selector, reload and the browser all name B while it starts", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "stopped", "local"));
  const starting = deferred<void>();
  const start = app.deps.start;
  app.deps.start = async (id) => {
    await starting.promise;
    await start(id);
  };
  // As main.ts: the switch publishes its environment with the toolbar (PanelWindows.pending).
  let published: string | null = null;
  const toolbar = () => ({ visible: true, current: "a", pending: published });
  const switchTo = latestSwitch({ ...app.deps, onPending: (id) => (published = id) });
  // The window's selector made no choice: the switch came from panel A's header (fyso-panel:open).
  const selection = panelSelection(async () => assert.fail("the toolbar's selector was not used"));
  const toB = switchTo("b");
  const shown = selection.shown(toolbar().current, toolbar().pending);
  // What main.ts's reload and browser handlers act on (panels.toolbar.pending).
  const reloadTarget = toolbar().pending ?? toolbar().current;
  const browserTarget = toolbar().pending ?? toolbar().current;
  assert.deepEqual({ shown, reloadTarget, browserTarget }, { shown: "b", reloadTarget: "b", browserTarget: "b" }, "B is still starting; all three name it");
  starting.resolve();
  assert.equal(await toB, true);
  assert.equal(published, null, "once B opened, nothing is pending");
  const appJs = await readFile(join(root, "src", "renderer", "app.js"), "utf8");
  assert.match(appJs, /selection\.shown\(panelToolbar\.current, panelToolbar\.pending\)/);
  const main = await readFile(join(root, "src", "main", "main.ts"), "utf8");
  assert.match(main, /onPending: \(id\) => \{\s*panels\.pending = id;/);
});
