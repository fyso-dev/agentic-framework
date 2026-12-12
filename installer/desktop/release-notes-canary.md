**Canary build** of the Fyso desktop app, built from commit `@COMMIT@` on @DATE@. It is the integration channel for work in progress and is replaced by every canary build. It installs next to the stable app as **Fyso Canary**, with its own data folder and its own environments: nothing it does touches the stable app or its environments. The macOS app is signed with the same Developer ID certificate as the stable app (the Windows installer and the Linux packages are not signed). The installed app checks this release for a newer canary build, the same way the stable app checks `desktop-latest`.

Environments it creates use the framework template at commit `@COMMIT@`, the runtime of the `fyso-runtime-canary` release and, when they come from Fyso Business, the extension's `canary` branch. How the channel works: [installer/desktop/README.md](https://github.com/fyso-dev/agentic-framework/blob/main/installer/desktop/README.md#canary-channel).

### macOS (Apple silicon: `Fyso-Canary-*-arm64.dmg`; Intel: `Fyso-Canary-*-x64.dmg`)

Open the `.dmg` and drag Fyso Canary to Applications, then allow it as for the stable app (**System Settings > Privacy & Security > Open Anyway**). If macOS says it "is damaged and can't be opened", run `xattr -dr com.apple.quarantine /Applications/fyso-canary.app` in Terminal and open it again.

### Windows (`Fyso-Canary-Setup-*-x64.exe`)

Run the installer; it installs for your account only, next to the stable app. If SmartScreen warns, click **More info**, then **Run anyway**.

### Linux (`Fyso-Canary-*.AppImage` or `fyso-canary_*_amd64.deb`, x64)

Install the `.deb` (`sudo apt install ./fyso-canary_*_amd64.deb`), or make the AppImage executable and run it. It needs the same packages as the stable app.
