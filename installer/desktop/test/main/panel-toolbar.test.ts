import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { browserUrl, forceReload, openEnvironment, selectable, TOOLBAR_HEIGHT, type ReloadContents } from "../../src/main/panel-toolbar.ts";
import type { EnvironmentView, RunState, Snapshot } from "../../src/shared/api.ts";

const root = join(import.meta.dirname, "..", "..");

/** A panel's web contents that records what was asked of it, and fails on anything that drops state. */
function contents(url: string) {
  const calls: string[] = [];
  const fake: ReloadContents & { calls: string[] } & Record<string, unknown> = {
    calls,
    isDestroyed: () => false,
    getURL: () => url,
    reloadIgnoringCache: () => void calls.push("reloadIgnoringCache"),
    loadURL: async (target, options) => void calls.push(`loadURL ${target} ${JSON.stringify(options ?? {})}`),
    // A plain reload keeps cached assets; clearing the session would sign out and drop settings.
    reload: () => assert.fail("a plain reload would serve cached assets"),
    session: {
      clearCache: () => assert.fail("the session's cache is shared by every environment"),
      clearStorageData: () => assert.fail("clearing storage drops the session cookies and local settings"),
    },
  };
  return fake;
}

test("force reload reloads the shown page bypassing the HTTP cache, keeping cookies and storage", async () => {
  const shown = contents("http://panel.demo-20000.localhost:20000/runs");
  assert.equal(await forceReload(shown, "http://panel.demo-20000.localhost:20000/"), "reloaded");
  assert.deepEqual(shown.calls, ["reloadIgnoringCache"]);
});

test("force reload of a blank panel loads its own address without the cache", async () => {
  for (const url of ["", "about:blank"]) {
    const blank = contents(url);
    assert.equal(await forceReload(blank, "http://panel.demo-20000.localhost:20000/"), "loaded");
    assert.deepEqual(blank.calls, ['loadURL http://panel.demo-20000.localhost:20000/ {"extraHeaders":"Cache-Control: no-cache\\nPragma: no-cache\\n"}']);
  }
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
