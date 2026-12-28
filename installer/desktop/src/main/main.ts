// The Fyso desktop app (ADR 0005, plan steps F2 to F4): one window and one tray icon over the
// environment registry. Starting and stopping stay `mise run up|down` in the project; creating
// one stays installer/qt/runtime/install.py; bringing one from Fyso Business adds fyso-ext-biz.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, protocol, session, shell, Tray, type IpcMainInvokeEvent } from "electron";
import { writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, relative, isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { extensionArgs, extensionCommitted, extensionSource, followArgs, handOff, handOffPanelGrant, linkCheckout, readPanelGrantClaimSecret, revokeGrantFile } from "../biz/extension.ts";
import { BIZ_COMMANDS, BizFlow, type BizCommand, type BizView } from "../biz/flow.ts";
import { metadata, revoke } from "../biz/oauth.ts";
import { bizTarget, parseBizUrl } from "../biz/origin.ts";
import { Creator } from "../create/creator.ts";
import { hostFactsFor, openCommandLineToolsInstaller } from "../create/preflight.ts";
import { environmentsConfined } from "../create/confinement.ts";
import { prepareRuntime } from "../create/runtime.ts";
import { installSource } from "../create/request.ts";
import { holdsToken, passesToken, readToken, writeToken } from "../engines/claude-secret.ts";
import { ClaudeConnect, type ConnectTarget } from "../engines/connect.ts";
import { credentialFiles, findOnPath, hostEngineFacts } from "../engines/engines.ts";
import { configureNativeMise, personPath, spawnMise } from "../environments/mise.ts";
import { readPanelPassword } from "../environments/password.ts";
import { localFolder, runWsl, wslArgs, type Place } from "../environments/wsl.ts";
import { answers, legacySources, readOptional, reconcile } from "../registry/legacy.ts";
import { findById } from "../registry/model.ts";
import { appDataDir, readRegistry } from "../registry/store.ts";
import { readBuild } from "../shared/channel.ts";
import { ACTION_KINDS, CREATE_COMMANDS, ENGINES_COMMANDS, type ActionKind, type CreateCommand, type EnginesCommand, type PasswordCopy, type Snapshot, type UpdateCommand, type UpdateView, type View, UPDATE_COMMANDS } from "../shared/api.ts";
import type { Destination } from "../notices/reducer.ts";
import { noticeHash } from "../notices/text.ts";
import { badgeAlone, withBadge, type Pixels } from "../tray/badge.ts";
import { trayMenuModel, type TrayItem } from "../tray/menu-model.ts";
import electronUpdater from "electron-updater";
import { downloadPage, macSigned, Updates, updateMode } from "./updates.ts";
import { desktopEntryPaths, ensureDesktopEntry } from "./desktop-entry.ts";
import { Environments } from "./environments.ts";
import { createI18n, loadResources, pickLanguage, textDefaults } from "./i18n.ts";
import { desktopTraits } from "./platform.ts";
import { traySupported } from "./tray-support.ts";
import { CLEAR_AFTER_MS, ClipboardClear } from "./clipboard-clear.ts";
import { signInReturned, viewOnShow } from "./window-view.ts";
import { Notifications } from "./notifications.ts";
import { PanelWindows } from "./panel-windows.ts";
import { latestSwitch } from "./panel-toolbar.ts";

const root = join(import.meta.dirname, "..", "..");
const packaging = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
  scriptInstall?: boolean; previewTag?: string; previewRevision?: string;
  fysoChannel?: unknown; fysoTemplateRef?: unknown; fysoExtensionRef?: unknown;
};
// The release channel (D114) the package was built for; stable unless it says canary.
const build = readBuild(packaging, process.env, app.isPackaged);
const canary = build.channel === "canary";
const preview = packaging.previewTag && packaging.previewRevision
  ? { tag: packaging.previewTag, revision: packaging.previewRevision } : undefined;
