// The panel inside the app: the app's own window shows an environment's panel over its list of
// environments, signed in before it loads (../environments/panel-sign-in.ts), and switches to
// another environment in place (D102, D104). There is one window: the panel is a view on top of
// the app's page, and hiding it shows the list again. One persistent cookie session serves every
// environment: each has its own domain (<slug>-<port>.localhost), so their login cookies never
// mix, and a session the web login gave lasts as the login says (30 days by default) across
// restarts of the app. The page gets no Node; its preload exposes only the switcher's calls
// (panel-preload.cjs). Links and navigations outside the current environment's own site open in
// the browser. A panel with Fyso Business-managed access also gets the Biz extension's session:
// the grant the person gave when it was created, or one sign-in in their browser, where their
// Biz session is (../environments/panel-biz-session.ts). Each environment has one authority, which
// its gateway reports (D115): a managed environment gets only the Biz session, never the local
// password login, whatever the registry remembers about it.
import { screen, session, shell, WebContentsView, type BrowserWindow, type WebContents } from "electron";
import { loopback } from "../biz/loopback.ts";
import { bizPanelSession, isBizProfileLogin, type BizPanelSession } from "../environments/panel-biz-session.ts";
import { inPanelSite, isBizConnectionLogin, signInToPanel, type PanelSignIn } from "../environments/panel-sign-in.ts";
import type { PasswordRead } from "../environments/password.ts";

export type PanelTarget = {
  readonly id: string;
  readonly name: string;
  readonly panelUrl: string;
  readonly user: string;
  readonly password: () => Promise<PasswordRead>;
  /**
   * Fyso Business-managed access: the panel also needs the Biz extension's session, signed in
   * through the person's browser (../environments/panel-biz-session.ts). `bizUrl` is the Biz
   * origin the environment was brought from, when the app knows it.
   */
  readonly biz?: { readonly bizUrl: string | null } | undefined;
};

/** How long the browser sign-in may take, as the Biz sign-in of the create form. */
const BIZ_SIGN_IN_TIMEOUT = 5 * 60_000;

export const PANEL_PARTITION = "persist:panels";

const external = (url: string) => {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url);
};

function panelOrigin(url: string, panelUrl: string): boolean {
  return URL.canParse(url) && new URL(url).origin === new URL(panelUrl).origin;
}

/** The size the window grows to, at least, when it shows a panel (the list is smaller). */
// Keep this in sync with the desktop renderer’s panel toolbar height.
const TOOLBAR_HEIGHT = 56;
const PANEL_SIZE = { width: 1280, height: 860 };

export class PanelWindows {
  #view: WebContentsView | null = null;
  #host: BrowserWindow | null = null;
  #target: PanelTarget | null = null;
  readonly #bizSignIns = new Map<string, Promise<BizPanelSession>>();
  /** Panels whose gateway reported managed access at the last sign-in (D115). */
  readonly #managed = new Set<string>();
  #shown = false;
  readonly #window: () => BrowserWindow;
  readonly #appTitle: () => string;
  readonly #preload: string;
  readonly #background: () => string;
  readonly #loopbackPage: (ok: boolean) => string;
  readonly #resize = () => this.#fit();

  constructor(options: {
    /** The app's window, created when there is none. */
    window: () => BrowserWindow;
    appTitle: () => string;
    preload: string;
    background: () => string;
    loopbackPage: (ok: boolean) => string;
  }) {
    this.#window = options.window;
    this.#appTitle = options.appTitle;
    this.#preload = options.preload;
    this.#background = options.background;
    this.#loopbackPage = options.loopbackPage;
  }

  /** The environment the window shows now, or null while it shows the list. */
  get current(): string | null {
    return this.#shown ? (this.#target?.id ?? null) : null;
  }

