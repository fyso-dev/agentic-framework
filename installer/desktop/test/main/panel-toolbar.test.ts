import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { browserUrl, forceReload, latestSwitch, loadFresh, openEnvironment, type ReloadContents } from "../../src/main/panel-toolbar.ts";
import { TOP_INSET, MARGIN, OVERLAY_SIZE, overlayBounds, overlayHtml, overlayPage, PILL, SHADOW } from "../../src/main/panel-overlay.ts";
import type { EnvironmentView, RunState, Snapshot } from "../../src/shared/api.ts";

const root = join(import.meta.dirname, "..", "..");

/**
 * A panel's web contents that records what was asked of it, Electron's debugger included; it
 * fails on anything that drops state or serves cached assets. `load: "fail"` is a load that fails.
 */
function contents(url: string, { load = "finish" as "finish" | "fail", attached = false } = {}) {
  const calls: string[] = [];
  let shownUrl = url;
  let debuggerAttached = attached;
  const fake = {
    calls,
    isDestroyed: () => false,
    getURL: () => shownUrl,
    loadURL: async (target: string) => {
      calls.push(`loadURL ${target}`);
      await new Promise((resolve) => setImmediate(resolve));
      if (load === "fail") throw new Error(`ERR_CONNECTION_REFUSED (-102) loading '${target}'`);
      shownUrl = target;
    },
    reloadIgnoringCache: () => void calls.push("reloadIgnoringCache"),
    // A plain reload keeps cached assets; clearing the session would sign out and drop settings.
    reload: () => assert.fail("a plain reload would serve cached assets"),
    session: {
      clearCache: () => assert.fail("the session's cache is shared by every environment"),
      clearStorageData: () => assert.fail("clearing storage drops the session cookies and local settings"),
    },
    debugger: {
      isAttached: () => debuggerAttached,
      attach: () => {
        assert.ok(!debuggerAttached, "attached twice");
        debuggerAttached = true;
        calls.push("attach");
      },
      detach: () => {
        debuggerAttached = false;
        calls.push("detach");
      },
      sendCommand: async (method: string, params?: object) => {
        assert.ok(debuggerAttached, `${method} without a debugger`);
        calls.push(params ? `${method} ${JSON.stringify(params)}` : method);
        return {};
      },
    },
  };
  const typed: ReloadContents = fake;
  return Object.assign(typed, { calls });
}

const disabled = ["Network.enable", 'Network.setCacheDisabled {"cacheDisabled":true}'];

test("force reload reloads the shown page bypassing the HTTP cache, keeping cookies and storage", async () => {
  const shown = contents("http://panel.demo-20000.localhost:20000/runs");
  assert.equal(await forceReload(shown, "http://panel.demo-20000.localhost:20000/"), "reloaded");
  assert.deepEqual(shown.calls, ["reloadIgnoringCache"]);
});

test("force reload of a blank panel loads its own address with the cache disabled, then turns it back on", async () => {
  for (const url of ["", "about:blank"]) {
    const blank = contents(url);
    assert.equal(await forceReload(blank, "http://panel.demo-20000.localhost:20000/"), "loaded");
    assert.deepEqual(blank.calls, ["attach", ...disabled, "loadURL http://panel.demo-20000.localhost:20000/", "detach"]);
  }
});

test("force reload while an embedded app took the view loads the selected panel's address, not the app", async () => {
  const embedded = contents("http://omb.demo-20000.localhost:20000/chat");
  assert.equal(await forceReload(embedded, "http://panel.demo-20000.localhost:20000/"), "loaded");
  assert.deepEqual(embedded.calls, ["attach", ...disabled, "loadURL http://panel.demo-20000.localhost:20000/", "detach"]);
});

test("a reload pressed while a panel opens loads that environment's address without the cache", async () => {
  // The page on screen is still A's; B is the one opening.
  const shown = contents("http://panel.a-20000.localhost:20000/runs");
  await loadFresh(shown, "http://panel.b-20020.localhost:20020/");
  assert.deepEqual(shown.calls, ["attach", ...disabled, "loadURL http://panel.b-20020.localhost:20020/", "detach"]);
});

test("a failed fresh load rejects and still turns the cache back on", async () => {
  const panel = "http://panel.demo-20000.localhost:20000/";
  const refused = contents("http://omb.demo-20000.localhost:20000/chat", { load: "fail" });
  await assert.rejects(loadFresh(refused, panel), /ERR_CONNECTION_REFUSED/);
  assert.deepEqual(refused.calls, ["attach", ...disabled, `loadURL ${panel}`, "detach"]);
});

