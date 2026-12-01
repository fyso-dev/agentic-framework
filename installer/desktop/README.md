# Fyso desktop app

One window and one tray icon over the person's Fyso environments ([ADR 0005](../../docs/adr/0005-desktop-app-electron.md), [plan](../../docs/desktop-app-plan.md)). It creates an environment with `installer/qt/runtime/install.py` (the same Dagu workflow the Qt wizard and the macOS installer run), starts and stops it with the project's own `mise run up|down`, and reads its state from the project's process-compose socket.

## Download

Every change to this folder on `main` replaces the prerelease **desktop-preview** on the repository's Releases page (`.github/workflows/desktop-release.yml`). There is one file per system:

| System | File | The environments run |
| --- | --- | --- |
| Linux x64 | `Fyso-*.AppImage`, `fyso_*_amd64.deb` | natively, confined with bubblewrap |
| macOS Apple silicon | `Fyso-*-arm64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| macOS Intel | `Fyso-*-x64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| Windows x64 | `Fyso-Setup-*-x64.exe` | on Windows itself (earlier ones inside WSL2) |

The builds are not signed with a certificate and do not update themselves.

### Opening an unsigned build

**macOS** (13 Ventura or later). Apple's steps for an app it cannot verify ([Apple Support](https://support.apple.com/en-us/102445)):

1. Open the `.dmg`, drag Fyso to Applications and open it. macOS says it cannot verify the app: click **Done**.
2. Open **System Settings > Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the message about Fyso. The button is there for about an hour after the first attempt.
3. Click **Open** and enter your login password if asked. Fyso is then an exception, and opens normally from now on.

Since macOS 15, Control-click > Open no longer skips this. The browser marks the download with the quarantine attribute, which is what makes macOS ask. The macOS builds are signed ad hoc (no certificate), which an Apple silicon Mac needs to run them at all. If macOS instead says the app "is damaged and can't be opened", the step above is not offered; removing the quarantine attribute in Terminal opens it (`xattr -dr com.apple.quarantine /Applications/Fyso.app`). Neither dialog has been seen on a person's Mac yet: CI builds are never quarantined.

**Windows** (11, x64). If SmartScreen shows "Windows protected your PC" when you run the installer, click **More info**, then **Run anyway**. The installer puts Fyso in your account only (`%LOCALAPPDATA%\Programs`) and needs no administrator rights.

## What each system needs

- **Linux:** `bubblewrap socat python3 git`, and unprivileged user namespaces (stock Ubuntu 24.04 restricts them; the `.deb` brings its own AppArmor permission for the app, and creating an environment needs `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). The app checks before creating anything and says what is missing.
- **macOS:** Apple's Command Line Tools (`xcode-select --install`), which bring git and Python 3. The app checks for them. The first environment on a Mac builds the web login (Tinyauth) from its pinned source once (the macOS menu bar app bundles a prebuilt copy instead); on a CI runner the whole first create took about 2.5 minutes.
- **Windows:** Windows 11, about 10 GB free and an internet connection; nothing to install by hand (D99). The app runs the [native Windows runtime](../../docs/windows-native.md) scripts it ships (`resources\windows`), hidden, and the project's own `mise run up|down|doctor`. New environments go to `%USERPROFILE%\Fyso`. The first create downloads portable Git and mise and builds the web login, so it is slow; later ones reuse them. Agents run without the OS sandbox they have on Linux and macOS. Fyso Business environments are brought as on Linux and macOS (they need fyso-ext-biz's release after v0.8.6), and extensions are installed and updated from the panel, with their scheduled workflows, as there. No console window shows while an environment runs. Environments an earlier version created inside WSL2 keep running there.

## Development

```sh
mise trust installer/desktop
mise -C installer/desktop run test      # unit tests and the type check
mise -C installer/desktop run package   # this system's packages into .data/dist
mise -C installer/desktop run app       # run from source (set FYSO_HOME and XDG_STATE_HOME)
```

`.github/workflows/desktop.yml` runs on every pull request that touches the app: unit tests, type check, packages and a smoke run of each installed package (`driver/smoke.ts`) on Ubuntu 24.04, macOS 15 (arm64 and Intel) and Windows Server 2025, plus a dry run of the release publication. A pull request labelled `desktop-live-create` (or a manual run) also creates a local environment from the installed app on macOS (`driver/live-create.ts`) and natively on Windows (`driver/live-create-windows.ts`: the signed-in panel, then Stop, Start and Stop from the list). The same label brings an environment from Fyso Business on the Linux runner and natively on the Windows runner (`driver/live-biz.ts`), against a fake Fyso Business (`driver/fake-biz.ts`: OAuth with automatic approval, the MCP tools the app and the extension call, one department team), with fyso-ext-biz checked out at the commit `FYSO_EXT_BIZ_TEST_REF` names: the grant in the project, the access the list shows, the delivered team, the panel's Fyso Business sign-in, then the extension updated through the panel's own requests (`fyso-ext-install`, to a new commit of the checkout), its scheduled workflows run once through Dagu, the panel's setup check and the extension's check, Stop and Start. On Windows both drivers also enumerate every visible top-level window every few seconds (`driver/windows-watch.ts`) and fail if one of the environment's shows. A runner has no engine signed in, so the driver writes a placeholder Pi sign-in there (`FYSO_LIVE_PLACEHOLDER_ENGINE=1`, never on a person's machine).

## Signing

Nothing is signed with a certificate today. The workflows are ready for it: when these repository secrets exist, electron-builder uses them, and when they do not, the build stays unsigned (macOS: ad hoc).

| Secret | What |
| --- | --- |
| `DESKTOP_MAC_CSC_LINK`, `DESKTOP_MAC_CSC_KEY_PASSWORD` | A "Developer ID Application" certificate (Apple Developer Program) as a base64 `.p12`, and its password. |
| `DESKTOP_WIN_CSC_LINK`, `DESKTOP_WIN_CSC_KEY_PASSWORD` | A Windows code-signing certificate as a base64 `.pfx`, and its password. SmartScreen still warns until the certificate has a reputation. |
| `DESKTOP_APPLE_ID`, `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD`, `DESKTOP_APPLE_TEAM_ID` | macOS notarization, so Gatekeeper opens the app without the steps above. |
