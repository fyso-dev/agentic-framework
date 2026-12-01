// The Fyso desktop app (ADR 0005, plan steps F2 to F4): one window and one tray icon over the
// environment registry. Starting and stopping stay `mise run up|down` in the project; creating
// one stays installer/qt/runtime/install.py; bringing one from Fyso Business adds fyso-ext-biz.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, session, shell, Tray, type IpcMainInvokeEvent } from "electron";
import { access } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { extensionArgs, extensionSource, handOff, linkCheckout, revokeGrantFile } from "../biz/extension.ts";
import { BIZ_COMMANDS, BizFlow, type BizCommand } from "../biz/flow.ts";
import { metadata, revoke } from "../biz/oauth.ts";
import { bizTarget } from "../biz/origin.ts";
import { Creator } from "../create/creator.ts";
import { nativeDocsUrl, nativeTemplate } from "../create/native-install.ts";
import { hostFactsFor, nativeHostFacts } from "../create/preflight.ts";
import { installSource } from "../create/request.ts";
import { personPath, spawnMise } from "../environments/mise.ts";
import { useNativeScripts } from "../environments/windows-native.ts";
import { WSL_DISTRIBUTION } from "../environments/wsl.ts";
import { legacySources, reconcile } from "../registry/legacy.ts";
import { appDataDir } from "../registry/store.ts";
import { ACTION_KINDS, CREATE_COMMANDS, type ActionKind, type CreateCommand, type Snapshot, type View } from "../shared/api.ts";
import { trayMenuModel, type TrayItem } from "../tray/menu-model.ts";
import { desktopEntryPaths, ensureDesktopEntry } from "./desktop-entry.ts";
import { Environments } from "./environments.ts";
import { createI18n, loadResources, pickLanguage } from "./i18n.ts";
import { desktopTraits } from "./platform.ts";
import { traySupported } from "./tray-support.ts";

const root = join(import.meta.dirname, "..", "..");
const rendererDir = join(root, "src", "renderer");
const ORIGIN = "app://fyso";
const dataDir = appDataDir();
const traits = desktopTraits(process.platform);
/**
 * Where new environments live: on this machine. Windows creates them natively (D99, ADR 0005);
 * the ones an earlier version created in WSL2 keep their distribution in the registry and are
 * started, stopped and watched there as before.
 */
const nativeWindows = process.platform === "win32";
/** The framework owner's native Windows scripts (installer/windows), shipped as plain files. */
const nativeScripts = app.isPackaged ? join(process.resourcesPath, "windows") : join(root, "..", "windows");
if (nativeWindows) useNativeScripts(nativeScripts);
/**
 * install.py with its locales and workflow, staged by `mise run stage-installer`
 * (installer/qt/build.py); a package carries the same folder as plain files (electron-builder.yml).
 */
const installerResources = app.isPackaged
  ? join(process.resourcesPath, "installer")
  : join(root, ".data", "installer", "package", "packages", "dev.fyso.setup", "data");

// A test or live check that sets FYSO_HOME keeps Chromium's own files there too, so it never
// writes in the person's profile, and its single-instance lock is its own.
if (process.env.FYSO_HOME) app.setPath("userData", join(process.env.FYSO_HOME, "chromium"));

/**
 * The design system's fonts and Fyso mark, never copied into this app: the panel's own files
 * (template/framework/panel/src/assets), plus JetBrains Mono from the same @fontsource pin the
 * panel uses. A package carries them as plain files (electron-builder.yml, extraResources).
 */
const MONO = "jetbrains-mono-latin-400-normal.woff2";
const brandAssets = app.isPackaged ? join(process.resourcesPath, "brand") : join(root, "..", "..", "template", "framework", "panel", "src", "assets");
const monoFont = app.isPackaged ? join(brandAssets, "fonts", MONO) : join(root, "node_modules", "@fontsource", "jetbrains-mono", "files", MONO);

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

/** `path` inside `dir`, or null when it would leave it. */
function inside(dir: string, path: string): string | null {
  const file = join(dir, decodeURIComponent(path));
  const rel = relative(dir, file);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? file : null;
}

/** app://fyso/<path> serves the renderer folder, the one library it imports, and the brand assets. */
function servedFile(pathname: string): string | null {
  if (pathname === "/vendor/i18next.js") return join(root, "node_modules", "i18next", "dist", "esm", "i18next.js");
  if (pathname === `/assets/fonts/${MONO}`) return monoFont;
  if (pathname.startsWith("/assets/")) return inside(brandAssets, pathname.slice("/assets/".length));
  return inside(rendererDir, pathname === "/" ? "index.html" : pathname);
}