const rendererDir = join(root, "src", "renderer");
const ORIGIN = "app://fyso";
const dataDir = appDataDir(process.env, process.platform, homedir(), build.traits.dataFolder);
const traits = desktopTraits(process.platform);
const nativeWindows = process.platform === "win32";
if (nativeWindows) app.setAppUserModelId(build.traits.appId);
// Started from PowerShell 7, the app inherits its module path, and the Windows PowerShell 5.1
// that environments run (powershell.exe) then fails to load built-in modules such as Set-Acl.
// Without the variable, Windows PowerShell builds its own default.
if (nativeWindows) delete process.env.PSModulePath;
/**
 * install.py with its locales and workflow, staged by `mise run stage-installer`
 * (installer/qt/build.py); a package carries the same folder as plain files (electron-builder.yml).
 */
// Development only: a workbench case stands a failing install.py in (workbench/fix.spec.ts).
const installerOverride = !app.isPackaged ? process.env.FYSO_DESKTOP_INSTALLER_RESOURCES : undefined;
const installerResources = app.isPackaged
  ? join(process.resourcesPath, "installer")
  : installerOverride || (nativeWindows ? join(root, "..", "windows") : join(root, ".data", "installer", "package", "packages", "dev.fyso.setup", "data"));
if (nativeWindows) configureNativeMise(join(installerResources, "Invoke-FysoNativeMise.ps1"));

// A test or live check that sets FYSO_HOME keeps Chromium's own files there too, so it never
// writes in the person's profile, and its single-instance lock is its own.
if (process.env.FYSO_HOME) app.setPath("userData", join(process.env.FYSO_HOME, "chromium"));
// Canary's own Chromium profile and single-instance lock: its data folder, as stable's is its own
// ("Fyso"). A package's productName already names it; this also holds for a development run.
else if (canary) app.setPath("userData", dataDir);
// The app menu ("About …", "Quit …") and the macOS About panel read the app's name. A package's
// productName already is the channel's; a development run of canary names itself the same way.
if (canary) app.setName(build.traits.productName);

// Each environment's gateway listens on 127.0.0.1 only (FYSO_BIND). Chromium answers
// *.localhost with ::1 and, unlike a browser, the embedded panel did not fall back to IPv4:
// ERR_CONNECTION_REFUSED. The panel windows reach the gateway where it listens.
app.commandLine.appendSwitch("host-resolver-rules", "MAP *.localhost 127.0.0.1");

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
  if (c.kind === "resume" && "chosenPassword" in c) {
    return typeof c.chosenPassword === "string" ? { kind: "resume", chosenPassword: c.chosenPassword } : null;
  }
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

