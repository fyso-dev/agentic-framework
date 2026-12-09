# Fyso desktop app

One window and one tray icon over the person's Fyso environments ([ADR 0005](../../docs/adr/0005-desktop-app-electron.md), [plan](../../docs/desktop-app-plan.md)). It creates an environment with `installer/qt/runtime/install.py` (the same Dagu workflow the Qt wizard and the macOS installer run), starts and stops it with the project's own `mise run up|down`, and reads its state from the project's process-compose socket.

## Try the desktop preview (Windows)

**Windows 11 (x64 or Arm).** Open a terminal (Command Prompt, Windows PowerShell or PowerShell 7) and paste:

```
powershell -ExecutionPolicy Bypass -c "irm https://github.com/fyso-dev/agentic-framework/releases/download/preview-desktop/install.ps1 | iex"
```

Start the command with `powershell` as shown: it then works from any terminal and runs in Windows PowerShell with the right settings, whatever the terminal is. No administrator rights are needed. The script picks the build for the PC (x64 or Arm), shows an ASCII progress bar, verifies the download's SHA-256 and installs the app in `%LOCALAPPDATA%\Programs\Fyso`. Then open **Fyso Preview** from Start or the Desktop.

**Mac:** use the `.dmg` from [Download](#download). The preview also publishes `install.sh` and a macOS ZIP, but that app does not carry the installer files, so it cannot create an environment yet.

**Update.** Quit Fyso (tray icon, then Quit) and run the same command again.

**Uninstall**, keeping environments and their data:

```
powershell -ExecutionPolicy Bypass -c "& ([scriptblock]::Create((irm https://github.com/fyso-dev/agentic-framework/releases/download/preview-desktop/install.ps1))) -Uninstall"
```

**Good to know**

- Creating the first environment downloads the runtime for the PC from the same preview, about 360–390 MB, once.
- If the command still runs a previous version of the installer right after an update, add `?v=2` (any number) to the end of the URL to skip a cached copy.
- An existing installation in `%LOCALAPPDATA%\Programs\Fyso` made by another installer must be removed first.
- For another `preview-*` tag, replace `preview-desktop` in the URL and add `-Tag <tag>`.

## Download

Every change to this folder on `main` replaces the release **desktop-latest** on the repository's Releases page (`.github/workflows/desktop-release.yml`; it is never marked as the repository's latest release, which is the framework's). There is one file per system:

| System | File | The environments run |
| --- | --- | --- |
| Linux x64 | `Fyso-*.AppImage`, `fyso_*_amd64.deb` | natively, confined with bubblewrap |
| macOS Apple silicon | `Fyso-*-arm64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| macOS Intel | `Fyso-*-x64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| Windows x64 | `Fyso-Setup-*-x64.exe` | natively on Windows 11 |

The macOS app and disk image are signed with a Developer ID certificate and notarized by Apple (see [Signing](#signing)); the Windows installer and the Linux packages are not signed.

Each build also stays in a permanent release **desktop-v\<version>** (for example `desktop-v0.1.11`) with the same packages and no update feeds: `desktop-latest` loses its files at the next build, and package managers need an address that never changes (D106).

Apps installed before the rename (D110) read `desktop-preview`. Until they have updated once, the publish script (`scripts/publish-release.sh`) also replaces `desktop-preview` with the same files, a migration mirror to remove later.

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

## What each system needs

- **Linux:** `python3 git`. Environments run unconfined by default (D103); with confinement turned on (`src/create/confinement.ts`) also `bubblewrap socat` and unprivileged user namespaces (stock Ubuntu 24.04 restricts them; the `.deb` brings its own AppArmor permission for the app, and creating an environment needs `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). The app checks before creating anything and says what is missing.
- **macOS:** Apple's Command Line Tools, which bring git and Python 3. The app checks for them and, when they are missing, offers a button that opens Apple's installer (`xcode-select --install`); after it finishes, "Ya terminó" checks again and the create goes on. Apple's dialog is not driven on CI: only the command is unit-tested. The first environment downloads the pinned macOS Tinyauth binary. The macOS menu bar app can supply its universal bundle.
- **Windows:** The [native runtime](../../docs/windows-native.md) installs the pinned tools and downloads the matching Tinyauth release binary on first use. New projects live on a Windows drive and use per-project loopback services. Dagu and OpenMausBot run without OS-level process sandboxing. Existing registered WSL2 environments continue to use their distribution. Fyso Business environments work there too (D101): the app installs fyso-ext-biz with the framework's Node glue and reads its access over authenticated loopback, and nothing of an environment shows a window. They need fyso-ext-biz v0.8.8 or later.

## Panel password

Nobody has to type one. Each new environment gets the user `admin` and a generated password in the shape `kfmt-pwze-rqsu-7dnx`, which the project keeps encrypted (D64). A local environment's form also offers "Prefiero elegir mi contraseña": ticked, it shows a password field with install.py's rule (12 to 72 bytes, one line), and the typed password goes to install.py the same way, on stdin only. The Fyso Business form has no such choice. "Copiar contraseña" on its card, on the done screen and in its tray submenu reads it back with the project's `mise run web-auth:password` (through the native mise wrapper on Windows, inside the distribution for a registered WSL2 environment) and puts it in the clipboard; the window never shows it and the app never logs it (D99). The main process clears the clipboard 30 seconds later if it still holds that password (also with the window hidden, and at once when the app quits); something copied afterwards stays. It works for environments created with a typed password too; one created before D64 has none stored, and the card says how to set a new one.

A Fyso Business environment whose panel signs in with Fyso Business has no "Copiar contraseña" (card, tray, done screen): the local password is then only an emergency key. The app decides it from the project's files, not from where the environment came from: fyso-ext-biz's provider fragment (`extensions/biz/tinyauth.providers.yaml`) is there and `project/auth/tinyauth.yaml` sets `oauth.autoRedirect: fyso-biz`. The extension's connection hook sets the redirect only once its sign-in client is stored; a project that chose another redirect keeps its password form; removing the extension drops the fragment. An environment brought with fyso-ext-biz v0.8.6 has neither, and keeps the button. `driver/sign-in.ts` checks the card and the tray against fixture folders.

## Panel inside the app

"Abrir panel" (card, done screen, tray) opens the environment's panel in the app's own window, already signed in (D102, D104): the panel covers the list of environments, the window grows to fit it, and "Todos los entornos" in the panel's project menu brings the list back (the panel stays loaded, so it returns at once). Asking for the list or the create form from the tray does the same. One persistent cookie session serves every panel (`persist:panels`). Each environment has its own domain (`<slug>-<port>.localhost`), so their login cookies stay apart. Before loading, the app asks the panel whether the session is signed in. If not, it reads the project's password as "Copiar contraseña" does (D64, D99) and signs in through the web login's own API (Tinyauth's `POST /api/user/login`, the same session a browser gets). The password stays in memory and is never logged. Without a stored password (a shared login, an environment from before D64) or with a refused one, the window shows the web login.

In that window the project name in the panel's top bar is a menu: the app's environments (the current one checked, stopped ones marked) and "Crear entorno nuevo", which brings the app window to its create screen. Choosing another environment signs in and loads its panel in the same window; a stopped one is started first. The page gets no Node: its preload (`src/preload/panel-preload.cjs`) exposes only `window.fysoDesktop.environments()`, `open(id)` and `create()`, and the main process answers them only for the panel window while it shows the current environment's site. Links and navigations outside that site open in the browser. The gateway listens on 127.0.0.1 only, and Chromium resolved `*.localhost` to `::1` without falling back (`ERR_CONNECTION_REFUSED`), so the app maps `*.localhost` to 127.0.0.1 (`host-resolver-rules`). Code: `src/environments/panel-sign-in.ts`, `src/main/panel-windows.ts`, the panel's `src/lib/desktopHost.ts`.

An environment with Fyso Business-managed access also needs the Biz extension's panel session, opened by signing in to Fyso Business (D104). The app's window has no Biz session; the person's browser has it, with their SSO. When the app creates the environment, the same browser tab authorizes the environment's connection and, right after (the loopback answers the first callback with a redirect to the second authorization), the person's panel session: two grants, since Biz rotates refresh tokens and each has one owner. The app leaves the second one in the project (`.data/ext/biz/panel-grant.json`), and the first "Abrir panel" claims it (`POST /api/ext/biz/profile/handoff/claim`, fyso-ext-biz v0.8.10): no browser at all. If the person closes the tab at the second authorization, the create goes on and the panel uses the browser handoff below. Otherwise (an environment created before, or the claim gone), after the web login (signed in with the local password, the emergency key fyso-ext-biz keeps), the window asks the extension for the sign-in address with a loopback redirect (`POST /api/ext/biz/profile/handoff?redirect_uri=http://127.0.0.1:<port>/callback`, RFC 8252) and the app opens it in the browser. Biz signs the person in there (skipped with a live Biz session) and sends the code to the app's one-shot listener; the window then requests the extension's own callback with it, holding the binding cookie the handoff gave it, and loads the panel. The extension keeps the PKCE verifier and does every check it does for a browser; the app only carries the code and never sees a token. The session lasts as the extension's does (30 days, while Biz renews it), so later opens skip the browser. The authorization address must be on the environment's Biz origin. An extension older than the handoff (before fyso-ext-biz v0.8.9) answers 404 and the window shows the extension's own sign-in page, as before. Code: `src/environments/panel-biz-session.ts`.

## Let the engine fix it

When creating an environment fails, the window offers "Que lo arregle {engine}" for the AI engine chosen for it, if that engine is installed and signed in on this computer (D109). The engine runs headless (`src/create/fix.ts`): it reads a `context.md` with the install log, the failed step and the doctor checks, fixes what it can inside the project folder only (or, when the install created no folder, only diagnoses), and writes `report.md`. `framework/` is never edited: a framework bug goes in the report as a proposed patch. Its lines show in the window and "Detener" stops it and the tools it started. The app redacts the report (`src/create/report.ts`: home folder to `~`, user name, tokens and secret environment values) before showing it. Nothing leaves the computer until the person clicks "Publicar en GitHub" (`gh issue create`, label `installer`), or "Abrir en GitHub" (the prefilled form, when gh is missing or signed out) or "Copiar informe". The project panel offers the same on a failed Setup step through `framework/scripts/setup-fix.cjs`, a port of these two files: change both together.

## Claude Code on every environment

Before the create form (local and Fyso Business) the window asks for the AI engine and says whether each one is connected on this computer (D100). Environments run unconfined by default (D103): they use the person's own login however it is kept, so a signed-in Claude Code is connected and "Conectar Claude" is not offered. The rest of this section applies when confinement is turned on (`src/create/confinement.ts`). A confined environment reaches an engine's login only through its credential file, linked into its sandbox; Claude Code on macOS keeps its login in the Keychain, so there it shows "Tenés la sesión iniciada en esta Mac, pero tus entornos no pueden usarla" and offers **Conectar Claude**. That runs `claude setup-token` inside a pseudo-terminal (`script`), which opens the browser; when the person accepts, the app reads the one-year token, writes `CLAUDE_CODE_OAUTH_TOKEN` into every registered environment's `secrets.enc.yaml` with the project's own sops (and commits that file), and restarts the running ones. If the browser shows a code, a field takes it; "Prefiero hacerlo en una terminal" takes a token made with `claude setup-token` by hand. With no environment yet, the token waits in memory for the next create. New environments get it at create time. An environment card says "Claude no está conectado en este entorno" (with the same button) when its bots use Claude and nothing reaches them, and asks for the panel's Update when its framework is older than D100. Not on native Windows (no sandbox: the person's own login reaches the environments) nor for WSL2 environments. A wrong or expired token is not detected before a bot uses it.

## Development

```sh
mise trust installer/desktop
mise -C installer/desktop run test      # unit tests and the type check
mise -C installer/desktop run package   # this system's packages into .data/dist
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

The macOS app and disk image released from `main` are signed with a Developer ID certificate (D110). Notarization is optional and off until the `MACOS_NOTARY_*` secrets exist: without it Gatekeeper still blocks the first open of a download (see [Opening an unsigned build](#opening-an-unsigned-build)); with it the download opens without extra steps. Either way the app updates itself ([Updates](#updates); it tells from its own signature at start). The release build (`desktop-release.yml`) fails on macOS when the certificate is missing (it only warns when the notarization key is missing), so a released disk image is never ad hoc signed. Without the secrets (forks, pull requests) the build stays ad hoc signed on macOS and unsigned on Windows, and is not notarized.

electron-builder 26.18.1 signs with the hardened runtime and its default entitlements (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`), notarizes the app with `@electron/notarize` (notarytool), only when `APPLE_API_KEY` (the `.p8` file's path), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` are set (all three `MACOS_NOTARY_*` secrets present), and staples it. The workflow writes the key to a private file under the runner's temp folder and removes it after. The disk image is signed (`dmg.sign`), then, when notarizing, notarized and stapled by the workflow with `notarytool` and `stapler`. The installed-package step checks that a signed app carries the `Developer ID Application` authority and a `TeamIdentifier` and that the disk image's signature verifies; `spctl` and `stapler validate` run only when notarized (`spctl` rejects an un-notarized app). The disk image is not in the update feeds (`dmg.writeUpdateInfo: false`), so stapling it changes no hash a feed carries.

| `DESKTOP_MAC_CSC_LINK`, `DESKTOP_MAC_CSC_KEY_PASSWORD` | A "Developer ID Application" certificate (Apple Developer Program) as a base64 `.p12`, and its password. |
| `DESKTOP_WIN_CSC_LINK`, `DESKTOP_WIN_CSC_KEY_PASSWORD` | A Windows code-signing certificate as a base64 `.pfx`, and its password. SmartScreen still warns until the certificate has a reputation. |
| `MACOS_NOTARY_KEY_BASE64`, `MACOS_NOTARY_KEY_ID`, `MACOS_NOTARY_ISSUER_ID` | Optional. macOS notarization with an App Store Connect API key: the `.p8` file as base64, its key ID and the issuer ID. |
