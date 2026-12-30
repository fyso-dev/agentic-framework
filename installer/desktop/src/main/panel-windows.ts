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
// its gateway reports (D117): a managed environment gets only the Biz session, never the local
// password login, whatever the registry remembers about it.
import { screen, session, shell, WebContentsView, type BrowserWindow, type WebContents } from "electron";
import { loopback } from "../biz/oauth.ts";
import { bizPanelSession, bizSignInForm, bizSignInPage, isBizWebAuthorization, type BizPanelSession, type BizSignInForm } from "../environments/panel-biz-session.ts";
import { finishBizCallback } from "../environments/panel-biz-session.ts";
import { bizReturnTarget, inPanelSite, isBizConnectionLogin, signInToPanel, type PanelSignIn } from "../environments/panel-sign-in.ts";
import type { PasswordRead } from "../environments/password.ts";
import { overlayBounds, overlayPage, type OverlayLabels } from "./panel-overlay.ts";
import { signInRequests } from "./panel-requests.ts";
import { browserUrl, forceReload, loadFresh, type PanelToolbar } from "./panel-toolbar.ts";

export type PanelTarget = {
  readonly id: string;
  readonly name: string;
  readonly panelUrl: string;
  readonly user: string;
  readonly password: () => Promise<PasswordRead>;
  /** Read the one-use claim secret from this environment's local panel-grant file, if present. */
  readonly claimSecret?: () => Promise<string | null>;
  /**
   * Fyso Business-managed access: the panel also needs the Biz extension's session, signed in
   * through the person's browser (../environments/panel-biz-session.ts). `bizUrl` is the Biz
   * origin the environment was brought from, when the app knows it.
   */
  readonly biz?: { readonly bizUrl: string | null } | undefined;
  /** Where in the panel to go once it is open (`#/…`), when it was opened for something in it. */
  readonly hash?: string | undefined;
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

/**
 * Page script that submits again the form that was heading to `url`, so it keeps its method and
 * body. A GET form's address carries its fields in place of the action's query.
 */
const submitAgain = (url: string) => `{
  const form = [...document.forms].find((form) => {
    const to = new URL(form.action);
    if (form.method === "get") to.search = new URLSearchParams(new FormData(form)).toString();
    return to.href === ${JSON.stringify(url)};
  });
  form?.requestSubmit();
} undefined`;

/** Whether a page is the panel itself, wherever its own hash routing is; not a sign-in or an embedded app. */
function atPanel(url: string, panelUrl: string): boolean {
  if (!panelOrigin(url, panelUrl)) return false;
  return new URL(url).pathname === new URL(panelUrl).pathname;
}

/** An opening environment's load after signing in; `fresh` once a reload replaced it. */
type PanelLoad = { readonly target: PanelTarget; promise: Promise<void> | null; fresh: boolean };

/** The size the window grows to, at least, when it shows a panel (the list is smaller). */
const PANEL_SIZE = { width: 1280, height: 860 };

export class PanelWindows {
  #view: WebContentsView | null = null;
  #host: BrowserWindow | null = null;
  #target: PanelTarget | null = null;
  /** The environment being signed in to before its panel shows; reload and the browser already serve it. */
  #opening: PanelTarget | null = null;
  /** "Reload" was pressed while this environment was still opening: it loads without the cache. */
  #reloadOpening: PanelTarget | null = null;
  /**
   * The load of the environment opening, once it is signed in: a "Reload" then replaces it at
   * once with a load without the cache, instead of waiting for it to finish.
   */
  #load: PanelLoad | null = null;
  /** "Reload" was pressed while a switch to this environment had not reached the window yet. */
  #reloadNext: string | null = null;
  /** The environment a switch under way is opening (main.ts); reload and the browser act on it. */
  #pending: string | null = null;
  readonly #bizSignIns = new Map<string, Promise<BizPanelSession>>();
  /**
   * The floating "Reload" and "Open in browser" buttons: a transparent view over the panel's,
   * added after it so it stacks on top, and only as big as the pill (panel-overlay.ts).
   */
  #overlay: WebContentsView | null = null;
  /** Panels whose gateway reported managed access at the last sign-in (D117). */
  readonly #managed = new Set<string>();
  /** Panels whose extension has no browser hand-off: their own sign-in pages are left as they are. */
  readonly #noHandoff = new Set<string>();
  #shown = false;
  readonly #window: () => BrowserWindow;
  readonly #appTitle: () => string;
  readonly #preload: string;
  readonly #background: () => string;
  readonly #loopbackPage: (ok: boolean) => string;
  readonly #overlaySetup: { readonly preload: string; readonly labels: () => OverlayLabels };
  readonly #retryBizSignIn: () => Promise<boolean>;
  readonly #resize = () => this.#fit();

  constructor(options: {
    /** The app's window, created when there is none. */
    window: () => BrowserWindow;
    appTitle: () => string;
    preload: string;
    background: () => string;
    loopbackPage: (ok: boolean) => string;
    /** The overlay's preload and its button texts (locales). */
    overlay: { preload: string; labels: () => OverlayLabels };
    /** The previous Fyso Business session could not be ended, so no sign-in started: whether to try again. */
    retryBizSignIn: () => Promise<boolean>;
  }) {
    this.#window = options.window;
    this.#appTitle = options.appTitle;
    this.#preload = options.preload;
    this.#background = options.background;
    this.#loopbackPage = options.loopbackPage;
    this.#overlaySetup = options.overlay;
    this.#retryBizSignIn = options.retryBizSignIn;
  }

  /** The environment the window shows now, or null while it shows the list. */
  get current(): string | null {
    return this.#shown ? (this.#target?.id ?? null) : null;
  }

  /**
   * What reload and the browser act on: the shown panel, also while it is blank or still signing
   * in, and `pending`, the environment a switch under way is opening.
   */
  get toolbar(): PanelToolbar {
    const target = this.#target;
    const opening = !!this.#opening && this.#opening === target;
    const visible = !!target && (this.#shown || opening);
    return { visible, current: visible ? target.id : null, pending: visible ? this.#pending : null, opening };
  }

  /**
   * The environment a switch under way is opening, or null when none is (main.ts's latestSwitch).
   * Reload and the browser act on it at once, wherever the switch started.
   */
  set pending(id: string | null) {
    this.#pending = id;
  }

  /** Whether an IPC call comes from the floating buttons. */
  isOverlay(sender: WebContents): boolean {
    const overlay = this.#overlay;
    return !!overlay && !overlay.webContents.isDestroyed() && sender === overlay.webContents;
  }

  /** Whether an IPC call comes from the panel while it shows its environment's site. */
  isPanel(sender: WebContents, frameUrl: string | undefined): boolean {
    const view = this.#view;
    return !!view && !view.webContents.isDestroyed() && sender === view.webContents && !!this.#target && !!frameUrl && inPanelSite(frameUrl, this.#target.panelUrl);
  }

  isPanelOrigin(sender: WebContents, url: string): boolean {
    return !!this.#target && this.isPanel(sender, url) && panelOrigin(url, this.#target.panelUrl);
  }

  refreshAppearance(): void {
    const page = this.#view?.webContents;
    if (page && !page.isDestroyed() && this.isPanelOrigin(page, page.getURL())) page.send("fyso:appearance-changed");
  }

  async open(target: PanelTarget, { reset = false } = {}): Promise<PanelSignIn | "shown"> {
    const view = this.#ensure();
    const reuse = !reset && this.#target?.id === target.id && panelOrigin(view.webContents.getURL(), target.panelUrl);
    this.#target = target;
    this.#opening = target;
    if (this.#reloadNext !== null) {
      if (this.#reloadNext === target.id) this.#reloadOpening = target;
      this.#reloadNext = null;
    }
    const host = this.#attach();
    // A window hidden in the tray or minimized shows while signing in, not only once the panel
    // has loaded.
    if (host.isMinimized()) host.restore();
    if (!host.isVisible()) host.show();
    try {
      return await this.#open(view, target, reuse);
    } finally {
      if (this.#reloadOpening === target) this.#reloadOpening = null;
      if (this.#opening === target) this.#opening = null;
    }
  }

  async #open(view: WebContentsView, target: PanelTarget, reuse: boolean): Promise<PanelSignIn | "shown"> {
    const result = await this.#signIn(view, target);
    let reload = !reuse || result !== "already";
    if (result === "managed") {
      // Managed (D117): the Biz session is the only way in. Without it the gateway shows the Biz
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
    const stale = () => view.webContents.isDestroyed() || this.#target !== target || this.#view !== view;
    if (stale()) return result;
    // A page still loading, or that is not the panel's own, cannot be told where to go.
    if (target.hash && (view.webContents.isLoadingMainFrame() || !atPanel(view.webContents.getURL(), target.panelUrl))) reload = true;
    const loaded = await this.#loadOpening(view, target, reload, stale);
    if (loaded === "stale") return result;
    if (target.hash) this.#goTo(view, target, target.hash);
    this.#show();
    return loaded === "loaded" ? result : "shown";
  }

  /**
   * The opening environment's load once signed in. "Reload" pressed while it was opening: this
   * environment's address again, without any cache, and with the session it just got. Pressed
   * during this load, it replaces the load at once (reload() → #loadFresh), so a load that stalls
   * cannot hold it back. "stale" when another switch started or the window closed meanwhile.
   */
  async #loadOpening(view: WebContentsView, target: PanelTarget, reload: boolean, stale: () => boolean): Promise<"loaded" | "kept" | "stale"> {
    const load: PanelLoad = { target, promise: null, fresh: false };
    this.#load = load;
    try {
      if (this.#reloadOpening === target) this.#loadFresh(view, load);
      else if (reload) {
        // An address that differs only in its hash moves the page without loading it: the panel's
        // plain address loads then, and #goTo does the rest.
        const at = target.hash && !atPanel(view.webContents.getURL(), target.panelUrl) ? new URL(target.hash, target.panelUrl).href : target.panelUrl;
        load.promise = this.#loading(view.webContents.loadURL(at), target);
      }
      while (load.promise) {
        const current = load.promise;
        await current;
        if (stale()) return "stale";
        if (load.promise === current) load.promise = null;
      }
    } finally {
      if (this.#load === load) this.#load = null;
    }
    return reload || load.fresh ? "loaded" : "kept";
  }

  /** Move the loaded panel to one of its own pages, without loading it again. */
  #goTo(view: WebContentsView, target: PanelTarget, hash: string): void {
    const url = view.webContents.getURL();
    if (!atPanel(url, target.panelUrl) || new URL(url).hash === hash) return;
    view.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}; undefined`).catch((error) => console.error(`panel ${target.id}: ${(error as Error).message}`));
  }

  /** Load the opening environment's address without any cache now (panel-toolbar.ts), replacing its load. */
  #loadFresh(view: WebContentsView, load: PanelLoad): void {
    if (this.#reloadOpening === load.target) this.#reloadOpening = null;
    load.fresh = true;
    load.promise = this.#loading(loadFresh(view.webContents, load.target.panelUrl), load.target);
  }

  /** A panel load that does not throw: an error, or a load replaced by a later one, is logged. */
  #loading(promise: Promise<unknown>, target: PanelTarget): Promise<void> {
    return promise.then(() => {}, (error) => console.error(`panel ${target.id}:`, (error as Error).message));
  }

  /**
   * Reload the panel without the HTTP cache (panel-toolbar.ts), keeping its cookies and local
   * storage. While the selected environment is still opening (first sign-in, or a switch from
   * another panel still on screen), the opening itself loads it without the cache once signed in:
   * the page on screen may be another environment's, and signing in again is not needed.
   * `pending`: the environment a switch under way is opening (main.ts); the selector already
   * names it, so it is the one reloaded, once its opening starts.
   */
  async reload(pending: string | null = null): Promise<void> {
    const target = this.#target;
    const view = this.#view;
    if (!target || !this.toolbar.visible) return;
    if (pending !== null && pending !== target.id) {
      this.#reloadNext = pending;
      return;
    }
    if (this.#opening === target) {
      // Signed in and loading: replace the load now; still signing in: it loads fresh once done.
      if (view && !view.webContents.isDestroyed() && this.#load?.target === target) this.#loadFresh(view, this.#load);
      else this.#reloadOpening = target;
      return;
    }
    if (!view || view.webContents.isDestroyed()) {
      await this.open({ ...target }, { reset: true });
      return;
    }
    await forceReload(view.webContents, target.panelUrl).catch((error) => console.error(`panel ${target.id}: reload:`, (error as Error).message));
  }

  /**
   * The shown environment's own panel address in the system's default browser, or `pendingUrl`:
   * the address of the environment a switch under way is opening (main.ts).
   */
  async openInBrowser(pendingUrl?: string | null): Promise<void> {
    const url = this.toolbar.visible ? browserUrl(pendingUrl === undefined ? this.#target?.panelUrl : pendingUrl) : null;
    if (url) await shell.openExternal(url);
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
      ...signInRequests(ses),
      password: () => this.#target === target ? target.password() : Promise.resolve({ kind: "failed" }),
    });
    if (result === "managed") this.#managed.add(target.panelUrl);
    else if (result !== "unreachable") this.#managed.delete(target.panelUrl);
    return result;
  }

  #signInToBiz(view: WebContentsView, target: PanelTarget, { reauthorize = false, consent = false } = {}): Promise<BizPanelSession> {
    const pending = this.#bizSignIns.get(target.panelUrl);
    if (pending) return pending;
    const ses = view.webContents.session;
    const signIn = bizPanelSession(target.panelUrl, target.biz?.bizUrl ?? null, {
      claimSecret: () => target.claimSecret?.() ?? Promise.resolve(null),
      request: async (url, method, options) => {
        const response = await ses.fetch(url, { method, ...(options?.headers ? { headers: options.headers } : {}), credentials: "include",
          redirect: options?.noRedirect ? "error" : "follow", bypassCustomProtocolHandlers: true });
        return { status: response.status, body: await response.text() };
      },
      finishCallback: (url) => finishBizCallback(url, target.panelUrl, this.#managed.has(target.panelUrl), {
        cookies: () => ses.cookies.get({ url: new URL(target.panelUrl).origin }),
        get: async (callback) => {
          const response = await ses.fetch(callback, { credentials: "include", bypassCustomProtocolHandlers: true });
          await response.body?.cancel().catch(() => {});
          if (!response.ok) console.warn(`panel ${target.id}: Fyso Business callback returned HTTP ${response.status}`);
          return response.status;
        },
      }),
      loopback: (expected) => loopback({ state: expected, timeoutMs: BIZ_SIGN_IN_TIMEOUT, page: this.#loopbackPage }),
      openBrowser: (url) => shell.openExternal(url),
    }, { reauthorize, consent }).then((result) => {
      if (result === "unsupported") this.#noHandoff.add(target.panelUrl);
      // A session that was already there says nothing about the hand-off.
      else if (result !== "already") this.#noHandoff.delete(target.panelUrl);
      return result;
    }).finally(() => this.#bizSignIns.delete(target.panelUrl));
    this.#bizSignIns.set(target.panelUrl, signIn);
    return signIn;
  }

  async #resumeBizSignIn(view: WebContentsView, target: PanelTarget, form: BizSignInForm, url: string): Promise<void> {
    const result = await this.#signInToBiz(view, target, { reauthorize: true, consent: form.consent });
    if (this.#view !== view || this.#target !== target || view.webContents.isDestroyed() || !this.#shown) return;
    if (result === "already" || result === "claimed" || result === "signed-in") {
      const back = bizReturnTarget(form.returnTo, target.panelUrl) ?? new URL(target.hash ?? "", target.panelUrl).href;
      await view.webContents.loadURL(back).catch(() => console.warn("Fyso Business: could not reload the signed-in panel"));
      return;
    }
    console.warn(`panel ${target.id}: Fyso Business sign-in (${result})`);
    // No hand-off in this extension: the form goes where it was going (will-navigate lets it through now).
    if (result === "unsupported") await view.webContents.executeJavaScript(submitAgain(url)).catch(() => console.warn("Fyso Business: could not submit the sign-in form"));
    if (result === "logout-failed" && await this.#retryBizSignIn()) await this.#resumeBizSignIn(view, target, form, url);
  }

  /** Back to the app's list: the panel stays loaded, so showing it again is immediate. */
  hide(): void {
    // Back to the list while still signing in: the panel shows once ready.
    if (this.#opening && !this.#shown) this.#opening = null;
    if (!this.#shown) return;
    this.#shown = false;
    this.#opening = null;
    if (this.#host && !this.#host.isDestroyed() && this.#view) {
      if (this.#overlay) this.#host.contentView.removeChildView(this.#overlay);
      this.#host.contentView.removeChildView(this.#view);
      this.#host.setTitle(this.#appTitle());
      this.#host.webContents.focus();
    }
  }

  close(): void {
    this.hide();
    if (this.#view && !this.#view.webContents.isDestroyed()) this.#view.webContents.close();
    if (this.#overlay && !this.#overlay.webContents.isDestroyed()) this.#overlay.webContents.close();
    this.#view = null;
    this.#overlay = null;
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
      // After the panel's view, so it stacks above it (a later child is drawn on top).
      host.contentView.addChildView(this.#ensureOverlay());
    }
    this.#fit();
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
    // Full screen changes the content area: the view and the buttons follow it.
    host.on("enter-full-screen", this.#resize);
    host.on("leave-full-screen", this.#resize);
    host.once("closed", () => {
      if (this.#host !== host) return;
      this.#host = null;
      this.close();
    });
    return host;
  }

  /** The panel's view fills the whole content area; the buttons sit in its lower right corner. */
  #fit(): void {
    const host = this.#host;
    if (!host || host.isDestroyed() || !this.#view || !this.#shown) return;
    const { width, height } = host.getContentBounds();
    this.#view.setBounds({ x: 0, y: 0, width, height });
    this.#overlay?.setBounds(overlayBounds({ width, height }));
  }

  #ensureOverlay(): WebContentsView {
    if (this.#overlay && !this.#overlay.webContents.isDestroyed()) return this.#overlay;
    const overlay = new WebContentsView({
      // The page is made here and takes no input but its two buttons (the preload reads their clicks).
      webPreferences: { preload: this.#overlaySetup.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    overlay.setBackgroundColor("#00000000");
    overlay.webContents.on("will-navigate", (event) => event.preventDefault());
    overlay.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    void overlay.webContents.loadURL(overlayPage(this.#overlaySetup.labels()));
    this.#overlay = overlay;
    return overlay;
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
    const bizTarget = () => {
      const target = this.#target;
      return target && (target.biz || this.#managed.has(target.panelUrl)) ? target : null;
    };
    contents.on("will-navigate", (event, url) => {
      const target = bizTarget();
      const form = target && panelOrigin(contents.getURL(), target.panelUrl) ? bizSignInForm(url, target.panelUrl) : null;
      if (target && form && !this.#noHandoff.has(target.panelUrl)) {
        event.preventDefault();
        void this.#resumeBizSignIn(view, target, form, url);
        return;
      }
      if (staysInPanel(url)) return;
      event.preventDefault();
      external(url);
    });
    // A server redirect raises no will-navigate. The address before it says where the person was going.
    let hop = "";
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) hop = details.url;
    });
    contents.on("will-redirect", (event) => {
      if (!event.isMainFrame) return;
      const from = hop;
      hop = event.url;
      const target = bizTarget();
      if (!target || this.#noHandoff.has(target.panelUrl) || !isBizWebAuthorization(event.url, target.panelUrl, target.biz?.bizUrl ?? null)) return;
      event.preventDefault();
      const returnTo = panelOrigin(from, target.panelUrl) ? new URL(from).searchParams.get("return_to") : null;
      const page = bizSignInPage(target.panelUrl, returnTo);
      // A page that redirects even when held is not loaded again.
      if (from === page) return;
      setImmediate(() => {
        if (this.#view !== view || this.#target !== target || contents.isDestroyed()) return;
        void this.#loading(contents.loadURL(page), target);
      });
    });
    return view;
  }
}
