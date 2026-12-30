# ADR 0005 — One Electron desktop app for every OS (D98)

Date: 2026-11-26 · Status: proposed (not merged) · Supersedes the Electron rejection in [ADR 0003](0003-menu-bar-app.md) and, once accepted per OS, the Swift menu bar app (D85, D86) and the Qt wizard (D38)

## Context

The goal is one download that works the same on Linux, macOS and Windows. On first run the person chooses between creating a local environment and bringing one from Fyso Business. Every environment stays available, and the person switches between them or adds one from a tray icon.

Today there are three unrelated pieces:

- **macOS:** a native Swift menu bar app and `fyso` CLI (ADR 0003). The local or Biz choice is fixed at build time as two editions. No release was ever published.
- **Linux:** a Qt Installer Framework wizard that creates one environment and exits. No app, no switching, no Biz sign-in.
- **Windows:** the same wizard over WSL2, never built or run on a Windows host.

Each keeps its own registry format. On Linux nothing but the one-shot wizard exists.

ADR 0003 rejected Electron as "heavier than the native API it wraps". That held for one OS. For three, the choice is between three native codebases and one shared one.

## Options considered

| Option | Codebases | Linux and Windows app | Verdict |
|---|---|---|---|
| Extend Swift, and grow the Qt wizard into an app | 2, in Swift and Qt/QML | new code in a second stack | Rejected: every feature is written twice, and the two already diverged |
| Tauri | 1, plus Rust | yes | Not chosen: tray support on Linux is thinner, and the team's glue code is Node and Python |
| **Electron** | 1, in the same JavaScript the panel uses | yes | **Chosen** |

## Decision

Build one Electron app under `installer/desktop/`. It is a window, a tray icon and an orchestrator. It reuses what exists:

- **Creating an environment** stays in the shared Dagu install workflow, driven by `install.py` over stdin.
- **Fyso Business** stays in `fyso-ext-biz`: the app signs in, reads the person's organization and departments and installs the extension bound to that organization.
- **Running an environment** stays `mise run up` and `down`.

The app owns only what nothing else has: the first-run choice, one environment registry for every OS, and switching.

**One OAuth client per environment.** Each environment registers its own client, so its connection is independent of every other environment's: it renews and is revoked on its own. The cost is one consent click per environment.

**Windows runs each environment inside WSL2** (2026-11-30), as the Qt wizard does. The app calls `wsl.exe --exec` itself for `install.py` and `mise`, with the install request on stdin, instead of `windows.ps1 -Mode Install`, which reads the request (password included) from a file on disk; `windows.ps1 -Mode Check` stays the WSL2 check. Its state comes from inside the distribution: one `wsl.exe` call per poll asks the stacks' sockets, after `wsl.exe --list --running`, so the app never starts a stopped WSL. One module holds this boundary (`installer/desktop/src/environments/wsl.ts`); the design is in the [plan](../desktop-app-plan.md#f6a-design-macos-and-windows).

### Fyso Business and extensions on native Windows (D101)

2026-12-01, proposed. Main creates, starts and stops Windows environments natively (#135: `Install-FysoNativeDesktop.ps1`, `Invoke-FysoNativeMise.ps1`, the supervisor's loopback status), from the same template source and ref as every other system (`FYSO_SOURCE`, `FYSO_REF`, `main` by default). D101 adds what a Fyso Business environment needs there, keeping that path:

- **Install and hooks:** the app installs fyso-ext-biz with `node framework/scripts/ext.cjs apply add biz` on Windows (`ext.sh` elsewhere, which hands over to the same file) and runs the connection step as `connect-extensions.cjs`. The list reads the extension's `/access` on its authenticated loopback (`.data/windows-supervisor/endpoints.json`).
- **Framework glue in Node** for every system (`ext.cjs`, `panel-actions.cjs`, `snapshot.cjs`…), not PowerShell twins: Linux and macOS run the same code, and the `.sh` files stay as hand-overs.
- **Extension transport:** each extension process gets a private loopback port and token on Windows; the gateway adds the token (`framework/caddy/ext-tcp.caddy`). Linux and macOS keep the Unix socket (`ext-unix.caddy`, the same Caddy JSON as before).
- **No visible window:** the supervisor starts in a hidden console its programs inherit (#140, `pc-windows.ps1`), and the app reads native `mise` output through pipes ([why](../windows-native.md#no-console-windows)).

This is custom code beyond the panel and glue scripts, which is why it is recorded here. The 100 to 150 MB runtime that ADR 0003 objected to is accepted as the price of one codebase.

### Notifications (D126)

2026-12-28. The app outlives its window in the tray, so it is where a person can learn what reached them in Fyso Business with nothing open. It asks each running environment's extension, as it does for `/access`; it holds no Fyso Business token and never asks Fyso Business itself. [How it works](../../installer/desktop/README.md#notifications).

## Evidence

A throwaway prototype ran on Ubuntu 24.04 against a local Fyso Business (2026-11-26). Details: [desktop-app-plan.md](../desktop-app-plan.md#f0-prototype-and-decision-record) and `artifacts/delivery-evidence/desktop-app/`.

- Electron created a working local environment through the unchanged `install.py`; doctor passed.
- Electron signed in to Biz, created an environment bound to it, and the Biz team, people and permissions arrived; doctor passed.
- Two environments brought one after the other kept working through interleaved token rotations, each with its own client.

## Consequences

- The Swift app and Qt wizard keep working until the Electron app is accepted on the OS they serve. Then they are deleted; the install workflow and its runtime adapters stay.
- The `fyso` CLI goes away with the Swift app unless a later decision keeps it.
- Electron and its builder are pinned like every other tool.
- The framework needs work the prototype exposed, listed in the plan: an installer preflight and structured result, cleanup on cancel, and fixes in `fyso-ext-biz`.

## Not verified

- macOS and Windows on a person's machine: CI builds, installs and opens the app on both, but no Mac or PC has run a downloaded copy. Signing and notarization: no certificates exist.
- Production fyso.biz.
