# Fyso desktop app

One window and one tray icon over the person's Fyso environments ([ADR 0005](../../docs/adr/0005-desktop-app-electron.md), [plan](../../docs/desktop-app-plan.md)). It creates an environment with `installer/qt/runtime/install.py` (the same Dagu workflow the Qt wizard and the macOS installer run), starts and stops it with the project's own `mise run up|down`, and reads its state from the project's process-compose socket.

<a id="try-the-desktop-preview-windows"></a>
## Install on Windows

On Windows 10 22H2 (x64) or Windows 11 (x64 or Arm), run this from PowerShell:

```powershell
irm https://github.com/fyso-dev/agentic-framework/releases/download/desktop-latest/install.ps1 | iex
```

The script checks the installer against GitHub's SHA-256 digest and runs Fyso Setup for your user. On Windows on Arm, it uses the native installer when one is published, or the x64 installer under emulation. Open **Fyso** from Start. Like the macOS app, it checks the stable release feed for subsequent updates.

Quit Fyso from the tray before using the script to upgrade an existing installation. Fyso Setup installs to `%LOCALAPPDATA%\Programs\fyso-desktop`. When it succeeds, the script removes a previous ZIP installation (`%LOCALAPPDATA%\Programs\Fyso`) and its **Fyso Preview** shortcuts, leaving a single **Fyso** shortcut; if Setup fails, the ZIP installation stays as it was. Both use the same data folder, so environments are kept. To uninstall Fyso, use **Settings → Apps → Installed apps**.

## Download

Every change to this folder on `main` replaces the release **desktop-latest** on the repository's Releases page (`.github/workflows/desktop-release.yml`; it is never marked as the repository's latest release, which is the framework's). There is one file per system:

| System | File | The environments run |
| --- | --- | --- |
| Linux x64 | `Fyso-*.AppImage`, `fyso_*_amd64.deb` | natively, confined with bubblewrap |
| macOS Apple silicon | `Fyso-*-arm64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| macOS Intel | `Fyso-*-x64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| Windows x64 | `Fyso-Setup-*-x64.exe` | natively on Windows 10 22H2 or Windows 11 |

