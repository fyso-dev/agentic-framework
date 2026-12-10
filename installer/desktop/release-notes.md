**Fyso desktop app**, built from commit `@COMMIT@` on @DATE@. It is replaced by every change to the app on `main`. The macOS app is signed with a Developer ID certificate; the Windows installer and the Linux packages are not signed. The installed app checks this release for a newer build: on Windows, on macOS and with the AppImage it downloads it and installs it when you restart; with the `.deb` (and a macOS app installed before it was signed) it says so and opens this page.

The app creates, starts and stops Fyso environments on this computer and brings environments from Fyso Business. How it works: [installer/desktop/README.md](https://github.com/fyso-dev/agentic-framework/blob/main/installer/desktop/README.md).

When creating an environment fails, "Que lo arregle {engine}" lets the AI engine you chose look at the error, fix what it can inside the project and write a report. The report has your home folder, user name and keys taken out, and it is published on GitHub only if you click "Publicar en GitHub".

### macOS (Apple silicon: `Fyso-*-arm64.dmg`; Intel: `Fyso-*-x64.dmg`)

Open the `.dmg` and drag Fyso to Applications. Open Fyso. The app is signed by the Developer ID of its publisher, but it is not notarized by Apple, so the first time macOS 15 or later may say it cannot verify the app. If it does:

1. Click **Done**, open **System Settings > Privacy & Security** and scroll to **Security**.
2. Click **Open Anyway** next to the message about Fyso, then **Open** (enter your login password if asked). Fyso opens normally from then on.

A copy of Fyso installed from an earlier unsigned build says it is not verified: replace it with this one.

Needs macOS 13 (Ventura) or later, as Electron 45 does, and Apple's Command Line Tools (the app says so and how to install them). The first environment builds the web login from source once; on a CI runner the whole first create took about 2.5 minutes.

### Windows (`Fyso-Setup-*-x64.exe`)

1. Run the installer. If Windows SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**. It installs for your account only, without administrator rights.
2. Your browser may warn about an uncommon download first: choose to keep the file.

Or, without the installer (x64 or Arm), paste this in any terminal: `powershell -ExecutionPolicy Bypass -c "irm https://github.com/fyso-dev/agentic-framework/releases/download/desktop-latest/install.ps1 | iex"`. It installs `Fyso-windows-x64.zip` or `Fyso-windows-arm64.zip` after checking it against `SHA256SUMS`; to update, quit Fyso and run it again.

New environments run natively on Windows 11 or later (x64). The first environment downloads the pinned tools and builds the web login. Dagu and OpenMausBot run without OS-level process sandboxing. Existing registered WSL2 environments continue to use their distribution. Environments brought from Fyso Business work on Windows too, with no window of the environment on screen.

### Linux (`Fyso-*.AppImage` or `fyso_*_amd64.deb`, x64)

Install the `.deb` (`sudo apt install ./fyso_*_amd64.deb`), or make the AppImage executable and run it. Creating an environment needs `bubblewrap socat python3 git` (`sudo apt install bubblewrap socat python3 git`); on Ubuntu 24.04 the AppImage also needs unprivileged user namespaces, which the `.deb` does not.
