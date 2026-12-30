// Electron main for tests/auth-mode-desktop-window.test.cjs: the Desktop app's own panel window
// (installer/desktop/src/main/panel-windows.ts, as main.ts builds it) opening one environment.
// Only the person's browser is a stand-in (shell.openExternal signs in to Biz and returns to the
// loopback redirect). Each check is a JSON line on stdout; the test answers a line on stdin to go on.
import { app, BrowserWindow, session, shell, webContents } from "electron";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const desktop = resolve(import.meta.dirname, "../installer/desktop");
const { panelUrl, password, adminCookie, bizCookie, form }= JSON.parse(process.env.FYSO_TEST_DESKTOP);
// Never the person's own Chromium profile.
app.setPath("userData", mkdtempSync(join(tmpdir(), "fyso-desktop-window-")));

const opened = [];
shell.openExternal = async (url) => {
  opened.push(url);
  const u = new URL(url);
  const back = new URL(u.searchParams.get("redirect_uri"));
  back.searchParams.set("code", `code-${u.searchParams.get("state")}`);
  back.searchParams.set("state", u.searchParams.get("state"));
  await (await fetch(back)).text();
};

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
async function report(step, data) {
  process.stdout.write(`${JSON.stringify({ step, ...data })}\n`);
  await lines.next();
}

// A top-level await before "ready" holds the event back: everything runs once the app is ready.
app.whenReady().then(main);

async function main() {
  const { PanelWindows, PANEL_PARTITION } = await import(join(desktop, "src/main/panel-windows.ts"));
  let window = null;
  const panels = new PanelWindows({
    window: () => (window ??= new BrowserWindow({ width: 900, height: 600, show: false })),
    appTitle: () => "Fyso",
    loopbackPage: () => "<p>ok</p>",
    preload: join(desktop, "src/preload/panel-preload.cjs"),
    background: () => "#ffffff",
    overlay: { preload: join(desktop, "src/preload/overlay-preload.cjs"), labels: () => ({ reload: "Reload", reloadHint: "Reload", openInBrowser: "Open in browser", openInBrowserHint: "Open in browser" }) },
    retryBizSignIn: async () => false,
  });
  const ses = session.fromPartition(PANEL_PARTITION);
  const panel = new URL(panelUrl);
  const omb = `${panel.protocol}//${panel.host.replace(/^panel\./, "omb.")}/api/bots`;
  if (adminCookie) {
    await ses.cookies.set({ url: panel.origin, name: "tinyauth-session-abc", value: "admin-session", domain: panel.hostname.replace(/^panel\./, ""), path: "/" });
  }
  if (bizCookie) {
    await ses.cookies.set({ url: panel.origin, name: "fyso_biz_profile", value: bizCookie, domain: panel.hostname.replace(/^panel\./, ""), path: "/" });
  }
  let passwordReads = 0;
  const target = { id: "env-1", name: "Env", panelUrl, user: "admin", password: async () => (passwordReads++, { kind: "read", password }) };

  /** What the panel window shows and who it is: /api/session from the page, OpenMausBot with the window's session. */
  async function state() {
    const view = webContents.getAllWebContents().find((contents) => contents.session === ses && !contents.isDestroyed());
    const url = view?.getURL() ?? null;
    const page = view ? await view.executeJavaScript("document.body ? document.body.innerText : ''") : null;
    const who = view && url && new URL(url).origin === panel.origin
      ? await view.executeJavaScript("fetch('/api/session',{cache:'no-store'}).then(async r=>({status:r.status,body:await r.text()}))")
      : null;
    const bots = await ses.fetch(omb, { credentials: "include", bypassCustomProtocolHandlers: true });
    return { url, page, session: who, omb: { status: bots.status, body: await bots.text() }, passwordReads, opened: [...opened] };
  }

  /** Waits for the panel window's page to be at `path`, loaded. */
  async function at(path) {
    const until = Date.now() + 20_000;
    for (;;) {
      const view = webContents.getAllWebContents().find((contents) => contents.session === ses && !contents.isDestroyed());
      if (view && !view.isLoadingMainFrame() && URL.canParse(view.getURL()) && new URL(view.getURL()).pathname === path) return view;
      if (Date.now() > until) throw new Error(`the window is at ${view?.getURL()}, not ${path}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  }

  try {
    const result = await panels.open(target);
    // The sign-in page's form (#283): the window holds that page, and its button goes to the browser.
    if (form) {
      // Already signed in, the window shows the panel: the person goes to the sign-in page from there.
      if (bizCookie) {
        const shown = await at("/");
        await shown.loadURL(new URL("/extensions/biz/sign-in", panel).href);
      }
      const view = await at("/extensions/biz/sign-in");
      await report("opened", { result, ...(await state()) });
      await view.executeJavaScript("document.querySelector('form button').click()", true);
      await at("/work");
      await report("returned", { ...(await state()) });
      return;
    }
    await report("opened", { result, ...(await state()) });
    // Sign out from the panel page itself, then the window opens the environment again.
    const view = webContents.getAllWebContents().find((contents) => contents.session === ses && !contents.isDestroyed());
    const logout = await view.executeJavaScript("fetch('/api/session/logout',{method:'POST'}).then(r=>r.status)");
    await report("signed-out", { logout, ...(await state()) });
    const again = await panels.open(target, { reset: true });
    await report("reopened", { result: again, ...(await state()) });
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ step: "error", message: String(error?.stack ?? error) })}\n`);
  } finally {
    panels.close();
    app.exit(0);
  }
}
