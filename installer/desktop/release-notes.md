**Preview build** of the Fyso desktop app, built from commit `@COMMIT@` on @DATE@. It is replaced by every change to the app on `main`. It is not signed with a certificate and does not update itself: download it again for a newer build.

The app creates, starts and stops Fyso environments on this computer and brings environments from Fyso Business. How it works: [installer/desktop/README.md](https://github.com/fyso-dev/agentic-framework/blob/main/installer/desktop/README.md).

### macOS (Apple silicon: `Fyso-*-arm64.dmg`; Intel: `Fyso-*-x64.dmg`)

1. Open the `.dmg` and drag Fyso to Applications. Open Fyso.
2. macOS says it cannot verify the app. Click **Done**.
3. Open **System Settings > Privacy & Security**, scroll to **Security**, and click **Open Anyway** next to the message about Fyso. The button stays there for about an hour after step 2.
4. Click **Open**, and enter your login password if asked. Later launches open normally.

If macOS says instead that Fyso "is damaged and can't be opened", run `xattr -dr com.apple.quarantine /Applications/Fyso.app` in Terminal and open it again.

Needs macOS 13 (Ventura) or later, as Electron 45 does, and Apple's Command Line Tools (the app says so and how to install them). The first environment builds the web login from source once; on a CI runner the whole first create took about 2.5 minutes.

### Windows (`Fyso-Setup-*-x64.exe`)

1. Run the installer. If Windows SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**. It installs for your account only, without administrator rights.
2. Your browser may warn about an uncommon download first: choose to keep the file.

Environments run on Windows itself: needs Windows 11 (x64), about 10 GB free and an internet connection, nothing else to install. The first environment takes about ten minutes (Fyso downloads its tools and builds the panel's sign-in). On Windows, agents run without the isolation they have on Linux and macOS. You can also bring an environment from Fyso Business, install and update extensions from the panel and run their scheduled tasks, as on Linux and macOS. No console window stays open while an environment runs. Environments created by an earlier version inside WSL2 keep working.

### Linux (`Fyso-*.AppImage` or `fyso_*_amd64.deb`, x64)

Install the `.deb` (`sudo apt install ./fyso_*_amd64.deb`), or make the AppImage executable and run it. Creating an environment needs `bubblewrap socat python3 git` (`sudo apt install bubblewrap socat python3 git`); on Ubuntu 24.04 the AppImage also needs unprivileged user namespaces, which the `.deb` does not.