test("a second fresh load replacing the first keeps the cache disabled until the last one ends", async () => {
  const panel = "http://panel.demo-20000.localhost:20000/";
  const twice = contents("");
  await Promise.all([loadFresh(twice, panel), loadFresh(twice, panel)]);
  assert.deepEqual(twice.calls, ["attach", disabled[0], disabled[0], disabled[1], disabled[1], `loadURL ${panel}`, `loadURL ${panel}`, "detach"]);
});

test("a debugger someone else attached is used and left attached, with the cache back on", async () => {
  const panel = "http://panel.demo-20000.localhost:20000/";
  const inspected = contents("", { attached: true });
  await loadFresh(inspected, panel);
  assert.deepEqual(inspected.calls, [...disabled, `loadURL ${panel}`, 'Network.setCacheDisabled {"cacheDisabled":false}']);
  assert.equal(inspected.debugger.isAttached(), true);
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

test("with two environments, switching goes from a non-Pro one to the other panel and back", async () => {
  const app = registry(environment("local", "running", "local"), environment("pro", "running", "biz"));
  assert.equal(await openEnvironment("pro", app.deps), true);
  assert.equal(await openEnvironment("local", app.deps), true);
  assert.deepEqual(app.opened, ["pro", "local"]);
  assert.deepEqual(app.started, []);
});

test("switching works the same between two non-Pro environments", async () => {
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
});

/** A promise settled from outside, to hold a switch while it signs in. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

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

test("a switch asked for one page of the panel passes it on, and the next switch does not", async () => {
  const app = registry(environment("a", "running", "local"));
  const hashes: (string | undefined)[] = [];
  const switchTo = latestSwitch({ ...app.deps, openPanel: async (_id, _latest, hash) => void hashes.push(hash) });
  await switchTo("a", "#/extensions/biz/colaboracion");
  await switchTo("a");
  assert.deepEqual(hashes, ["#/extensions/biz/colaboracion", undefined]);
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

test("a switch to stopped B, then A chosen before B runs, goes back to A", async () => {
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
  const toB = switchTo("b");
  assert.equal(published, "b");
  const toA = switchTo("a");
  assert.equal(published, "a", "A replaced the pending switch to B");
  assert.equal(await toA, true);
  starting.resolve();
  assert.equal(await toB, false, "B's switch, no longer the latest, does not open its panel");
  assert.deepEqual(opened, ["a"]);
  assert.equal(published, null);
});

test("a switch started from the panel's own switcher: reload and the browser both name B while it starts", async () => {
  const app = registry(environment("a", "running", "local"), environment("b", "stopped", "local"));
  const starting = deferred<void>();
  const start = app.deps.start;
  app.deps.start = async (id) => {
    await starting.promise;
    await start(id);
  };
  // As main.ts: the switch publishes its environment (PanelWindows.pending).
  let published: string | null = null;
  const toolbar = () => ({ visible: true, current: "a", pending: published });
  const switchTo = latestSwitch({ ...app.deps, onPending: (id) => (published = id) });
  const toB = switchTo("b");
  // What main.ts's reload and browser handlers act on (panels.toolbar.pending).
  const reloadTarget = toolbar().pending ?? toolbar().current;
  const browserTarget = toolbar().pending ?? toolbar().current;
  assert.deepEqual({ reloadTarget, browserTarget }, { reloadTarget: "b", browserTarget: "b" }, "B is still starting; both name it");
  starting.resolve();
  assert.equal(await toB, true);
  assert.equal(published, null, "once B opened, nothing is pending");
  const main = await readFile(join(root, "src", "main", "main.ts"), "utf8");
  assert.match(main, /onPending: \(id\) => \{\s*panels\.pending = id;/);
});

test("the panel fills the whole window, with no toolbar strip and no custom title bar", async () => {
  const windows = await readFile(join(root, "src", "main", "panel-windows.ts"), "utf8");
  assert.match(windows, /this\.#view\.setBounds\(\{ x: 0, y: 0, width, height \}\)/, "the view starts at the top and takes the full content area");
  assert.match(windows, /host\.on\("resize", this\.#resize\);\s*[^\n]*\s*host\.on\("enter-full-screen", this\.#resize\);\s*host\.on\("leave-full-screen", this\.#resize\);/, "resize and full screen refit it");
  const everything = (await Promise.all(["main.ts", "panel-windows.ts", "panel-toolbar.ts"].map((f) => readFile(join(root, "src", "main", f), "utf8")))).join("\n");
  for (const gone of ["titleBarStyle", "titleBarOverlay", "trafficLightPosition", "TOOLBAR_HEIGHT", "fyso:panel-toolbar", "fyso:return-to-panel", "fyso:switch-panel", "fyso:panel-menu", "signOut"]) {
    assert.ok(!everything.includes(gone), `${gone} is gone`);
  }
  const html = await readFile(join(root, "src", "renderer", "index.html"), "utf8");
  assert.equal(html.match(/<header/g)?.length, 1, "the list keeps its one bar; no second header");
  for (const gone of ["panel-environment", "reload-panel", "return-to-panel", "panel-open"]) assert.ok(!html.includes(gone), `${gone} is not in the list's bar`);
});

test("the floating buttons stay at the upper right below the header on resize", () => {
  for (const content of [{ width: 1280, height: 860 }, { width: 2560, height: 1440 }, { width: 700, height: 500 }]) {
    const box = overlayBounds(content);
    assert.deepEqual({ width: box.width, height: box.height }, OVERLAY_SIZE);
    // Leave the header clear for the panel's own controls.
    assert.equal(content.width - (box.x + SHADOW + PILL.width), MARGIN);
    assert.equal(box.y + SHADOW, TOP_INSET);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= content.width && box.y + box.height <= content.height, "inside the content");
  }
  // Only as big as the pill and its shadow: it does not take clicks elsewhere.
  assert.ok(OVERLAY_SIZE.width < 100 && OVERLAY_SIZE.height < 60);
  // A window smaller than the buttons keeps them at the origin instead of off-screen.
  assert.deepEqual(overlayBounds({ width: 10, height: 10 }), { x: 0, y: 0, ...OVERLAY_SIZE });
});

test("the overlay's page has exactly the two buttons, named and explained from the locales, with no script", async () => {
  const labels = { reload: "Recargar", reloadHint: 'Recargar sin caché "ya"', openInBrowser: "Abrir en el navegador", openInBrowserHint: "Abrir <este> panel" };
  const html = overlayHtml(labels);
  assert.deepEqual([...html.matchAll(/data-action="(\w+)"/g)].map((m) => m[1]), ["reload", "browser"]);
  assert.match(html, /aria-label="Recargar" title="Recargar sin caché &quot;ya&quot;"/);
  assert.match(html, /aria-label="Abrir en el navegador" title="Abrir &lt;este&gt; panel"/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /background: transparent/);
  assert.match(html, /prefers-color-scheme: dark/);
  assert.ok(overlayPage(labels).startsWith("data:text/html;charset=utf-8,"));
  for (const lng of ["en", "es"]) {
    const locale = JSON.parse(await readFile(join(root, "locales", `${lng}.json`), "utf8")) as Record<string, string>;
    for (const key of ["overlay.reload", "overlay.reload_hint", "overlay.open_in_browser", "overlay.open_in_browser_hint"]) assert.ok(locale[key], `${lng}: ${key}`);
    assert.ok(!Object.keys(locale).some((k) => k.startsWith("toolbar.")), `${lng}: no toolbar keys left`);
  }
});

test("the overlay stacks above the panel's view, and its two calls have handlers that only its own view may use", async () => {
  const windows = await readFile(join(root, "src", "main", "panel-windows.ts"), "utf8");
  assert.match(windows, /host\.contentView\.addChildView\(view\);[\s\S]*?host\.contentView\.addChildView\(this\.#ensureOverlay\(\)\)/, "added after the panel's view");
  assert.match(windows, /setBackgroundColor\("#00000000"\)/);
  const preload = await readFile(join(root, "src", "preload", "overlay-preload.cjs"), "utf8");
  const main = await readFile(join(root, "src", "main", "main.ts"), "utf8");
  const channels = [...preload.matchAll(/invoke\("([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(channels, ["fyso:reload-panel", "fyso:open-panel-in-browser"]);
  for (const channel of channels) {
    const handler = new RegExp(`ipcMain\\.handle\\("${channel}", (?:async )?\\(event\\) => \\{\\s*if \\(!?fromOverlay\\(event\\)\\)`).test(main);
    assert.ok(handler, `${channel} is answered only to the overlay`);
  }
  assert.match(main, /panels\.reload\(panels\.toolbar\.pending\)/);
  assert.match(main, /const pending = panels\.toolbar\.pending;\s*return panels\.openInBrowser\(pending && pending !== panels\.toolbar\.current \? await environments\.panelUrl\(pending\)/);
  const mainWorld = await readFile(join(root, "src", "preload", "preload.cjs"), "utf8");
  for (const gone of ["reload-panel", "open-panel-in-browser", "panel-toolbar"]) assert.ok(!mainWorld.includes(gone), `${gone} is not in the list window's preload`);
});
