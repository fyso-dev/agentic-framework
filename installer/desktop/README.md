# Fyso desktop app

One window and one tray icon over the person's Fyso environments ([ADR 0005](../../docs/adr/0005-desktop-app-electron.md), [plan](../../docs/desktop-app-plan.md)). It creates an environment with `installer/qt/runtime/install.py` (the same Dagu workflow the Qt wizard and the macOS installer run), starts and stops it with the project's own `mise run up|down`, and reads its state from the project's process-compose socket.

## Download

Every change to this folder on `main` replaces the prerelease **desktop-preview** on the repository's Releases page (`.github/workflows/desktop-release.yml`). There is one file per system:

| System | File | The environments run |
| --- | --- | --- |
| Linux x64 | `Fyso-*.AppImage`, `fyso_*_amd64.deb` | natively, confined with bubblewrap |
| macOS Apple silicon | `Fyso-*-arm64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| macOS Intel | `Fyso-*-x64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| Windows x64 | `Fyso-Setup-*-x64.exe` | inside WSL2 |

The builds are not signed with a certificate and do not update themselves.

### Opening an unsigned build

**macOS** (13 Ventura or later). Apple's steps for an app it cannot verify ([Apple Support](https://support.apple.com/en-us/102445)):

1. Open the `.dmg`, drag Fyso to Applications and open it. macOS says it cannot verify the app: click **Done**.
2. Open **System Settings > Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the message about Fyso. The button is there for about an hour after the first attempt.
3. Click **Open** and enter your login password if asked. Fyso is then an exception, and opens normally from now on.

Since macOS 15, Control-click > Open no longer skips this. The browser marks the download with the quarantine attribute, which is what makes macOS ask. The macOS builds are signed ad hoc (no certificate), which an Apple silicon Mac needs to run them at all. If macOS instead says the app "is damaged and can't be opened", the step above is not offered; removing the quarantine attribute in Terminal opens it (`xattr -dr com.apple.quarantine /Applications/Fyso.app`). Neither dialog has been seen on a person's Mac yet: CI builds are never quarantined.

**Windows** (10 or 11, x64). If SmartScreen shows "Windows protected your PC" when you run the installer, click **More info**, then **Run anyway**. The installer puts Fyso in your account only (`%LOCALAPPDATA%\Programs`) and needs no administrator rights.

## What each system needs

- **Linux:** `bubblewrap socat python3 git`, and unprivileged user namespaces (stock Ubuntu 24.04 restricts them; the `.deb` brings its own AppArmor permission for the app, and creating an environment needs `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). The app checks before creating anything and says what is missing.
- **macOS:** Apple's Command Line Tools, which bring git and Python 3. The app checks for them and, when they are missing, offers a button that opens Apple's installer (`xcode-select --install`); after it finishes, "Ya terminó" checks again and the create goes on. Apple's dialog is not driven on CI: only the command is unit-tested. The first environment on a Mac builds the web login (Tinyauth) from its pinned source once (the macOS menu bar app bundles a prebuilt copy instead); on a CI runner the whole first create took about 2.5 minutes.
- **Windows:** WSL2 with an Ubuntu distribution named `Ubuntu` that has a non-root user and Python 3 (`wsl --install -d Ubuntu`, restart, open Ubuntu once, then `sudo apt install python3 git curl rsync lsof bubblewrap socat` in it). The app checks this with `installer/qt/runtime/windows.ps1 -Mode Check`, as the Qt wizard does. Environments live inside the distribution (default `~/Fyso`); the app reaches their files through `\\wsl.localhost\Ubuntu\…`, and the panel opens at its `*.localhost` address through WSL's localhost forwarding.

## Panel password

Nobody has to type one. Each new environment gets the user `admin` and a generated password in the shape `kfmt-pwze-rqsu-7dnx`, which the project keeps encrypted (D64). A local environment's form also offers "Prefiero elegir mi contraseña": ticked, it shows a password field with install.py's rule (12 to 72 bytes, one line), and the typed password goes to install.py the same way, on stdin only. The Fyso Business form has no such choice. "Copiar contraseña" on its card, on the done screen and in its tray submenu reads it back with the project's `mise run web-auth:password` (inside WSL on Windows) and puts it in the clipboard; the window never shows it and the app never logs it (D99). The main process clears the clipboard 30 seconds later if it still holds that password (also with the window hidden, and at once when the app quits); something copied afterwards stays. It works for environments created with a typed password too; one created before D64 has none stored, and the card says how to set a new one.

A Fyso Business environment whose panel signs in with Fyso Business has no "Copiar contraseña" (card, tray, done screen): the local password is then only an emergency key. The app decides it from the project's files, not from where the environment came from: fyso-ext-biz's provider fragment (`extensions/biz/tinyauth.providers.yaml`) is there and `project/auth/tinyauth.yaml` sets `oauth.autoRedirect: fyso-biz`. The extension's connection hook sets the redirect only once its sign-in client is stored; a project that chose another redirect keeps its password form; removing the extension drops the fragment. An environment brought with fyso-ext-biz v0.8.6 has neither, and keeps the button. `driver/sign-in.ts` checks the card and the tray against fixture folders.

## Development

```sh
mise trust installer/desktop
mise -C installer/desktop run test      # unit tests and the type check
mise -C installer/desktop run package   # this system's packages into .data/dist
mise -C installer/desktop run app       # run from source (set FYSO_HOME and XDG_STATE_HOME)
```

`.github/workflows/desktop.yml` runs on every pull request that touches the app: unit tests, type check, packages and a smoke run of each installed package (`driver/smoke.ts`) on Ubuntu 24.04, macOS 15 (arm64 and Intel) and Windows Server 2025, plus a dry run of the release publication. A pull request labelled `desktop-live-create` (or a manual run) also creates a local environment from the installed app on macOS and, inside WSL2, on Windows, then starts it from the list, signs in to its panel with the password "Copiar contraseña" copied, and stops it (`driver/live-create.ts`). `driver/return.ts` checks locally that a Dock click or a second launch during a Fyso Business sign-in keeps the sign-in on screen and that the browser coming back brings the window to the front on the organization (against `test/biz/fake-biz.ts`).

## Signing

Nothing is signed with a certificate today. The workflows are ready for it: when these repository secrets exist, electron-builder uses them, and when they do not, the build stays unsigned (macOS: ad hoc).

| Secret | What |
| --- | --- |
| `DESKTOP_MAC_CSC_LINK`, `DESKTOP_MAC_CSC_KEY_PASSWORD` | A "Developer ID Application" certificate (Apple Developer Program) as a base64 `.p12`, and its password. |
| `DESKTOP_WIN_CSC_LINK`, `DESKTOP_WIN_CSC_KEY_PASSWORD` | A Windows code-signing certificate as a base64 `.pfx`, and its password. SmartScreen still warns until the certificate has a reputation. |
| `DESKTOP_APPLE_ID`, `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD`, `DESKTOP_APPLE_TEAM_ID` | macOS notarization, so Gatekeeper opens the app without the steps above. |