  get toolbarVisible(): boolean {
    const contents = this.#view?.webContents;
    return this.#shown && !!this.#target && !!contents && !contents.isDestroyed()
      && !panelOrigin(contents.getURL(), this.#target.panelUrl);
  }

  /** Whether an IPC call comes from the panel while it shows its environment's site. */
  isPanel(sender: WebContents, frameUrl: string | undefined): boolean {
    const view = this.#view;
    return !!view && !view.webContents.isDestroyed() && sender === view.webContents && !!this.#target && !!frameUrl && inPanelSite(frameUrl, this.#target.panelUrl);
  }

  async open(target: PanelTarget, { reset = false } = {}): Promise<PanelSignIn | "shown"> {
    const view = this.#ensure();
    const reuse = !reset && this.#target?.id === target.id && panelOrigin(view.webContents.getURL(), target.panelUrl);
    this.#target = target;
    const ses = view.webContents.session;
    const result = await this.#signIn(view, target);
    let reload = !reuse || result !== "already";
    if (result === "managed") {
      // Managed (D115): the Biz session is the only way in. Without it the gateway shows the Biz
      // sign-in (or its denied, unavailable or expired state), never the local login.
      if (this.#target === target) {
        const biz = await this.#signInToBiz(view, target);
        reload = !reuse || biz !== "already";
        if (!["already", "claimed", "signed-in"].includes(biz)) console.warn(`panel ${target.id}: no Fyso Business session (${biz}), showing its sign-in`);
      }
    } else if (result !== "already" && result !== "signed-in") console.warn(`panel ${target.id}: not signed in (${result}), showing the web login`);
    else if (target.biz && this.#target === target) {
      const biz = await this.#signInToBiz(view, target);
      if (!["already", "claimed", "signed-in", "unsupported"].includes(biz)) console.warn(`panel ${target.id}: no Fyso Business session (${biz}), showing its sign-in`);
    }
    // Another switch may have started meanwhile, or the window closed: only the latest one loads.
    if (view.webContents.isDestroyed() || this.#target !== target || this.#view !== view) return result;
    if (reload) await view.webContents.loadURL(target.panelUrl).catch((error) => console.error(`panel ${target.id}:`, (error as Error).message));
    if (view.webContents.isDestroyed() || this.#target !== target || this.#view !== view) return result;
    this.#show();
    return reload ? result : "shown";
  }

  /** Use the registered panel URL even when an embedded app took over the whole view. */
  async returnToPanel(): Promise<void> {
    if (this.#shown && this.#target) await this.open({ ...this.#target }, { reset: true });
  }

  /** Renew only the current panel's gateway session, using the registered environment. */
  async recoverSession(sender: WebContents, frameUrl: string): Promise<void> {
    const view = this.#view;
    const target = this.#target;
    if (!view || !target || !this.isPanel(sender, frameUrl) || !panelOrigin(frameUrl, target.panelUrl)) return;
    if (await this.#signIn(view, target) === "managed") await this.#signInToBiz(view, target);
  }

  async #signIn(view: WebContentsView, target: PanelTarget): Promise<PanelSignIn> {
    const ses = view.webContents.session;
    const result = await signInToPanel(target.panelUrl, target.user, {
      read: async (url) => {
        const response = await ses.fetch(url, { credentials: "include", redirect: "manual", bypassCustomProtocolHandlers: true });
        return { status: response.status, body: await response.text() };
      },
      check: async (url) => {
        const response = await ses.fetch(url, { credentials: "include", bypassCustomProtocolHandlers: true });
        return { status: response.status, url: response.url };
      },
      password: () => this.#target === target ? target.password() : Promise.resolve({ kind: "failed" }),
      login: async (url, body) =>
        (await ses.fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, credentials: "include", bypassCustomProtocolHandlers: true })).status,
    });
    if (result === "managed") this.#managed.add(target.panelUrl);
    else if (result !== "unreachable") this.#managed.delete(target.panelUrl);
    return result;
  }

  #signInToBiz(view: WebContentsView, target: PanelTarget, reauthorize = false): Promise<BizPanelSession> {
    const pending = this.#bizSignIns.get(target.panelUrl);
    if (pending) return pending;
    const ses = view.webContents.session;
    const signIn = bizPanelSession(target.panelUrl, target.biz?.bizUrl ?? null, {
      request: async (url, method) => {
        const response = await ses.fetch(url, { method, credentials: "include", bypassCustomProtocolHandlers: true });
        return { status: response.status, body: await response.text() };
      },
      finishCallback: async (url) => {
        const panel = new URL(target.panelUrl);
        const name = panel.protocol === "https:" ? "__Host-fyso_biz_profile" : "fyso_biz_profile";
        // A managed environment's session (D115) covers every host of the environment, so OpenMausBot
        // gets it too: a cookie for the environment's domain counts as well as a host-only one.
        const domain = panel.hostname.slice("panel.".length);
        const names = [name, ...(this.#managed.has(target.panelUrl) ? [name.replace(/^__Host-/, "__Secure-")] : [])];
        const sessionCookie = async () =>
          (await ses.cookies.get({ url: panel.origin })).find((cookie) => names.includes(cookie.name) && cookie.path === "/"
            && (cookie.hostOnly || (this.#managed.has(target.panelUrl) && cookie.domain?.replace(/^\./, "") === domain)))?.value;
        const before = await sessionCookie();
        const response = await ses.fetch(url, { credentials: "include", bypassCustomProtocolHandlers: true });
        await response.body?.cancel().catch(() => {});
        if (!response.ok) console.warn(`panel ${target.id}: Fyso Business callback returned HTTP ${response.status}`);
        const after = response.ok ? await sessionCookie() : undefined;
        return { status: response.status, cookieChanged: Boolean(after && after !== before) };
      },
      loopback: (expected) => loopback({ state: expected, timeoutMs: BIZ_SIGN_IN_TIMEOUT, page: this.#loopbackPage }),
      openBrowser: (url) => shell.openExternal(url),
    }, { reauthorize }).finally(() => this.#bizSignIns.delete(target.panelUrl));
    this.#bizSignIns.set(target.panelUrl, signIn);
    return signIn;
  }

  async #resumeBizSignIn(view: WebContentsView, target: PanelTarget): Promise<void> {
    const result = await this.#signInToBiz(view, target, true);
    if (this.#view !== view || this.#target !== target || view.webContents.isDestroyed() || !this.#shown) return;
    if (result === "already" || result === "claimed" || result === "signed-in") {
      await view.webContents.loadURL(target.panelUrl).catch(() => console.warn("Fyso Business: could not reload the signed-in panel"));
      return;
    }
    console.warn(`panel ${target.id}: Fyso Business sign-in (${result})`);
  }

  /** Back to the app's list: the panel stays loaded, so showing it again is immediate. */
  hide(): void {
    if (!this.#shown) return;
    this.#shown = false;
    if (this.#host && !this.#host.isDestroyed() && this.#view) {
      this.#host.contentView.removeChildView(this.#view);
      this.#host.webContents.send("fyso:panel-toolbar-visible", false);
      this.#host.setTitle(this.#appTitle());
      this.#host.webContents.focus();
    }
  }

  close(): void {
    this.hide();
    if (this.#view && !this.#view.webContents.isDestroyed()) this.#view.webContents.close();
    this.#view = null;
    this.#target = null;
  }

  #show(): void {
    const view = this.#view;
    if (!view) return;
    const host = this.#attach();
    if (!this.#shown) {
      this.#shown = true;
      this.#grow(host);
      host.contentView.addChildView(view);
    }
    this.#updateToolbar();
    this.#title(view.webContents.getTitle());
    if (host.isMinimized()) host.restore();
    host.show();
    host.focus();
    view.webContents.focus();
  }

  /** The app's window, following it when it was closed and made again. */
  #attach(): BrowserWindow {
    const host = this.#window();
    if (host === this.#host) return host;
    this.#host = host;
    this.#shown = false;
    host.on("resize", this.#resize);
    host.once("closed", () => {
      if (this.#host !== host) return;
      this.#host = null;
      this.close();
    });
    return host;
  }

  #updateToolbar(): void {
    if (!this.#shown || !this.#host || this.#host.isDestroyed()) return;
    this.#fit();
    this.#host.webContents.send("fyso:panel-toolbar-visible", this.toolbarVisible);
  }

  #fit(): void {
    const host = this.#host;
    if (!host || host.isDestroyed() || !this.#view) return;
    const { width, height } = host.getContentBounds();
    const y = this.toolbarVisible ? TOOLBAR_HEIGHT : 0;
    this.#view.setBounds({ x: 0, y, width, height: Math.max(0, height - y) });
  }

  /** The list's window is small for a panel: it grows once, within the screen it is on. */
  #grow(host: BrowserWindow): void {
    const bounds = host.getBounds();
    if (bounds.width >= PANEL_SIZE.width && bounds.height >= PANEL_SIZE.height) return;
    const area = screen.getDisplayMatching(bounds).workArea;
    const width = Math.min(Math.max(bounds.width, PANEL_SIZE.width), area.width);
    const height = Math.min(Math.max(bounds.height, PANEL_SIZE.height), area.height);
    const x = Math.max(area.x, Math.min(bounds.x - Math.round((width - bounds.width) / 2), area.x + area.width - width));
    const y = Math.max(area.y, Math.min(bounds.y - Math.round((height - bounds.height) / 2), area.y + area.height - height));
    host.setBounds({ x, y, width, height });
  }

  /** The page title follows the panel; the environment's name stays in front of it. */
  #title(title: string): void {
    if (!this.#shown || !this.#host || this.#host.isDestroyed()) return;
    const name = this.#target?.name ?? "";
    this.#host.setTitle(title && title !== name && !title.includes(name) ? `${name} — ${title}` : title || name);
  }

  #ensure(): WebContentsView {
    if (this.#view && !this.#view.webContents.isDestroyed()) return this.#view;
    const view = new WebContentsView({
      webPreferences: {
        session: session.fromPartition(PANEL_PARTITION),
        preload: this.#preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    view.setBackgroundColor(this.#background());
    this.#view = view;
    const contents = view.webContents;
    contents.on("did-navigate", () => this.#updateToolbar());
    contents.on("page-title-updated", (_event, title) => this.#title(title));
    const staysInPanel = (url: string) => {
      const panelUrl = this.#target?.panelUrl;
      return !!panelUrl && inPanelSite(url, panelUrl) && !isBizConnectionLogin(url, panelUrl);
    };
    contents.setWindowOpenHandler(({ url }) => {
      if (staysInPanel(url)) void contents.loadURL(url);
      else external(url);
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      const target = this.#target;
      if (target && (target.biz || this.#managed.has(target.panelUrl)) && panelOrigin(contents.getURL(), target.panelUrl) && isBizProfileLogin(url, target.panelUrl)) {
        event.preventDefault();
        void this.#resumeBizSignIn(view, target);
        return;
      }
      if (staysInPanel(url)) return;
      event.preventDefault();
      external(url);
    });
    return view;
  }
}
