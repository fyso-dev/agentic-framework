// The panel inside the app: one window that shows an environment's panel, signed in before it
// loads (../environments/panel-sign-in.ts), and switches to another environment in place
// (D102). One persistent cookie session serves every environment: each has its own domain
// (<slug>-<port>.localhost), so their login cookies never mix, and a session the web login gave
// lasts as the login says (30 days by default) across restarts of the app. The page gets no
// Node; its preload exposes only the switcher's three calls (panel-preload.cjs). Links and
// navigations outside the current environment's own site open in the browser. A panel with
// Fyso Business-managed access also gets the Biz extension's session, signed in once in the
// person's browser, where their Biz session is (../environments/panel-biz-session.ts).
import { BrowserWindow, session, shell, type WebContents } from "electron";
import { loopback } from "../biz/oauth.ts";
import { bizPanelSession } from "../environments/panel-biz-session.ts";
import { inPanelSite, signInToPanel, type PanelSignIn } from "../environments/panel-sign-in.ts";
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

export class PanelWindows {
  #window: BrowserWindow | null = null;
  #target: PanelTarget | null = null;
  readonly #icon: string;
  readonly #preload: string;
  readonly #background: () => string;

  readonly #loopbackPage: (ok: boolean) => string;

  constructor(options: { icon: string; preload: string; background: () => string; loopbackPage: (ok: boolean) => string }) {
    this.#loopbackPage = options.loopbackPage;
    this.#icon = options.icon;
    this.#preload = options.preload;
    this.#background = options.background;
  }

  /** The environment the window shows now, or null without a window. */
  get current(): string | null {
    return this.#window && !this.#window.isDestroyed() ? (this.#target?.id ?? null) : null;
  }

  /** Whether an IPC call comes from the panel window while it shows its environment's site. */
  isPanel(sender: WebContents, frameUrl: string | undefined): boolean {
    return !!this.#window && !this.#window.isDestroyed() && sender === this.#window.webContents && !!this.#target && !!frameUrl && inPanelSite(frameUrl, this.#target.panelUrl);
  }

  async open(target: PanelTarget): Promise<PanelSignIn | "shown"> {
    const window = this.#ensure();
    if (this.#target?.id === target.id && window.webContents.getURL()) {
      this.#front(window);
      return "shown";
    }
    this.#target = target;
    window.setTitle(target.name);
    const ses = window.webContents.session;
    const result = await signInToPanel(target.panelUrl, target.user, {
      check: async (url) => {
        const response = await ses.fetch(url, { credentials: "include", bypassCustomProtocolHandlers: true });
        return { status: response.status, url: response.url };
      },
      password: target.password,
      login: async (url, body) =>
        (await ses.fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, credentials: "include", bypassCustomProtocolHandlers: true })).status,
    });
    if (result !== "already" && result !== "signed-in") console.warn(`panel ${target.id}: not signed in (${result}), showing the web login`);
    else if (target.biz && this.#target === target) {
      const biz = await bizPanelSession(target.panelUrl, target.biz.bizUrl, {
        request: async (url, method) => {
          const response = await ses.fetch(url, { method, credentials: "include", bypassCustomProtocolHandlers: true });
          return { status: response.status, body: await response.text() };
        },
        loopback: (expected) => loopback({ state: expected, timeoutMs: BIZ_SIGN_IN_TIMEOUT, page: this.#loopbackPage }),
        openBrowser: (url) => shell.openExternal(url),
      });
      if (biz !== "already" && biz !== "signed-in" && biz !== "unsupported") console.warn(`panel ${target.id}: no Fyso Business session (${biz}), showing its sign-in`);
    }
    // Another switch may have started meanwhile: only the latest one loads.
    if (window.isDestroyed() || this.#target !== target) return result;
    await window.loadURL(target.panelUrl).catch((error) => console.error(`panel ${target.id}:`, (error as Error).message));
    this.#front(window);
    return result;
  }

  close(): void {
    if (this.#window && !this.#window.isDestroyed()) this.#window.close();
  }

  #front(window: BrowserWindow): void {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }

  #ensure(): BrowserWindow {
    if (this.#window && !this.#window.isDestroyed()) return this.#window;
    const window = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 720,
      minHeight: 520,
      icon: this.#icon,
      backgroundColor: this.#background(),
      show: false,
      webPreferences: {
        session: session.fromPartition(PANEL_PARTITION),
        preload: this.#preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    this.#window = window;
    window.on("closed", () => {
      if (this.#window === window) {
        this.#window = null;
        this.#target = null;
      }
    });
    // The page title follows the panel; the environment's name stays in front of it.
    window.on("page-title-updated", (event, title) => {
      event.preventDefault();
      const name = this.#target?.name ?? "";
      window.setTitle(title && title !== name && !title.includes(name) ? `${name} — ${title}` : title || name);
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (this.#target && inPanelSite(url, this.#target.panelUrl)) void window.loadURL(url);
      else external(url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      if (this.#target && inPanelSite(url, this.#target.panelUrl)) return;
      event.preventDefault();
      external(url);
    });
    return window;
  }
}