The macOS app and disk image are signed with a Developer ID certificate and notarized by Apple (see [Signing](#signing)); the Windows installer and the Linux packages are not signed.

Each build also stays in a permanent release **desktop-v\<version>** (for example `desktop-v0.1.11`) with the same packages and no update feeds: `desktop-latest` loses its files at the next build, and package managers need an address that never changes (D106).

Apps installed before the rename (D115) read `desktop-preview`. Until they have updated once, the publish script (`scripts/publish-release.sh`) also replaces `desktop-preview` with the same files, a migration mirror to remove later.

The script replaces a rolling release only when its successor is complete: it uploads every file into a draft `<tag>-next`, checks that the draft is there with all of them, then deletes the old release and gives the draft its name and tag. A failed upload or check deletes nothing that is published; run the publication again. If the publish step fails, after the old release is deleted, the channel has no release until the publication is run again.

`main` is the stable line. Work in progress is integrated on the rolling branch **canary**: `main` plus in-progress branches merged into it by hand, never merged back into `main`; each change reaches `main` only through its own pull request. `main` carries only the automation that GitHub must find on the default branch: `.github/workflows/canary-sync.yml` (daily at 06:00 UTC, on every push to `main` and on dispatch) checks out `canary`, merges `main` into it with `main`'s `scripts/canary-sync.sh`, pushes it, and dispatches `desktop-canary.yml` on `canary` (`gh workflow run desktop-canary.yml --ref canary`), so `canary`'s version of that workflow tests canary and publishes the "Fyso Canary" app. GitHub lists a dispatchable workflow only when it exists on the default branch, so `main` keeps `desktop-canary.yml` too ([Canary channel](#canary-channel)).

### Windows Package Manager

`winget install Fyso.Desktop` installs the Windows installer of a `desktop-v<version>` release. The manifests live in [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs/tree/master/manifests/f/Fyso/Desktop); each version is a pull request there that points to its permanent release's `Fyso-Setup-<version>-x64.exe` and its SHA-256, and Microsoft's pipeline validates and scans it before merging. A file downloaded by winget carries no browser download mark, so SmartScreen does not stop it, though the installer is still unsigned. After installing, the app updates itself from `desktop-latest` as any other Windows install does; winget shows the version it installed until the manifest for a newer one is merged.

### Updates

The installed app checks the `desktop-latest` release for a newer build 15 seconds after it starts and every six hours (D105, `src/main/updates.ts`). Each release build has its own version, `0.1.<run number>` of `desktop-release.yml`; local and pull-request packages stay `0.0.0` and never check. The release carries electron-builder's update feeds next to the packages (`latest.yml`, `latest-linux.yml`, `latest-mac.yml` with both macOS architectures, and the `.blockmap` files for differential downloads; the macOS disk image is not in the feed, the updater reads the zip), and the app reads them with electron-updater from the address in `electron-builder.yml`'s `publish`.

| Package | What the app does |
| --- | --- |
| Windows installer, AppImage, macOS signed with a Developer ID | Downloads the new version in the background; "Reiniciar y actualizar" in the window or the tray installs it (or it installs on quit). |
| `.deb`, a macOS app installed from an unsigned (ad hoc) build | Says "Hay una versión nueva" and "Descargar" opens the release page. Squirrel.Mac refuses a new bundle that is not signed by the same team (seen with an ad hoc build: "code failed to satisfy specified code requirement(s)"), so an unsigned Mac app never downloads it. |

A download or install that fails falls back to the release page for the rest of the session. Only the feed request leaves the computer.

### Opening an unsigned build

Released macOS builds are signed with Developer ID but not notarized, so macOS 15 and later also ask for these steps on first open; they apply as well to the ad hoc builds of forks and pull requests. **macOS** (13 Ventura or later). Apple's steps for an app it cannot verify ([Apple Support](https://support.apple.com/en-us/102445)):

1. Open the `.dmg`, drag Fyso to Applications and open it. macOS says it cannot verify the app: click **Done**.
2. Open **System Settings > Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the message about Fyso. The button is there for about an hour after the first attempt.
3. Click **Open** and enter your login password if asked. Fyso is then an exception, and opens normally from now on.

Since macOS 15, Control-click > Open no longer skips this. The browser marks the download with the quarantine attribute, which is what makes macOS ask. Those builds are signed ad hoc (no certificate), which an Apple silicon Mac needs to run them at all. If macOS instead says the app "is damaged and can't be opened", the step above is not offered; removing the quarantine attribute in Terminal opens it (`xattr -dr com.apple.quarantine /Applications/Fyso.app`). Neither dialog has been seen on a person's Mac yet: CI builds are never quarantined.

**Windows** (11 or later, x64). If SmartScreen shows "Windows protected your PC" when you run the installer, click **More info**, then **Run anyway**. The installer puts Fyso in your account only (`%LOCALAPPDATA%\Programs`) and needs no administrator rights.

## Canary channel

**Fyso Canary** is a second app built from the same sources with one build-time switch, `FYSO_CHANNEL=canary` (D114). It is the integration channel for work in progress: it is built from any git ref, by default the rolling branch `canary`, and installs and runs next to the stable app on the same machine. Without the switch the build is the stable app, exactly as before. Every value that differs lives in one table, `src/shared/channel.ts`:

| | Stable | Canary |
| --- | --- | --- |
| App id, name, executable | `dev.fyso.desktop`, Fyso, `fyso` | `dev.fyso.desktop.canary`, Fyso Canary, `fyso-canary` |
| Packages | `Fyso-*`, `fyso_*.deb` | `Fyso-Canary-*`, `fyso-canary_*.deb` (package `fyso-canary`) |
| Data folder (`environments.json`, Chromium profile, single-instance lock) | `Fyso` | `Fyso Canary` |
| install.py state (`projects.txt`, lock, Dagu home) under `XDG_STATE_HOME` | `fyso` | `fyso-canary` |
| Update feed | `desktop-latest` | `desktop-canary` |
| Runtime bundle manifest | `fyso-runtime-current` | `fyso-runtime-<sha>`, the versioned release of the build's own commit (`fyso-runtime-canary` points at the newest) |
| Template of new environments | the runtime's revision, or `main` | the exact commit the build was made from |
| Extensions of its environments (Fyso Business included) | each one's latest release | each one's `canary` branch when its repo has one (`ext:follow canary`), else its latest release |
| Name shown in the window, tray, menus, dialogs and Fyso Business consent | Fyso | Fyso Canary |
| Port blocks looked for when none is typed | 8400 to 9899 | 10400 to 11899 |
| Icon | `build/icon.png` | `build/icon-canary.png`, with an amber "CANARY" band |

The data folder is `~/Library/Application Support/Fyso Canary` on macOS, `%APPDATA%\Fyso Canary` on Windows and `$XDG_CONFIG_HOME/Fyso Canary` (`~/.config/Fyso Canary`) on Linux. `FYSO_HOME` still overrides it.

Coexistence rules:

- **Environments are not shared.** Each app lists only the environments it created or imported. Each install.py writes its own `projects.txt`, so neither app imports the other's environments. The macOS Swift app's legacy files sit only in the stable data folder. New environments of both apps go under `~/Fyso` by default, each in its own folder.
- **Ports do not collide.** The two ranges do not overlap, so a stopped environment of one app never gets its block reused by the other. In both apps install.py, or the native Windows installer, still skips any block with a port already in use on the machine, and refuses a typed block that is busy.
- **The package knows its channel.** `scripts/package.ts` writes the channel, the template commit (`git rev-parse HEAD` of the checkout) and the ref its environments' extensions follow (`FYSO_CANARY_EXTENSION_REF`, default `canary`) into the packaged `package.json`, where the running app reads them. A package never takes the channel from the environment.
- **It says "Fyso Canary".** No text writes the app's name: the locales use `{{app}}`, which `src/main/i18n.ts` fills with the channel's product name for the main process and the window. The packaged app menu and About panel take the bundle's name, and a development run of canary calls `app.setName`. Fyso Business's consent page shows `Fyso Canary desktop`. Stable texts are unchanged. Panels of canary environments are not rebranded: the app puts no name in them, and the window title then follows the panel page.
- **The template is pinned.** A canary build accepts only the runtime bundle built from its own commit. It reads the manifest of the versioned release `fyso-runtime-<sha>` of that commit, not the moving `fyso-runtime-canary`, so a later canary publication does not strand an installed build. The manifest must name the full commit SHA; otherwise creating an environment fails with "Unsupported Fyso runtime manifest" instead of using another template. Without a runtime for the system, install.py generates from `gh:fyso-dev/agentic-framework` at that commit (`--vcs-ref <sha>`).
- **Its environments' extensions follow `canary`.** Right after install.py, and again when an install is resumed, a canary app runs `mise run ext:follow canary` in the environment. That makes `project/marketplaces.yaml` follow that ref ([extensions contract §8](../../docs/extensions-contract.md#catalogs)), in one commit. Every install and update after that, from the app, the panel or `mise run ext:update`, takes each extension's `canary` branch when its repo has one: Fyso Business is installed through the same committed `apply add` as in stable. If the step fails, the log says so and the environment is still created, with its extensions following their releases. A local checkout (`FYSO_EXT_BIZ_SOURCE`) still takes precedence for Fyso Business.

Build one locally:

```sh
FYSO_CHANNEL=canary mise -C installer/desktop run package   # "Fyso Canary" packages into .data/dist
FYSO_CHANNEL=canary FYSO_HOME="$PWD/.data/canary-home" mise -C installer/desktop run app   # from source
```

A local package bakes the checkout's HEAD. Push that commit before creating environments with the package, because install.py can only fetch a commit that GitHub has. Its runtime manifest must also be published for that commit. A development run (`mise run app`) also reads `FYSO_CHANNEL`, `FYSO_CANARY_TEMPLATE_REF` and `FYSO_CANARY_EXTENSION_REF` from the environment.

Publish one: run **Desktop app canary release** (`.github/workflows/desktop-canary.yml`) with the `ref` to build (default `canary`). It resolves the ref to one commit, builds the runtime bundles of that commit and points `fyso-runtime-canary` at them (`runtime-bundle.yml`). It reuses the versioned `fyso-runtime-<sha>` release when that commit already has one. Then it builds and smoke-runs every system with `desktop.yml` and `FYSO_CHANNEL=canary`. With `live` (the default), the packages are built after that runtime is published, and each system creates an environment from its installed package through it. Then it replaces the rolling prerelease **desktop-canary**, which is never marked latest and has no permanent `desktop-v*` copy (`scripts/publish-release.sh --canary`). Canary versions are `0.<days since 2026-01-01>.<seconds of the UTC day / 2>`, so they grow whoever publishes, and the installed canary compares them only with its own feed.

**Canary sync.** `.github/workflows/canary-sync.yml` keeps `canary` current: daily at 06:00 UTC, on every push to `main` and on dispatch, it merges `main` into `canary` (`main`'s `scripts/canary-sync.sh`, run in the `canary` checkout, `--no-ff`) and pushes. When only the built panel (`template/framework/panel/dist`) conflicts, the sync rebuilds it and commits it; a failed rebuild counts as a conflict. Any other conflict pushes nothing and opens or updates the issue "canary: conflict merging main" (label `canary`), which lists the files and the `main` commit. Resolve it by hand on `canary`. Then the sync dispatches this publication on `canary`, which first runs `framework-checks.yml` on the commit. A failure opens "canary: tests failing". Each issue closes on the next run that does not have the problem. A push to `main` that `canary` already contains runs nothing. The daily and dispatched runs test and publish `canary` even without a new merge, so branches merged into it by hand are published too. fyso-ext-biz has the same sync for its own `canary`. The icon is regenerated with `python3 installer/desktop/scripts/canary-icon.py`, which is deterministic. macOS canary builds go through the same `desktop.yml` signing as stable's (D115): Developer ID signed, notarized when the `MACOS_NOTARY_*` secrets exist, and a published canary build fails without the certificate.

## What each system needs

- **Linux:** `python3 git`. Environments run unconfined by default (D103); with confinement turned on (`src/create/confinement.ts`) also `bubblewrap socat` and unprivileged user namespaces (stock Ubuntu 24.04 restricts them; the `.deb` brings its own AppArmor permission for the app, and creating an environment needs `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). The app checks before creating anything and says what is missing.
- **macOS:** Apple's Command Line Tools, which bring git and Python 3. The app checks for them and, when they are missing, offers a button that opens Apple's installer (`xcode-select --install`); after it finishes, "Ya terminó" checks again and the create goes on. Apple's dialog is not driven on CI: only the command is unit-tested. The first environment downloads the pinned macOS Tinyauth binary. The macOS menu bar app can supply its universal bundle.
- **Windows:** The [native runtime](../../docs/windows-native.md) installs the pinned tools and downloads the matching Tinyauth release binary on first use. New projects live on a Windows drive and use per-project loopback services. Dagu and OpenMausBot run without OS-level process sandboxing. Existing registered WSL2 environments continue to use their distribution. Fyso Business environments work there too (D101): the app installs fyso-ext-biz with the framework's Node glue and reads its access over authenticated loopback, and nothing of an environment shows a window. They need fyso-ext-biz v0.8.8 or later.

## Incremental environment creation

The header uses the framework panel’s ES/EN buttons and sun or moon switch. The system theme applies until a person chooses one. Desktop remembers preferences in its own profile and shares them with the current embedded panel through its main frame. The browser version and older panels without the preference bridge keep their own settings. Switching languages leaves the form draft, installation and reading position intact. A running installer keeps the language it received at launch.

Choose a CLI, then Local or Fyso Biz, then the environment details. Returning to the CLI from the form preserves the draft. The installer supplies progress and verification events. The reading pane shows one default team member at a time alongside these events. It rotates every 12 seconds, pauses on manual navigation and starts paused with reduced motion. Its example requests never invoke a bot. The panel uses the live roster for the chief and the existing Setup check for the review.

After a failed attempt, recheck CLI availability without restarting the installer. A prerequisite failure allows diagnosis only. Starting the engine requires a separate click. Only resumable installs offer the existing resume action.

Local installs can resume after generation (D116). Desktop saves an attempt ID, the target and the installer identity. The installer checks its own state under a lock before reusing a folder. Source installs retry the original Dagu run, retaining successful parallel steps. Bundle installs resume at the next recorded operation. Native Windows tracks setup and startup separately. A chosen password is requested again only while access setup is pending. Recovery records contain neither passwords nor Biz grants. An interrupted initial Biz connection still follows the grant flow.

Run `bash installer/desktop/scripts/workbench.sh --grep @recovery` from the repository root to interrupt startup, quit Desktop and resume the same project. The test checks the original folder, port, preserved user data, command history and registration. It uses an isolated source installation. Packaged and native Windows acceptance require separate runs.

On native Windows, rechecking the engine reads the current machine and user PATH and common CLI installation directories. The inherited search order wins. Stop and start a running environment after installing or moving a CLI to refresh the agent process. Its isolated profile stays separate from the user's home. Opening a new agent session also reloads the regenerated MCP configuration.

## Panel password

Nobody has to type one. Each new environment gets the user `admin` and a generated password in the shape `kfmt-pwze-rqsu-7dnx`, which the project keeps encrypted (D64). A local environment's form also offers "Prefiero elegir mi contraseña": ticked, it shows a password field with install.py's rule (12 to 72 bytes, one line), and the typed password goes to install.py the same way, on stdin only. The Fyso Business form has no such choice. "Copiar contraseña" on its card, on the done screen and in its tray submenu reads it back with the project's `mise run web-auth:password` (through the native mise wrapper on Windows, inside the distribution for a registered WSL2 environment) and puts it in the clipboard; the window never shows it and the app never logs it (D99). The main process clears the clipboard 30 seconds later if it still holds that password (also with the window hidden, and at once when the app quits); something copied afterwards stays. It works for environments created with a typed password too; one created before D64 has none stored, and the card says how to set a new one.

A Fyso Business environment whose panel signs in with Fyso Business has no "Copiar contraseña" (card, tray, done screen): the local password is then only an emergency key. The app decides it from the project's files, not from where the environment came from: fyso-ext-biz's provider fragment (`extensions/biz/tinyauth.providers.yaml`) is there and `project/auth/tinyauth.yaml` sets `oauth.autoRedirect: fyso-biz`. The extension's connection hook sets the redirect only once its sign-in client is stored; a project that chose another redirect keeps its password form; removing the extension drops the fragment. An environment brought with fyso-ext-biz v0.8.6 has neither, and keeps the button. `driver/sign-in.ts` checks the card and the tray against fixture folders.

## Panel inside the app

"Abrir panel" (card, done screen, tray) opens the environment's panel in the app's own window, already signed in (D102, D104): the panel covers the list of environments, the window grows to fit it, and "Todos los entornos" in the panel's project menu brings the list back (the panel stays loaded, and the app checks its session before showing it again). Asking for the list or the create form from the tray does the same. One persistent cookie session serves every panel (`persist:panels`). Each environment has its own domain (`<slug>-<port>.localhost`), so their login cookies stay apart. Before loading, the app asks the panel whether the session is signed in. If not, it reads the project's password as "Copiar contraseña" does (D64, D99) and signs in through the web login's own API (Tinyauth's `POST /api/user/login`, the same session a browser gets). The password stays in memory and is never logged. Without a stored password (a shared login, an environment from before D64) or with a refused one, the window shows the web login.


The panel fills the whole window: the native title bar stays and there is no toolbar strip of the app's own (the panel has its own header and environment switcher). Two small icon buttons float near the panel's upper right corner (12 px from the right edge and 72 px from the top to leave space for the panel header), in a pill that follows the system's light or dark theme: **Reload** and **Open in browser**. They are a separate transparent `WebContentsView` added after the panel's, so it stacks above it, sized to the pill and its shadow only (`src/main/panel-overlay.ts`, `src/preload/overlay-preload.cjs`; its page is made in the main process from the locales' `overlay.*` texts, with a tooltip and an accessible name each), and the main process answers their two calls only to that view. Both follow the window on resize and in full screen. **Reload** is `reloadIgnoringCache`: the page and its assets are fetched again past the HTTP cache, cookies and local storage stay; when the view is blank or an embedded app such as OpenMausBot took it, it loads the selected environment's registered panel address instead (the way back to the panel), and so does a reload pressed while that panel is still opening. That load runs with the cache disabled for this web contents only, through Electron's `webContents.debugger` (`Network.setCacheDisabled`, DevTools' "Disable cache"): a plain `loadURL` would run the scripts Blink already holds in memory, even with a `pragma: no-cache` header or the origin's HTTP cache cleared, before any reload could replace them. The debugger is detached once the load ends, so the cache works again; `driver/reload-cache.ts` checks all three cases in real Electron, with an updated script under the same URL that logs every run, so a cached copy that ran even once fails the check. **Open in browser** gives the selected environment's registered panel address to the system's default browser. While a switch from the panel's switcher is under way, both act on the environment it is opening. Signing out stays in the panel's own session menu.

In that window the project name in the panel's top bar is a menu: the app's environments (the current one checked, stopped ones marked) and "Crear entorno nuevo", which brings the app window to its create screen. Choosing another environment signs in and loads its panel in the same window; a stopped one is started first. The page gets no Node: its preload (`src/preload/panel-preload.cjs`) exposes the environment switcher and session recovery methods on `window.fysoDesktop`. A session expiry triggers one recovery attempt before the panel reloads. The app accepts that request only from the current panel's top-level page and uses the current environment's stored credentials. Signing out still reloads the page directly. Links and navigations outside that site open in the browser. The gateway listens on 127.0.0.1 only, and Chromium resolved `*.localhost` to `::1` without falling back (`ERR_CONNECTION_REFUSED`), so the app maps `*.localhost` to 127.0.0.1 (`host-resolver-rules`). Code: `src/environments/panel-sign-in.ts`, `src/main/panel-windows.ts`, the panel's `src/lib/desktopHost.ts`.

An environment with Fyso Business-managed access also needs the Biz extension's panel session, opened by signing in to Fyso Business (D104). The app's window has no Biz session; the person's browser has it, with their SSO. When the app creates the environment, the same browser tab authorizes the environment's connection and, right after (the loopback answers the first callback with a redirect to the second authorization), the person's panel session: two grants, since Biz rotates refresh tokens and each has one owner. The app leaves the second one in the project (`.data/ext/biz/panel-grant.json`) with a fresh 256-bit claim secret in the same owner-only file. The first "Abrir panel" reads that secret locally and sends it only in `X-Fyso-Grant-Claim` to the environment's panel claim route, with redirects disabled; the secret is never part of the Biz grant, a URL, or a log. The extension validates it once (`POST /api/ext/biz/profile/handoff/claim`, current fyso-ext-biz claim contract, PR #76): no browser at all. If the person closes the tab at the second authorization, the create goes on and the panel uses the browser handoff below. Otherwise (an environment created before, or the claim gone), after the web login (managed environments use Biz only; no local-password login), the window asks the extension for the sign-in address with a loopback redirect (`POST /api/ext/biz/profile/handoff?redirect_uri=http://127.0.0.1:<port>/callback`, RFC 8252) and the app opens it in the browser. Biz signs the person in there (skipped with a live Biz session) and sends the code to the app's one-shot listener; the window then requests the extension's own callback with it, holding the binding cookie the handoff gave it, and loads the panel. The extension keeps the PKCE verifier and does every check it does for a browser; the app only carries the code and never sees a token. The session lasts as the extension's does (30 days, while Biz renews it), so later opens skip the browser. The authorization address must be on the environment's Biz origin. An extension older than the handoff (before fyso-ext-biz v0.8.9) answers 404 and the window shows the extension's own sign-in page, as before. The window never goes on to Biz by itself (#283): Google refuses embedded browsers, so when that page redirects to its own authorization the app keeps the window on it (`?error=desktop_sign_in`, which the page does not redirect from). Its forms (sign in, renew with `consent=1`, use another account) take the same browser handoff; a renewal or another account adds `prompt=consent` (without it Biz approves on the browser's live session, returning the same account; its consent screen is where the person can switch), and a `return_to` inside the environment's site is where the window goes afterwards. Code: `src/environments/panel-biz-session.ts`.

## Notifications

While the app runs, also with its window closed to the tray, it tells the person what reached them in Fyso Business collaboration (D126). Each notification says who, what kind of thing and its title, never what a message says. A click brings the window forward and opens that environment's panel, signed in, on the thread; a panel already open there only moves to it, without loading again. The app's icon shows how many things wait: on macOS, on Linux docks that support it, and on the Windows taskbar button while the window is open. The tray icon carries it too (`src/tray/badge.ts`): a red badge on Linux and Windows, up to 9 and then "9+"; and the number beside the icon in the macOS menu bar. "Mostrar notificaciones" in the tray menu turns notifications off; the number stays. The choice is kept in `notifications.json`, next to `appearance.json` in the app's own data folder.

Every 5 seconds the app asks the extension of each live Fyso Business environment `GET /colaboracion/avisos`, on the same private path as its access (every 30 seconds in a WSL distribution, where each question starts a `wsl.exe`). An extension without that route, or an answer the app does not understand, shows nothing. The rules are one pure function, `src/notices/reducer.ts`:

- A notice shows when two readings in a row carry it, so what an open page reads at once never shows. A room that never stops for two readings shows at its fourth.
- An environment's first reading, for each person it is connected as, is one summary; so are more than five new ones at once. A single one says what it is.
- News on the same matter, also in a summary, takes the place of its notification without a sound (on Linux the desktop decides about the sound). What was read, here or anywhere else, closes.
- The same notice in two environments of one person shows once, and what was told once is not told again when the two disagree. The number on the icon is each person's highest, added up.
- Two failed readings change nothing; at the third the environment has nothing to say until it answers again.
- What arrives while notifications are off does not come back when they are turned on.

What other people wrote is checked and cleaned where it comes in (`src/notices/reading.ts`): short, one line, no control characters, and only a UUID ever reaches the panel's address. A Linux desktop may read a notification's body as markup, so `<` and `>` are replaced there. Electron does not pass `silent` on to Linux; low urgency would be quiet too, but GNOME shows no banner for it, so the later messages of a room would go unseen. macOS refuses the notifications of an unsigned build; the app logs that once.

`mise -C installer/desktop run live:notifications` proves the path on Linux with a stand-in environment and desktop on a private session bus and a virtual screen (`driver/notifications.ts`; needs `python3-gi`, `xvfb` and `dbus-run-session`).

## Let the engine fix it

When creating an environment fails, the window offers "Que lo arregle {engine}" for the AI engine chosen for it, if that engine is installed and signed in on this computer (D109). The engine runs headless (`src/create/fix.ts`): it reads a `context.md` with the install log, the failed step and the doctor checks, fixes what it can inside the project folder only (or, when the install created no folder, only diagnoses), and writes `report.md`. `framework/` is never edited: a framework bug goes in the report as a proposed patch. Its lines show in the window and "Detener" stops it and the tools it started. The app redacts the report (`src/create/report.ts`: home folder to `~`, user name, tokens and secret environment values) before showing it. Nothing leaves the computer until the person clicks "Publicar en GitHub" (`gh issue create`, label `installer`), or "Abrir en GitHub" (the prefilled form, when gh is missing or signed out) or "Copiar informe". The project panel offers the same on a failed Setup step through `framework/scripts/setup-fix.cjs`, a port of these two files: change both together.

## Claude Code on every environment

Before the create form (local and Fyso Business) the window asks for the AI engine and says whether each one is connected on this computer (D100). Environments run unconfined by default (D103): they use the person's own login however it is kept, so a signed-in Claude Code is connected and "Conectar Claude" is not offered. The rest of this section applies when confinement is turned on (`src/create/confinement.ts`). A confined environment reaches an engine's login only through its credential file, linked into its sandbox; Claude Code on macOS keeps its login in the Keychain, so there it shows "Tenés la sesión iniciada en esta Mac, pero tus entornos no pueden usarla" and offers **Conectar Claude**. That runs `claude setup-token` inside a pseudo-terminal (`script`), which opens the browser; when the person accepts, the app reads the one-year token, writes `CLAUDE_CODE_OAUTH_TOKEN` into every registered environment's `secrets.enc.yaml` with the project's own sops (and commits that file), and restarts the running ones. If the browser shows a code, a field takes it; "Prefiero hacerlo en una terminal" takes a token made with `claude setup-token` by hand. With no environment yet, the token waits in memory for the next create. New environments get it at create time. An environment card says "Claude no está conectado en este entorno" (with the same button) when its bots use Claude and nothing reaches them, and asks for the panel's Update when its framework is older than D100. Not on native Windows (no sandbox: the person's own login reaches the environments) nor for WSL2 environments. A wrong or expired token is not detected before a bot uses it.

## Development

```sh
mise trust installer/desktop
mise -C installer/desktop run test      # unit tests and the type check
mise -C installer/desktop run package   # this system's packages into .data/dist (FYSO_CHANNEL=canary: Fyso Canary)
mise -C installer/desktop run app       # run from source (set FYSO_HOME and XDG_STATE_HOME)
```

Pull requests run the Workbench launcher regression in Framework checks. The full Desktop
matrix runs after relevant changes reach `main`, or when started manually. It runs the
Desktop unit tests, type check, packaging and installed smoke tests on Linux, macOS and
Windows. The release workflow runs the matrix before updating the release. A push that
rebuilds the release also runs the packaged local create check on Windows. A manual run
can exercise the packaged create and lifecycle check and the fake Fyso Business environment
flow (`driver/live-create.ts` and `driver/live-biz.ts`).

## Workbench

Run from the repository root with the Node version pinned in [mise.toml](mise.toml) and the
[desktop prerequisites](#what-each-system-needs). The launcher installs the pinned npm dependencies
if needed. In source mode it also fetches the pinned Electron binary and, on macOS and Linux,
stages the installer using Python 3 and mise.

| Host | Playwright UI | Headless test runner |
| --- | --- | --- |
| macOS or Linux | `bash installer/desktop/scripts/workbench.sh --workbench` | `bash installer/desktop/scripts/workbench.sh` |
| Linux without a display | `xvfb-run -a bash installer/desktop/scripts/workbench.sh --workbench` (with a way to view that display) | `xvfb-run -a bash installer/desktop/scripts/workbench.sh` |
| Windows PowerShell 5.1 | `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\installer\desktop\scripts\workbench.ps1 --workbench` | `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\installer\desktop\scripts\workbench.ps1` |

On Windows with mise, run `mise install` and `mise exec -- powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/workbench.ps1 --workbench` from `installer/desktop`. This makes the pinned Node available to the child PowerShell process.

In UI mode, select **@local** or **@biz** in the tag filter, or run a single case. The first UI run downloads Playwright's pinned
Chromium for the workbench itself. The Electron app still requires a display in headless runner
mode. On Linux, an unpackaged Electron without a root-owned `4755` `chrome-sandbox` uses the
development fallback described in [electron.sh](scripts/electron.sh). Packaged runs retain their
Chromium sandbox.

- **First-run smoke** opens the real app on an empty registry and checks the Local and Fyso
  Business choices.
- **Create a local environment** takes the Local path, selects Claude, submits the form and
  records the observed installer stages and times. On macOS and Linux the installer must reach
  `done` or return a `partial` at doctor whose only failed checks are for engine sign-in. Native
  Windows must reach `done` and register a native environment.
- **Lifecycle from the list** provisions its own environment so the case can also run by itself.
  A sign-in-only partial is registered in the disposable test registry to exercise the list.
  The case checks Start, the gateway's response to an anonymous request, sign-in with the copied
  password, absence of that password from the desktop page, and Stop. Windows also watches for
  stray environment windows and verifies the copied credential across the gateway services.

- **Create an environment from Fyso Business** signs in, selects the organization, creates the
  environment, verifies its grant and access, signs in to the panel, updates the Biz extension,
  runs its scheduled workflows and checks, then exercises Stop and Start.
- **Biz session recovery** provisions a disposable environment, automates browser authorization and
  verifies the Electron panel session survives both an app relaunch and a stack restart.
  It then removes only the test panel's Biz cookie and reconnects from the panel login form.
  Run it with `--grep @biz-session-recovery` and omit `--workbench` to run without manual input.

The Biz case starts its own fake Biz on a free loopback port by default. It needs no Docker or
Biz account. It uses a Pi test credential inside the disposable fixture and makes no model calls.
The extension is cloned into the case directory at the same test revision as desktop CI.
The panel update moves it to a second pinned revision. Set `FYSO_EXT_BIZ_SOURCE` to a local
fyso-ext-biz Git checkout to use it as the clone source.

| Host | Fake Biz only | Local Biz stack |
| --- | --- | --- |
| macOS or Linux | `bash installer/desktop/scripts/workbench.sh --grep @biz` | `bash installer/desktop/scripts/workbench.sh --biz-local --biz-root /path/to/fyso-business --grep @biz` |
| Linux without a display | Prefix the commands with `xvfb-run -a` | Prefix the commands with `xvfb-run -a` |
| Windows PowerShell 5.1 | `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\installer\desktop\scripts\workbench.ps1 --grep '@biz'` | `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\installer\desktop\scripts\workbench.ps1 --biz-local --biz-root C:\path\to\fyso-business --grep '@biz'` |

Add `--workbench` to open the Playwright UI with either Biz mode. For local Biz, start
`npm run local:full:up` from the fyso-business checkout first. Use `--biz-root` or set
`FYSO_BUSINESS_ROOT` to that checkout. The launcher checks Biz and fake-fyso health and
validates `.data/local/credentials.env` against `infra/local/seed/organizacion.json`. The main
case signs in as the seeded owner. The local-only access case checks that Biz refuses an MCP
grant to the seeded `sinacceso` person. The cases keep seed credentials in memory and omit
screenshots, traces and application log attachments in local Biz mode. They attempt to revoke
the environment's own grants at teardown. The shared fake-fyso dataset is left intact, so the
workbench never calls its global reset endpoint. The stack can retain OAuth client registrations
and web sessions until they expire or the stack is reset.

Use `--app <path>` or set `FYSO_LIVE_APP` to drive a packaged executable. For a macOS bundle, point
to its executable inside `Contents/MacOS`. Source mode generates the test project from this
checkout's Git `HEAD` unless you set `FYSO_SOURCE` and/or `FYSO_REF`.
`--port 47720` or `FYSO_LIVE_PORT` changes the starting point for the free 20-port block search.
Each environment receives a fresh block, including when a case is rerun in UI mode.
`--grep "create a local environment"` selects just the create case.

The pinned tools come from this machine's mise installs (only installed tool versions are
shared; mise's config, state and cache stay in the run folder). `--clean-mise` installs them
from scratch, as a new machine does. On macOS that needs mise 2026.12.2 or later: earlier
native-tls builds, such as Homebrew's, cannot reach Sigstore's CDN and the tool install fails
(jdx/mise#16409). The launcher warns about it.

Each case has a temporary registry, Chromium profile, XDG folders and project directory. The
headless runner prints the HTML report location. Successful runs retain the report and remove
the case directories by default. Use `--keep` to retain the whole run folder. Failed headless
runs retain the whole folder for diagnosis. **Keep the UI timeline, traces, screenshots, logs and
HTML report local. They may contain the generated password of the disposable panel.**

## Signing

The macOS app and disk image released from `main` are signed with a Developer ID certificate (D115). Notarization is optional and off until the `MACOS_NOTARY_*` secrets exist: without it Gatekeeper still blocks the first open of a download (see [Opening an unsigned build](#opening-an-unsigned-build)); with it the download opens without extra steps. Either way the app updates itself ([Updates](#updates); it tells from its own signature at start). The release build (`desktop-release.yml`) fails on macOS when the certificate is missing (it only warns when the notarization key is missing), so a released disk image is never ad hoc signed. Without the secrets (forks, pull requests) the build stays ad hoc signed on macOS and unsigned on Windows, and is not notarized.

electron-builder 26.18.1 signs with the hardened runtime and its default entitlements (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`), notarizes the app with `@electron/notarize` (notarytool), only when `APPLE_API_KEY` (the `.p8` file's path), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` are set (all three `MACOS_NOTARY_*` secrets present), and staples it. The workflow writes the key to a private file under the runner's temp folder and removes it after. The disk image is signed (`dmg.sign`), then, when notarizing, notarized and stapled by the workflow with `notarytool` and `stapler`. The installed-package step checks that a signed app carries the `Developer ID Application` authority and a `TeamIdentifier` and that the disk image's signature verifies; `spctl` and `stapler validate` run only when notarized (`spctl` rejects an un-notarized app). The disk image is not in the update feeds (`dmg.writeUpdateInfo: false`), so stapling it changes no hash a feed carries.

| `DESKTOP_MAC_CSC_LINK`, `DESKTOP_MAC_CSC_KEY_PASSWORD` | A "Developer ID Application" certificate (Apple Developer Program) as a base64 `.p12`, and its password. |
| `DESKTOP_WIN_CSC_LINK`, `DESKTOP_WIN_CSC_KEY_PASSWORD` | A Windows code-signing certificate as a base64 `.pfx`, and its password. SmartScreen still warns until the certificate has a reputation. |
| `MACOS_NOTARY_KEY_BASE64`, `MACOS_NOTARY_KEY_ID`, `MACOS_NOTARY_ISSUER_ID` | Optional. macOS notarization with an App Store Connect API key: the `.p8` file as base64, its key ID and the issuer ID. |
