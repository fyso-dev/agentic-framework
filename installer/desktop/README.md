# Fyso desktop app

One window and one tray icon over the person's Fyso environments ([ADR 0005](../../docs/adr/0005-desktop-app-electron.md), [plan](../../docs/desktop-app-plan.md)). It creates an environment with `installer/qt/runtime/install.py` (the same Dagu workflow the Qt wizard and the macOS installer run), starts and stops it with the project's own `mise run up|down`, and reads its state from the project's process-compose socket.

## Download

Every change to this folder on `main` replaces the prerelease **desktop-preview** on the repository's Releases page (`.github/workflows/desktop-release.yml`). There is one file per system:

| System | File | The environments run |
| --- | --- | --- |
| Linux x64 | `Fyso-*.AppImage`, `fyso_*_amd64.deb` | natively, confined with bubblewrap |
| macOS Apple silicon | `Fyso-*-arm64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| macOS Intel | `Fyso-*-x64.dmg` (`.zip` too) | natively, confined with Seatbelt |
| Windows x64 | `Fyso-Setup-*-x64.exe` | natively on Windows 11 |

The builds are not signed with a certificate and do not update themselves.

### Opening an unsigned build

**macOS** (13 Ventura or later). Apple's steps for an app it cannot verify ([Apple Support](https://support.apple.com/en-us/102445)):

1. Open the `.dmg`, drag Fyso to Applications and open it. macOS says it cannot verify the app: click **Done**.
2. Open **System Settings > Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the message about Fyso. The button is there for about an hour after the first attempt.
3. Click **Open** and enter your login password if asked. Fyso is then an exception, and opens normally from now on.

Since macOS 15, Control-click > Open no longer skips this. The browser marks the download with the quarantine attribute, which is what makes macOS ask. The macOS builds are signed ad hoc (no certificate), which an Apple silicon Mac needs to run them at all. If macOS instead says the app "is damaged and can't be opened", the step above is not offered; removing the quarantine attribute in Terminal opens it (`xattr -dr com.apple.quarantine /Applications/Fyso.app`). Neither dialog has been seen on a person's Mac yet: CI builds are never quarantined.

**Windows** (11 or later, x64). If SmartScreen shows "Windows protected your PC" when you run the installer, click **More info**, then **Run anyway**. The installer puts Fyso in your account only (`%LOCALAPPDATA%\Programs`) and needs no administrator rights.

## What each system needs

- **Linux:** `bubblewrap socat python3 git`, and unprivileged user namespaces (stock Ubuntu 24.04 restricts them; the `.deb` brings its own AppArmor permission for the app, and creating an environment needs `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`). The app checks before creating anything and says what is missing.
- **macOS:** Apple's Command Line Tools (`xcode-select --install`), which bring git and Python 3. The app checks for them. The first environment on a Mac builds the web login (Tinyauth) from its pinned source once (the macOS menu bar app bundles a prebuilt copy instead); on a CI runner the whole first create took about 2.5 minutes.
- **Windows:** The [native runtime](../../docs/windows-native.md) installs the pinned tools and builds Tinyauth on first use. New projects live on a Windows drive and use per-project loopback services. Dagu and OpenMausBot run without OS-level process sandboxing. Existing registered WSL2 environments continue to use their distribution.

## Development

```sh
mise trust installer/desktop
mise -C installer/desktop run test      # unit tests and the type check
mise -C installer/desktop run package   # this system's packages into .data/dist
mise -C installer/desktop run app       # run from source (set FYSO_HOME and XDG_STATE_HOME)
```

`.github/workflows/desktop.yml` runs unit tests, type checking, packaging, an installed smoke test and a publication dry run. The `desktop-live-create` pull request label or a manual run adds the packaged create and lifecycle check on macOS and native Windows. A push that rebuilds the preview also runs this check on Windows before publication.

## Signing

Nothing is signed with a certificate today. The workflows are ready for it: when these repository secrets exist, electron-builder uses them, and when they do not, the build stays unsigned (macOS: ad hoc).

| Secret | What |
| --- | --- |
| `DESKTOP_MAC_CSC_LINK`, `DESKTOP_MAC_CSC_KEY_PASSWORD` | A "Developer ID Application" certificate (Apple Developer Program) as a base64 `.p12`, and its password. |
| `DESKTOP_WIN_CSC_LINK`, `DESKTOP_WIN_CSC_KEY_PASSWORD` | A Windows code-signing certificate as a base64 `.pfx`, and its password. SmartScreen still warns until the certificate has a reputation. |
| `DESKTOP_APPLE_ID`, `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD`, `DESKTOP_APPLE_TEAM_ID` | macOS notarization, so Gatekeeper opens the app without the steps above. |