/** The shape of an engines command; a code or a token must be a string. */
function enginesCommand(value: unknown): EnginesCommand | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as { kind?: unknown; from?: unknown; code?: unknown; token?: unknown };
  if (!ENGINES_COMMANDS.includes(c.kind as EnginesCommand["kind"])) return null;
  if (c.kind === "connect") return c.from === "engines" || c.from === "card" ? { kind: "connect", from: c.from } : null;
  if (c.kind === "code") return typeof c.code === "string" ? { kind: "code", code: c.code } : null;
  if (c.kind === "token") return typeof c.token === "string" ? { kind: "token", token: c.token } : null;
  return { kind: c.kind } as EnginesCommand;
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
  const preferenceFile = join(app.getPath("userData"), "appearance.json");
  let lng = pickLanguage(app.getPreferredSystemLanguages(), process.env.FYSO_LANG);
  try {
    const saved = JSON.parse(await readFile(preferenceFile, "utf8"));
    if (saved?.lng === "en" || saved?.lng === "es") lng = saved.lng;
    if (saved?.theme === "light" || saved?.theme === "dark") nativeTheme.themeSource = saved.theme;
  } catch {
    // Missing or unreadable preferences must never block startup.
  }
  const i18n = await createI18n(lng, resources, build.traits.productName);
  const t = i18n.t.bind(i18n) as (key: string, values?: Record<string, string | number>) => string;
  // An AppImage run by hand has no launcher entry, so the dock shows a generic icon: write one.
  // Not under FYSO_HOME (tests and live checks never write in the person's profile).
  if (traits.desktopEntry && app.isPackaged && !process.env.FYSO_HOME) {
    void ensureDesktopEntry({
      appImage: process.env.APPIMAGE,
      iconSource: join(process.resourcesPath, build.traits.iconResource),
      paths: desktopEntryPaths(process.env, app.getPath("home"), build.traits.executableName),
      comment: t("app.description"),
      ...(canary ? { app: { name: build.traits.productName, id: build.traits.executableName } } : {}),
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
  await reconcile(dataDir, legacySources(dataDir, process.env, homedir(), build.traits.stateFolder), unfinished).catch((error) => console.error("reconcile:", error));

  const hasTray = await traySupported();
  let window: BrowserWindow | null = null;
  let tray: Tray | null = null;
  /** How many things wait for the person (notifications.ts). */
  let waiting = 0;
  let quitting = false;
  // The app's own updates (D105): only an installed package has a version and a feed to read.
  const signed = process.platform === "darwin" && app.isPackaged ? await macSigned(process.execPath) : false;
  const updates = packaging.scriptInstall ? null : new Updates(electronUpdater.autoUpdater, updateMode(process.platform, process.env, signed), (view) => {
    window?.webContents.send("fyso:update-view", view);
    renderTray(environments.snapshot);
  });
  let trayModel = "";
  const clipboardClear = new ClipboardClear(clipboard);
  // The page the browser shows after a Fyso Business sign-in returns to the app.
  const bizReturnPage = (ok: boolean, completed = "biz.page_done") =>
    `<!doctype html><meta charset="utf-8"><title>${escapeHtml(t("app.title"))}</title><body style="font:16px system-ui,sans-serif;margin:4em;text-align:center"><p>${escapeHtml(t(ok ? completed : "biz.page_failed"))}</p></body>`;
  const panels = new PanelWindows({
    window: () => {
      if (!window) createWindow();
      return window!;
    },
    appTitle: () => t("app.title"),
    loopbackPage: (ok) => bizReturnPage(ok, "biz.page_received"),
    retryBizSignIn: async () => {
      const options: Electron.MessageBoxOptions = {
        type: "warning",
        buttons: [t("biz.retry"), t("biz.logout_failed_cancel")],
        defaultId: 0,
        cancelId: 1,
        message: t("biz.logout_failed"),
        detail: t("biz.logout_failed_detail"),
      };
      const result = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
      return result.response === 0;
    },
    preload: join(root, "src", "preload", "panel-preload.cjs"),
    overlay: {
      preload: join(root, "src", "preload", "overlay-preload.cjs"),
      labels: () => ({
        reload: t("overlay.reload"),
        reloadHint: t("overlay.reload_hint"),
        openInBrowser: t("overlay.open_in_browser"),
        openInBrowserHint: t("overlay.open_in_browser_hint"),
      }),
    },
    background: () => (nativeTheme.shouldUseDarkColors ? "#0e0e12" : "#f5f5f6"),
  });

  const environments = new Environments(
    dataDir,
    hasTray,
    {
      panel: async (environment, name, panelUrl, signIn, latest, hash) => {
        const user = answers((await readOptional(join(localFolder(environment), ".copier-answers.yml"))) ?? "").get("admin_user") || "admin";
        // A switch checks again after the reads above: a later choice may have started meanwhile.
        if (latest && !latest()) return;
        // Fyso Business-managed access: the window signs in with the local password, then opens the
        // Biz panel session through the person's browser, where their Biz session already is.
        const fromBiz = environment.origin.kind === "biz" ? environment.origin.bizUrl : null;
        const biz = signIn === "biz" || fromBiz ? { bizUrl: fromBiz } : undefined;
        await panels.open({ id: environment.id, name, panelUrl, user, password: () => readPanelPassword(environment),
          claimSecret: () => readPanelGrantClaimSecret(localFolder(environment)), biz, hash });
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
    {
      // D100: only confined environments miss a Keychain login (off by default since D103).
      claudeApplies: environmentsConfined(process.platform),
      claudeLogin: () => stat(credentialFiles(process.env).claude).then((s) => s.isFile(), () => false),
    },
  );

  const notifications = new Notifications({
    file: join(app.getPath("userData"), "notifications.json"),
    t,
    freedesktop: traits.freedesktopNotifications,
    places: () => environments.bizPlaces(),
    open: (to) => void openNotice(to).catch((error) => console.error(`notification ${to.environment}:`, (error as Error).message)),
    counted: (number) => {
      waiting = number;
      countOnTray(number);
      countOnTaskbar();
    },
  });

  // Development only: a folder put first on the person's PATH, where a workbench case keeps fake
  // engine and gh commands (workbench/fix.spec.ts). Never in a package.
  const extraPath = !app.isPackaged ? process.env.FYSO_DESKTOP_EXTRA_PATH : undefined;
  if (extraPath) console.warn("fyso: FYSO_DESKTOP_EXTRA_PATH puts a folder first on the PATH (development only)");
  const appPath = async () => (extraPath ? `${extraPath}${delimiter}${await personPath()}` : personPath());

  // "Conectar Claude" (D100): the environments of this machine, never a WSL distribution's.
  const claudeTargets = async (): Promise<ConnectTarget[]> => {
    if (!environmentsConfined(process.platform)) return [];
    const running = new Set(environments.snapshot.environments.filter((e) => e.state === "running").map((e) => e.id));
    return (await readRegistry(dataDir)).environments
      .filter((e) => !e.distribution)
      .map((e) => ({ id: e.id, name: e.name, folder: localFolder(e), running: running.has(e.id) }));
  };
  const claude = new ClaudeConnect({
    platform: process.platform,
    path: appPath,
    // Development only: a live check stands a stub in for `claude setup-token` (driver/claude-connect.ts).
    findClaude: (path) => (!app.isPackaged && process.env.FYSO_DESKTOP_CLAUDE ? Promise.resolve(process.env.FYSO_DESKTOP_CLAUDE) : findOnPath("claude", path)),
    hostFacts: (path, shared) => hostEngineFacts(path, shared),
    targets: claudeTargets,
    hasToken: async (t) => holdsToken(await readFile(join(t.folder, "secrets.enc.yaml"), "utf8").catch(() => "")),
    passes: async (t) => passesToken(await readFile(join(t.folder, "framework", "scripts", "run-omb.sh"), "utf8").catch(() => "")),
    readToken: (t) => readToken(t.folder),
    writeToken: (t, token) => writeToken(t.folder, token),
    restart: (t) => environments.restart(t.id),
    openUrl: async (url) => {
      if (/^https:\/\//.test(url)) await shell.openExternal(url);
    },
    onChange: (view) => window?.webContents.send("fyso:engines-view", view),
  });

  // Development only: live checks on a host without the confinement prerequisites skip the
  // preflight (and make the project unconfined themselves, see driver/create.ts). Never in a package.
  const skipPreflight = !app.isPackaged && process.env.FYSO_DESKTOP_SKIP_PREFLIGHT === "1";

  // Fyso Business: https://fyso.biz unless FYSO_BIZ_URL (development) names another origin;
  // the extension from the public catalog unless FYSO_EXT_BIZ_SOURCE names a local checkout.
  const target = bizTarget(process.env);
  const extension = extensionSource(process.env);
  const extensionRef = build.extensionRef;
  if ("invalid" in target) console.warn("fyso: FYSO_BIZ_URL is not an HTTPS origin (HTTP only on localhost); Fyso Business sign-in is refused");
  else if (target.dev) console.warn("fyso: FYSO_BIZ_URL points at a development Fyso Business");
  if (extension.kind === "checkout") console.warn("fyso: FYSO_EXT_BIZ_SOURCE installs fyso-ext-biz from a local checkout (development only)");
  let bizShown: BizView = { kind: "idle" };
  const bizFlow = new BizFlow({
    target,
    // Development checks may shorten it; five minutes as the Swift app otherwise.
    timeoutMs: Number(process.env.FYSO_BIZ_SIGN_IN_TIMEOUT_MS) || 5 * 60_000,
    clientName: `${build.traits.productName} desktop`,
    openBrowser: (url) => shell.openExternal(url),
    page: bizReturnPage,
    connect: async (folder, log, grant, origin, panel) => {
      const place = { folder };
      await handOff(folder, grant);
      // The person's panel session, from the same browser tab: left for the extension whenever it
      // arrives, so the first "Abrir panel" claims it instead of going to the browser again.
      void panel.then((g) => g && handOffPanelGrant(folder, g)).catch((error) => console.warn("panel grant:", (error as Error).message));
      await linkCheckout(folder, extension);
      return spawnMise(place, extensionArgs(extension, { bizUrl: grant.origin, organization: origin.organization, projectId: origin.projectId }, nativeWindows), log);
    },
    onChange: (view) => {
      const before = bizShown;
      bizShown = view;
      window?.webContents.send("fyso:biz-view", view);
      // Back from the browser: the window comes to the front on the organization by itself.
      if (signInReturned(before, view)) showWindow("new", { steal: true });
    },
  });
  if (skipPreflight) console.warn("fyso: FYSO_DESKTOP_SKIP_PREFLIGHT=1, the create preflight is off (development only)");
  const creator = new Creator({
    dataDir,
    resources: installerResources,
    get lang() { return lng; },
    source: installSource(preview ? {} : process.env, build.templateRef),
    ...(canary ? { installChannel: { portRange: build.traits.portRange, stateFolder: build.traits.stateFolder } } : {}),
    // Its extensions keep following the canary ref on every later install and update (ext:follow).
    ...(canary && extensionRef ? { follow: async (place: Place, log: string) => (await spawnMise(place, followArgs(extensionRef), log)).exited } : {}),
    ...(preview ? { frameworkDist: "archive" as const } : {}),
    ...(app.isPackaged ? { prepareRuntime: (signal, progress) => prepareRuntime(dataDir, join(installerResources, "runtime.py"), signal, progress, preview,
      { tag: build.traits.runtimeChannel, ...(build.templateRef ? { revision: build.templateRef } : {}) }) } : {}),
    platform: process.platform,
    nativeWindows,
    path: appPath,
    hostFacts: skipPreflight ? null : hostFactsFor(process.platform),
    ...(process.platform === "darwin" ? { installCommandLineTools: () => openCommandLineToolsInstaller() } : {}),
    ...(process.env.FYSO_HOME && nativeWindows ? { defaultFolder: join(dataDir, "environments") } : {}),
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
    // Committed, as ext.cjs judges it: an answers file alone is an incomplete install, resumed below.
    extensionInstalled: ({ folder, distribution }) => extensionCommitted(folder, distribution
      ? async (argv, cwd) => (await runWsl(wslArgs(distribution, cwd, argv), { timeoutMs: 30_000 })).code
      : undefined),
    // The extension step again, in the base environment it left (the grant was handed over then).
    installExtension: async (place, origin, log) => {
      const bizUrl = parseBizUrl(origin.bizUrl);
      if (!bizUrl) return -1;
      await linkCheckout(place.folder, extension);
      return (await spawnMise(place, extensionArgs(extension, { bizUrl, organization: origin.organization, projectId: origin.projectId }, nativeWindows), log)).exited;
    },
    forget: async (folder, origin) => {
      if (origin.kind !== "biz" || !("url" in target) || origin.bizUrl !== target.url) return;
      const meta = await metadata(target.url);
      await revokeGrantFile(folder, target.url, (grant) => revoke(meta, grant));
    },
    onChange: (view) => window?.webContents.send("fyso:create-view", view),
    claudeToken: () => claude.tokenForNew(),
    writeClaudeToken: (folder, token) => writeToken(folder, token),
    claudeShared: () => claude.forgetPending(),
    // "Que lo arregle <engine>" (D109): the engine's state as the engine step sees it.
    appVersion: app.getVersion(),
    engineState: async (engine) => {
      await claude.check();
      return claude.view().states?.[engine] ?? null;
    },
    copyText: (text) => clipboard.writeText(text),
    openUrl: async (url) => {
      if (url.startsWith("https://github.com/")) await shell.openExternal(url);
    },
  });
  await creator.init().catch((error) => console.error("pending create:", error));

  // A release build has its own version; a local or pull-request package (0.0.0) never updates.
  if (app.isPackaged && app.getVersion() !== "0.0.0") updates?.start();
  function updateView(): UpdateView {
    return updates?.view ?? { kind: "script" };
  }
  function update(command: UpdateCommand): void {
    if (!updates) return;
    // Quitting before the install: the window's close-to-tray must not veto the restart (macOS).
    // A failed install gives it back, so closing the window hides it to the tray again.
    if (command === "restart")
      updates.restart(
        () => (quitting = true),
        () => (quitting = false),
      );
    else void shell.openExternal(downloadPage(build.traits.updateRelease));
  }

  /**
   * Show the window on `asked`, or with none (the Dock, a second launch, the tray icon) on what
   * is under way, else on the screen it had. `steal`: come in front of the browser (macOS).
   */
  function showWindow(asked?: View, { steal = false } = {}): void {
    if (!window) createWindow();
    // Asked for a screen of the app (the list, the create form): it comes out from under the panel.
    if (asked) panels.hide();
    window!.show();
    window!.focus();
    if (steal && process.platform === "darwin") app.focus({ steal: true });
    const view = viewOnShow(asked, bizFlow.view(), creator.view());
    if (view) window!.webContents.send("fyso:view", view);
  }

  function act(kind: ActionKind, id: string): void {
    if (kind === "copy-password") return void copyPassword(id).catch((error) => console.error(`copy-password ${id}:`, (error as Error).message));
    environments.act(kind, id).catch((error) => console.error(`${kind} ${id}:`, error));
  }

  /**
   * Read the environment's panel password through the project (D64) straight into the
   * clipboard; the window only learns what happened, and the password is never logged.
   */
  async function copyPassword(id: string): Promise<void> {
    const environment = findById(await readRegistry(dataDir), id);
    if (!environment) return;
    const user = answers((await readOptional(join(localFolder(environment), ".copier-answers.yml"))) ?? "").get("admin_user") || "admin";
    const read = await readPanelPassword(environment);
    let copy: PasswordCopy;
    if (read.kind === "read") {
      await clipboard.writeText(read.password);
      clipboardClear.copied(read.password);
      copy = { id, kind: "copied", user, clearSeconds: CLEAR_AFTER_MS / 1000 };
    } else {
      copy = read.kind === "not-stored" ? { id, kind: "not-stored", user } : { id, kind: read.kind };
    }
    // From the tray, a password that could not be copied is explained in the window.
    if (copy.kind !== "copied" && !window?.isVisible()) showWindow("list");
    window?.webContents.send("fyso:password", copy);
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
        case "notifications":
          return { type: "checkbox", label: item.label, checked: item.checked, click: () => {
            notifications.choose(!item.checked);
            renderTray(environments.snapshot);
          } };
        case "update":
          return { label: item.label, click: () => update(item.command) };
        case "quit":
          return { label: item.label, click: () => app.quit() };
      }
    });
  }

  function renderTray(snapshot: Snapshot): void {
    if (!tray) return;
    const items = trayMenuModel(snapshot, t, updateView(), notifications.choice);
    const serialized = JSON.stringify(items);
    if (serialized === trayModel) return;
    trayModel = serialized;
    tray.setContextMenu(Menu.buildFromTemplate(trayTemplate(items)));
  }

  function trayImage(count: number): Electron.NativeImage {
    const { file, height, template } = traits.trayIcon;
    const icon = nativeImage.createFromPath(join(brandAssets, "brand", file)).resize({ height });
    icon.setTemplateImage(template);
    if (template || !count) return icon;
    return drawn(withBadge({ ...icon.getSize(), data: icon.toBitmap() }, count));
  }

  const drawn = ({ data, ...size }: Pixels) => nativeImage.createFromBitmap(Buffer.from(data), size);

  /** What waits for the person, on the taskbar button: Windows has no number of its own for an app's icon. */
  function countOnTaskbar(): void {
    if (process.platform !== "win32" || !window || window.isDestroyed()) return;
    window.setOverlayIcon(waiting ? drawn(badgeAlone(waiting)) : null, waiting ? String(waiting) : "");
  }

  /** What waits for the person, on the tray icon. macOS draws a template image in one colour, so there it goes beside it. */
  function countOnTray(count: number): void {
    if (!tray) return;
    if (traits.trayIcon.template) tray.setTitle(count ? String(count) : "");
    else tray.setImage(trayImage(count));
    tray.setToolTip(count ? `${t("app.title")} (${count})` : t("app.title"));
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
    // Windows makes a new taskbar button each time the window comes back, without the number.
    window.on("show", countOnTaskbar);
    window.once("ready-to-show", () => window?.show());
    void window.loadURL(`${ORIGIN}/`);
  }

  // The panel window's instance switcher (D102, panel-preload.cjs): only that window, only on
  // its environment's own site. Ids are checked against the snapshot; nothing else comes in.
  const fromPanel = (event: IpcMainInvokeEvent) => panels.isPanel(event.sender, event.senderFrame?.url);
  // The panel's switcher opens an environment; the latest choice wins.
  const switchTo = latestSwitch({
    snapshot: () => environments.snapshot,
    start: (id) => environments.act("start", id),
    refresh: () => environments.refresh(),
    openPanel: (id, latest, hash) => environments.act("open-panel", id, latest, hash),
    // Reload and the browser (the floating buttons) act on the environment a switch is opening.
    onPending: (id) => {
      panels.pending = id;
    },
  });
  /**
   * A clicked notification: the window comes forward and opens its environment's panel there, as
   * any switch does. One that stopped or is gone by then is not started again: the list shows.
   */
  async function openNotice({ environment, thread }: Destination): Promise<void> {
    const running = () => environments.snapshot.environments.some((e) => e.id === environment && e.state === "running");
    showWindow(running() ? undefined : "list", { steal: true });
    // False also when a later choice won, which then keeps the window.
    if (running() && !(await switchTo(environment, noticeHash(thread))) && !running()) showWindow("list");
  }
  ipcMain.handle("fyso-panel:environments", (event) => {
    if (!fromPanel(event)) return null;
    const current = panels.current;
    return {
      items: environments.snapshot.environments.map((e) => ({ id: e.id, name: e.name, state: e.state, current: e.id === current })),
      canCreate: true,
    };
  });
  ipcMain.handle("fyso-panel:open", (event, id: unknown) => (fromPanel(event) ? switchTo(id) : false));
  ipcMain.handle("fyso-panel:recover-session", (event) => {
    const frame = event.senderFrame;
    if (frame && frame === event.sender.mainFrame) return panels.recoverSession(event.sender, frame.url);
  });
  ipcMain.handle("fyso-panel:home", (event) => {
    if (!fromPanel(event)) return false;
    showWindow("list");
    return true;
  });
  ipcMain.handle("fyso-panel:create", (event) => {
    if (!fromPanel(event)) return false;
    showWindow("new", { steal: true });
    return true;
  });

  // Only the registered panel origin in the main frame may share display preferences.
  const fromPanelRoot = (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    return !!frame && frame === event.sender.mainFrame && panels.isPanelOrigin(event.sender, frame.url);
  };
  ipcMain.handle("fyso-panel:appearance", (event) => fromPanelRoot(event) ? { lng, theme: nativeTheme.themeSource } : null);
  ipcMain.handle("fyso:appearance", async (event, key: unknown, value: unknown) => {
    if (!fromApp(event) && !fromPanelRoot(event)) return false;
    if (key === "theme" && (value === "light" || value === "dark")) nativeTheme.themeSource = value;
    else if (key === "lng" && (value === "es" || value === "en")) lng = value;
    else return false;
    try {
      writeFileSync(preferenceFile, JSON.stringify({ theme: nativeTheme.themeSource, lng }), { mode: 0o600 });
    } catch {
      console.warn("Could not persist window preferences");
    }
    if (key === "lng") {
      window?.webContents.send("fyso:language", lng);
      await i18n.changeLanguage(lng);
      renderTray(environments.snapshot);
    }
    if (fromApp(event)) panels.refreshAppearance();
    return true;
  });
  ipcMain.handle("fyso:texts", (event) => (fromApp(event) ? { lng, resources, defaults: textDefaults(build.traits.productName) } : null));
  // The floating buttons over a panel (panel-overlay.ts): only their own view asks. While a switch
  // is under way (from the panel's switcher) they act on the environment it is opening.
  const fromOverlay = (event: IpcMainInvokeEvent) => panels.isOverlay(event.sender);
  ipcMain.handle("fyso:reload-panel", (event) => {
    if (fromOverlay(event)) return panels.reload(panels.toolbar.pending);
  });
  ipcMain.handle("fyso:open-panel-in-browser", async (event) => {
    if (!fromOverlay(event)) return;
    const pending = panels.toolbar.pending;
    return panels.openInBrowser(pending && pending !== panels.toolbar.current ? await environments.panelUrl(pending) : undefined);
  });
  ipcMain.handle("fyso:snapshot", (event) => (fromApp(event) ? environments.snapshot : null));
  ipcMain.handle("fyso:act", async (event, kind: unknown, id: unknown) => {
    if (!fromApp(event) || !ACTION_KINDS.includes(kind as ActionKind) || typeof id !== "string") return;
    act(kind as ActionKind, id);
  });
  ipcMain.handle("fyso:update-view", (event) => (fromApp(event) ? updateView() : null));
  ipcMain.handle("fyso:update", (event, command: unknown) => {
    if (fromApp(event) && UPDATE_COMMANDS.includes(command as UpdateCommand)) update(command as UpdateCommand);
  });
  ipcMain.handle("fyso:engines-view", (event) => (fromApp(event) ? claude.view() : null));
  ipcMain.handle("fyso:engines", async (event, value: unknown) => {
    const command = fromApp(event) ? enginesCommand(value) : null;
    // Not awaited: a sign-in waits for the browser; the window follows fyso:engines-view.
    if (command) claude.command(command).catch((error) => console.error(`engines ${command.kind}:`, (error as Error).message));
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
    notifications.stop();
    claude.stop();
    // A copied password does not outlive the app that promised to clear it.
    if (clipboardClear.pending) {
      event.preventDefault();
      void clipboardClear.flush().finally(() => app.quit());
      return;
    }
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
    tray = new Tray(trayImage(0));
    tray.setToolTip(t("app.title"));
    tray.on("click", () => showWindow());
    renderTray(environments.snapshot);
  }
  createWindow();
  // macOS: clicking the Dock icon brings the window back (after the first window, never a second one).
  app.on("activate", () => showWindow());
  environments.start();
  notifications.start();
  void claude.check();
  const ready = `fyso: ready in ${Math.round(performance.now() - t0)} ms, tray ${hasTray ? "on" : "off"}, ${environments.snapshot.environments.length} environments`;
  console.log(ready);
  // The same line for a driver that asks the main process (driver/smoke.ts): its piped output is not always read.
  (globalThis as { fysoReady?: string }).fysoReady = ready;
}
