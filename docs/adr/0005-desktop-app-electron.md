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

### Windows runs new environments natively (D99)

2026-11-30, proposed, supersedes the WSL2 paragraph above for new environments. A person on Windows installs the app and creates an environment with nothing else to install: no WSL, no Ubuntu, no reboot, no terminal, no administrator rights.

- **Create** runs the [native Windows runtime](../windows-native.md) scripts the app ships (`installer/windows`): `Install-FysoNativeTools.ps1` (portable MinGit and mise), `New-FysoNativeProject.ps1`, `Install-FysoNativeRuntime.ps1`, then the project's own `mise run up` and `mise run doctor`. Each is a hidden process (`windowsHide`, `powershell.exe -NoProfile -NonInteractive -File`); cancel stops its whole tree. The app picks the folder (`%USERPROFILE%\Fyso`), slug and port block as `install.py` would and emits the same events, so the creator's running, partial and resume states are shared. The panel password reaches the project only through `FYSO_INITIAL_PASSWORD_FILE`, a file in the app's data folder removed when the runtime installer exits.
- **Start, stop and status** are the project's `mise run up|down` with the tools first on `Path` and the pinned SOPS settings; status is `GET /processes` on the supervisor's loopback port with its token (`.data/windows-supervisor`). A supervisor that died without `down` leaves its port file, so the app clears those files when nothing answers there before `up` or `down`.
- **Preflight** in plain language: Windows 11, about 10 GB free, internet, a free port block.
- **No console windows:** the supervisor starts from a detached keeper that holds process-compose attached with a hidden console, so the services share a console that is never shown (started detached they each got a visible one; started attached from the launching script they ended with it). The app reads a native `mise` task's output through pipes for the same reason. The runner proves it by enumerating every visible top-level window during the whole run ([Native Windows runtime](../windows-native.md#no-console-windows)).
- **Template pin:** native files are not on `main` until PR #135 merges, and its scripts needed fixes found on x64 (below, Fyso Business ones included), so new Windows environments come from one commit of PR #137 that carries them (`NATIVE_TEMPLATE` in `installer/desktop/src/create/native-install.ts`). After both merge, its `ref` becomes `main`. A rebase of that branch drops the commit; then pin the new one.
- **Isolation:** the native runtime has no agent sandbox. The create form says so once, neutrally, with a link to the guide.
- **Kept, not extended:** environments registered inside WSL2 keep their distribution and run through `wsl.ts` as before.
- **Fyso Business environments** (added 2026-12-01): the same sign-in, organization screen, create and connection step as on Linux and macOS. What blocked them was Bash and Unix sockets, so the shared glue moved to Node, one implementation for every system: `ext.cjs` (every `ext:*` task, the panel's install, update, removal and recovery, saving an extension's secrets; `ext.sh` hands over), `connect-extensions.cjs`, extension checks (`doctor.cjs` wins over `doctor.sh`), `panel-actions.cjs` (setup check, bot plan and apply), `snapshot.cjs` and `check-paths.cjs`. The extension's workflows start its programs through the launcher's Node entry under `mise exec`, with `working_dir: ../..`. On Windows the supervisor runs each extension process through the launcher's Node entry and gives the extension a private loopback port and token (`FYSO_EXT_LISTEN`, `FYSO_EXT_TOKEN`), the pattern of `private-loopback.cjs`; the gateway adds the token (`framework/caddy/ext-tcp.caddy`), and the app reads the extension's `/access` the same way from the supervisor's `endpoints.json`. An extension change in a running Windows project reloads its supervisor as Linux and macOS do: the configuration is rendered again keeping the core services as they run, then process-compose `project update`, the login and the gateway. A restart (`down`, `up`) would stop Dagu, and with it the panel action asking for the change. fyso-ext-biz needs Node hooks, the loopback listener and the snippets, so this needs its next release. Proven against a fake Fyso Business (`driver/fake-biz.ts`), not a real account.
- **Owner's scripts**, in separate commits: `New-FysoNativeProject.ps1` takes optional `-ProjectName` and `-AdminUser` (the form's name and panel user were ignored). Found on the x64 runner: `pc-windows.ps1` took a second `process-compose.exe` from mise's shims as the supervisor's folder; `tar.exe` by name found GNU tar, which reads `C:\` as a remote host. The app also guards against the last two (System32 first on `Path`, no mise shims) and runs native tasks with `mise run --raw`: the supervisor inherits the task's output pipe, so `mise run up` otherwise never returns. Still open: the supervisor starts detached, without a console, so the services it starts open a visible console window (Windows Terminal showed `caddy.exe` on the runner); starting it without `detached` made process-compose exit at once.

This is custom code beyond the panel and glue scripts, which is why it is recorded here. The 100 to 150 MB runtime that ADR 0003 objected to is accepted as the price of one codebase.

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

- Native Windows on a person's Windows 11 x64 PC (CI runs Windows Server 2025 x64), and a browser sign-in there.
- macOS and Windows on a person's machine: CI builds, installs and opens the app on both, but no Mac or PC has run a downloaded copy. Signing and notarization: no certificates exist.
- Production fyso.biz.