function fromApp(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame?.origin === ORIGIN;
}

/** The shape of a create command; the form's fields are checked by the creator itself. */
function createCommand(value: unknown): CreateCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as { kind?: unknown; form?: unknown };
  if (!CREATE_COMMANDS.includes(c.kind as CreateCommand["kind"])) return null;
  if (c.kind === "start") {
    const origin = (c as { origin?: unknown }).origin;
    return typeof c.form === "object" && c.form !== null && (origin === "local" || origin === "biz") ? (c as CreateCommand) : null;
  }
  return { kind: c.kind } as CreateCommand;
}

function bizCommand(value: unknown): BizCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as { kind?: unknown; projectId?: unknown };
  if (!BIZ_COMMANDS.includes(c.kind as BizCommand["kind"])) return null;
  if (c.kind === "pick") return typeof c.projectId === "string" ? { kind: "pick", projectId: c.projectId } : null;
  return { kind: c.kind } as BizCommand;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void main();
}

async function main(): Promise<void> {
  await app.whenReady();
  const t0 = performance.now();
  const resources = loadResources(join(root, "locales"));
  const lng = pickLanguage(app.getPreferredSystemLanguages(), process.env.FYSO_LANG);
  const i18n = await createI18n(lng, resources);
  const t = i18n.t.bind(i18n) as (key: string, values?: Record<string, string | number>) => string;
  // An AppImage run by hand has no launcher entry, so the dock shows a generic icon: write one.
  // Not under FYSO_HOME (tests and live checks never write in the person's profile).
  if (traits.desktopEntry && app.isPackaged && !process.env.FYSO_HOME) {
    void ensureDesktopEntry({
      appImage: process.env.APPIMAGE,
      iconSource: join(process.resourcesPath, "icon.png"),
      paths: desktopEntryPaths(process.env, app.getPath("home")),
      comment: t("app.description"),
    });
  }

  // A package never runs without Chromium's sandbox. The AppImage launcher adds --no-sandbox
  // by itself where user namespaces are restricted, so say what to do instead of running bare.
  if (traits.sandboxGuard && app.isPackaged && app.commandLine.hasSwitch("no-sandbox")) {
    console.error("fyso: refusing to run without Chromium's sandbox (--no-sandbox)");
    dialog.showErrorBox(t("app.sandbox_title"), t("app.sandbox_detail"));
    app.exit(1);
    return;
  }

  // Deny every permission and every navigation away from the app's own pages.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    const file = url.host === "fyso" ? servedFile(url.pathname) : null;
    return file ? net.fetch(pathToFileURL(file).toString()) : new Response("not found", { status: 404 });
  });

  // Legacy registries are reconciled on every launch (plan F1). A failure leaves the
  // registry as it is; the window then shows whatever can be read.
  // An install the app has not finished is left out until it completes or is removed.
  const unfinished = await Creator.unfinishedFolders(dataDir).catch(() => []);
  await reconcile(dataDir, legacySources(dataDir), unfinished).catch((error) => console.error("reconcile:", error));

  const hasTray = await traySupported();
  let window: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let quitting = false;
  let trayModel = "";

  const environments = new Environments(
    dataDir,
    hasTray,
    {
      url: async (url) => {
        if (/^https?:\/\//.test(url)) await shell.openExternal(url);
      },
      folder: async (folder) => {
        await shell.openPath(folder);
      },
      confirmRemove: async (name, folder) => {
        const options: Electron.MessageBoxOptions = {
          type: "question",
          buttons: [t("remove.confirm"), t("remove.cancel")],
          defaultId: 1,
          cancelId: 1,
          message: t("remove.question", { name }),
          detail: t("remove.detail", { folder }),
        };
        const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
        return result.response === 0;
      },
    },
    (snapshot) => {
      window?.webContents.send("fyso:snapshot", snapshot);
      renderTray(snapshot);
    },
  );

  // Development only: live checks on a host without the confinement prerequisites skip the
  // preflight (and make the project unconfined themselves, see driver/create.ts). Never in a package.
  const skipPreflight = !app.isPackaged && process.env.FYSO_DESKTOP_SKIP_PREFLIGHT === "1";

  // Fyso Business: https://fyso.biz unless FYSO_BIZ_URL (development) names another origin;
  // the extension from the public catalog unless FYSO_EXT_BIZ_SOURCE names a local checkout.
  const target = bizTarget(process.env);
  const extension = extensionSource(process.env);
  if ("invalid" in target) console.warn("fyso: FYSO_BIZ_URL is not an HTTPS origin (HTTP only on localhost); Fyso Business sign-in is refused");
  else if (target.dev) console.warn("fyso: FYSO_BIZ_URL points at a development Fyso Business");
  if (extension.kind === "checkout") console.warn("fyso: FYSO_EXT_BIZ_SOURCE installs fyso-ext-biz from a local checkout (development only)");
  const bizFlow = new BizFlow({
    target,
    // Development checks may shorten it; five minutes as the Swift app otherwise.
    timeoutMs: Number(process.env.FYSO_BIZ_SIGN_IN_TIMEOUT_MS) || 5 * 60_000,
    openBrowser: (url) => shell.openExternal(url),
    page: (ok) =>
      `<!doctype html><meta charset="utf-8"><title>Fyso</title><body style="font:16px system-ui,sans-serif;margin:4em;text-align:center"><p>${escapeHtml(t(ok ? "biz.page_done" : "biz.page_failed"))}</p></body>`,
    connect: async (folder, log, grant, origin) => {
      const place = { folder };
      await handOff(folder, grant);
      await linkCheckout(folder, extension);
      return spawnMise(place, extensionArgs(extension, { bizUrl: grant.origin, organization: origin.organization, projectId: origin.projectId }, nativeWindows), log);
    },
    onChange: (view) => window?.webContents.send("fyso:biz-view", view),
  });
  if (skipPreflight) console.warn("fyso: FYSO_DESKTOP_SKIP_PREFLIGHT=1, the create preflight is off (development only)");
  const template = nativeTemplate(process.env);
  if (nativeWindows && template.dev) console.warn(`fyso: native environments are generated from ${template.source} @ ${template.ref ?? "main"} (development only)`);
  const creator = new Creator({
    dataDir,
    resources: installerResources,
    lang: lng,
    source: installSource(process.env),
    platform: process.platform,
    path: () => personPath(),
    hostFacts: skipPreflight ? null : hostFactsFor(process.platform, { resources: installerResources, distribution: WSL_DISTRIBUTION, lang: lng }),
    distribution: null,
    chooseFolder: async (current) => {
      const options: Electron.OpenDialogOptions = { defaultPath: current, properties: ["openDirectory", "createDirectory"] };
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    confirmRemove: async (name, folder) => {
      const options: Electron.MessageBoxOptions = {
        type: "warning",
        buttons: [t("create.remove_confirm"), t("create.keep")],
        defaultId: 1,
        cancelId: 1,
        message: t("create.remove_question", { name }),
        detail: t("create.remove_detail", { folder }),
      };
      const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
      return result.response === 0;
    },
    trash: (folder) => shell.trashItem(folder),
    onRegistered: async () => void (await environments.refresh()),
    takeBring: () => bizFlow.take(),
    extensionInstalled: (folder) => access(join(folder, ".copier-answers.ext-biz.yml")).then(() => true, () => false),
    forget: async (folder, origin) => {
      if (origin.kind !== "biz" || !("url" in target) || origin.bizUrl !== target.url) return;
      const meta = await metadata(target.url);
      await revokeGrantFile(folder, target.url, (grant) => revoke(meta, grant));
    },
    onChange: (view) => window?.webContents.send("fyso:create-view", view),
    native: nativeWindows
      ? { template, scripts: nativeScripts, facts: skipPreflight ? null : nativeHostFacts, openDocs: () => shell.openExternal(nativeDocsUrl(template)) }
      : null,
  });
  await creator.init().catch((error) => console.error("pending create:", error));

  function showWindow(view: View = "list"): void {
    if (!window) createWindow();
    window!.show();
    window!.focus();
    window!.webContents.send("fyso:view", view);
  }

  function act(kind: ActionKind, id: string): void {
    environments.act(kind, id).catch((error) => console.error(`${kind} ${id}:`, error));
  }

  function trayTemplate(items: readonly TrayItem[]): Electron.MenuItemConstructorOptions[] {
    return items.map((item): Electron.MenuItemConstructorOptions => {
      switch (item.kind) {
        case "separator":
          return { type: "separator" };
        case "label":
          return { label: item.label, enabled: false };
        case "environment":
          return { label: item.label, submenu: trayTemplate(item.submenu) };
        case "action":
          return { label: item.label, enabled: item.enabled, click: () => act(item.action, item.id) };
        case "new":
          return { label: item.label, click: () => showWindow("new") };
        case "show":
          return { label: item.label, click: () => showWindow("list") };
        case "quit":
          return { label: item.label, click: () => app.quit() };
      }
    });
  }

  function renderTray(snapshot: Snapshot): void {
    if (!tray) return;
    const items = trayMenuModel(snapshot, t);
    const serialized = JSON.stringify(items);
    if (serialized === trayModel) return;
    trayModel = serialized;
    tray.setContextMenu(Menu.buildFromTemplate(trayTemplate(items)));
  }

  function createWindow(): void {
    window = new BrowserWindow({
      width: 880,
      height: 680,
      minWidth: 560,
      minHeight: 480,
      title: t("app.title"),
      icon: join(brandAssets, "brand", "fyso-mark.png"),
      // The page's own background (--fy-bg), so the window never flashes another colour.
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#0e0e12" : "#f5f5f6",
      show: false,
      webPreferences: {
        preload: join(root, "src", "preload", "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    });
    window.removeMenu();
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      // app: is not a special scheme to WHATWG URL, so compare its parts, not .origin ("null").
      if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
    });
    window.on("close", (event) => {
      // With a tray the app keeps running; without one, closing the window quits it.
      if (hasTray && !quitting) {
        event.preventDefault();
        window?.hide();
      }
    });
    window.on("closed", () => (window = null));
    window.once("ready-to-show", () => window?.show());
    void window.loadURL(`${ORIGIN}/`);
  }

  ipcMain.handle("fyso:texts", (event) => (fromApp(event) ? { lng, resources } : null));
  ipcMain.handle("fyso:snapshot", (event) => (fromApp(event) ? environments.snapshot : null));
  ipcMain.handle("fyso:act", async (event, kind: unknown, id: unknown) => {
    if (!fromApp(event) || !ACTION_KINDS.includes(kind as ActionKind) || typeof id !== "string") return;
    act(kind as ActionKind, id);
  });
  ipcMain.handle("fyso:create-view", (event) => (fromApp(event) ? creator.view() : null));
  ipcMain.handle("fyso:biz-view", (event) => (fromApp(event) ? bizFlow.view() : null));
  ipcMain.handle("fyso:biz", async (event, value: unknown) => {
    const command = fromApp(event) ? bizCommand(value) : null;
    // Not awaited: the sign-in waits for the browser for minutes.
    if (command) bizFlow.command(command).catch((error) => console.error(`biz ${command.kind}:`, error));
  });
  ipcMain.handle("fyso:create", async (event, value: unknown) => {
    const command = fromApp(event) ? createCommand(value) : null;
    // Not awaited: an install runs for minutes; the window follows it through fyso:create-view.
    if (command) creator.command(command).catch((error) => console.error(`create ${command.kind}:`, error));
  });

  app.on("second-instance", () => showWindow());
  // macOS apps keep a standard menu (copy and paste in the form, Hide, Quit); elsewhere none.
  Menu.setApplicationMenu(
    traits.appMenu ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]) : null,
  );
  let released = false;
  app.on("before-quit", (event) => {
    quitting = true;
    environments.stop();
    if (!released && bizFlow.view().kind !== "idle") {
      // An unused Biz grant is revoked before the app goes away (at most 3 s).
      event.preventDefault();
      released = true;
      void Promise.race([bizFlow.reset(), new Promise((r) => setTimeout(r, 3000))]).finally(() => app.quit());
      return;
    }
    if (creator.busy) {
      // Quitting mid-install cancels it and stops what it started before the app goes away.
      event.preventDefault();
      void creator.shutdown().finally(() => app.exit(0));
    }
  });
  app.on("window-all-closed", () => {
    if (!hasTray) app.quit();
  });

  await environments.refresh();
  if (hasTray) {
    const icon = nativeImage.createFromPath(join(brandAssets, "brand", traits.trayIcon.file)).resize({ height: traits.trayIcon.height });
    icon.setTemplateImage(traits.trayIcon.template);
    tray = new Tray(icon);
    tray.setToolTip(t("app.title"));
    tray.on("click", () => showWindow());
    renderTray(environments.snapshot);
  }
  createWindow();
  // macOS: clicking the Dock icon brings the window back (after the first window, never a second one).
  app.on("activate", () => showWindow());
  environments.start();
  const ready = `fyso: ready in ${Math.round(performance.now() - t0)} ms, tray ${hasTray ? "on" : "off"}, ${environments.snapshot.environments.length} environments`;
  console.log(ready);
  // The same line for a driver that asks the main process (driver/smoke.ts): its piped output is not always read.
  (globalThis as { fysoReady?: string }).fysoReady = ready;
}
