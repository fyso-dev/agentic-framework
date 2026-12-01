# F6 Linux packages: live checks against the packaged app (2026-11-29, Ubuntu 24.04.2, Linux 7.0, GNOME on X11)

Branch `feat/desktop-app-f6-package`. The final runs used the package built at `f17816c` (app, drivers and template): [packaged/](packaged/) holds `f2-live.json`, `f6-clean-host.json`, `confined/f3-live.json` and `confined/f6-cold-create.json`, with the screenshots beside them. Earlier runs at `49e5be2` measured the truly cold bootstrap, the cold-start comparison and the sandbox refusal; each is marked below. Labels: measured means read from a run; inferred means reasoned from code, docs or logs.

Paths: `<repo>` is the framework checkout, `<spike-workspace>` is the disposable workspace, `<run>` is a run's folder inside it, `<fyso-home>` is that run's `FYSO_HOME`, and `<appimage>` is the package under test.

Accounts: **owner** means the driver ran under the owner's own user, with an isolated `FYSO_HOME`, `XDG_STATE_HOME` and project folder, but the owner's `HOME`, so mise, the warm tool cache and the signed-in Claude were there. **fresh** means a new `HOME` holding no shell profile, no `~/.local/bin`, no mise data or cache, and no engine, with only the desktop session's variables (see "A clean account").

## Build

`mise -C installer/desktop run package` stages the installer files, runs `npm ci`, makes sure Electron's binary is present, and runs `electron-builder --linux --publish never` with [electron-builder.yml](../../../installer/desktop/electron-builder.yml). It took 107 s here with the download caches warm (measured). Output goes to `installer/desktop/.data/dist/` (gitignored):

| Artifact (at `f17816c`) | Size | sha256 |
|---|---|---|
| `Fyso-0.0.0-x86_64.AppImage` | 117,974,478 B (113 MiB) | `9bbed3ca…127af1e4` |
| `fyso_0.0.0_amd64.deb` | 101,232,988 B (97 MiB); installed size 280,949 KiB (274 MiB) | `99ed66b1…0e9ac825` |
| unpacked tree (`linux-unpacked/`) | 287,654,866 B (274 MiB) | |

Full checksums: AppImage `9bbed3ca114f48dc3d99f20eb0acada505a23ec83f6e76c6dadf727a127af1e4`, .deb `99ed66b1a0ff312c378fa8e3e489e7efa204bf5b7c751f291538c4c00e9ac825`.

Pinned versions: `electron-builder` 26.18.1 and Electron 45.4.1 in `package.json`/`package-lock.json`. electron-builder fetches its own Linux tools from `electron-userland/electron-builder-binaries`. Its release fixes their versions and carries their sha256 checksums: the AppImage runtime `appimage@1.0.3` (runtime 20251108, marked beta in electron-builder's options), `fpm-1.17.0-ruby-3.4.3` and `7zip`. They land in `~/.cache/electron-builder`. Electron is not downloaded a second time (`electronDist: node_modules/electron/dist`). The app version comes from `package.json` `version` (still `0.0.0`).

## Checks against the packaged AppImage

| Check | Account | Result | How |
|---|---|---|---|
| Launch to the rendered list | owner | 1,076 to 1,169 ms over 5 launches (2 environments) | `driver/live.ts` with `FYSO_LIVE_APP` (measured) |
| First-run choice | owner and fresh | shown, list hidden, on an empty registry | [f3-choice.png](packaged/confined/f3-choice.png), [f6-clean-first-launch.png](packaged/f6-clean-first-launch.png) (measured) |
| Create from the form, confinement on | owner | done in 19.1 s; doctor exit 0 with `✓ OMB and Dagu confined`; Dagu and OpenMausBot served from bubblewrap in another user namespace | `driver/create.ts`, port 10280, `FYSO_SOURCE=<repo>` (measured) |
| Start, panel, stop | owner | start 8.6 s; panel 302 without a login, then 200 with `<title>Fyso</title>` after signing in; stop 0.26 s; port block free; socket gone | create and live drivers (measured) |
| Services keep none of the AppImage | owner | no `APPDIR`, `APPIMAGE` or `/.mount_` entry in the environment of Caddy, Dagu or OpenMausBot, after the create and after a start from the window | `/proc/<pid>/environ` of each listener (measured) |
| Chromium sandbox | owner and fresh | no app process has `--no-sandbox`. The renderer and the two sandboxed zygotes run in their own user namespace, and the renderer has `Seccomp: 2` (filter). The GPU, network and unsandboxed-zygote processes are Chromium's usual exceptions. | `chromiumSandboxProof` over the app's process tree (measured) |
| Tray | owner | the icon showed in the owner's live top bar ([with](packaged/f2-tray-topbar.png), [without](packaged/f2-tray-topbar-without-app.png)). The menu listed both environments. A D-Bus `Event` click made one current in the registry and the window, "Nuevo entorno" opened the choice, and closing the window kept the app in the tray. | `com.canonical.dbusmenu` `GetLayout`/`Event`, the same calls as F2 (measured). That proves the native menu path, not the Shell's pointer handling. |
| Second launch | owner | with the window hidden, a second start of the AppImage exited 0 in 743 ms. The first app's window came back, visible and focused, with still one window and one tray item. | `secondLaunchFocusesFirst` (measured) |
| Sandbox refusal | fresh | where `unshare -Ur` fails, the AppImage launcher adds `--no-sandbox` by itself. The app then shows [this message](packaged/f6-sandbox-refused.png) and starts nothing. | at `49e5be2`, with a failing `unshare` first on PATH (simulated; measured on the simulation). The dialog appeared on the owner's live desktop. The app ignored SIGTERM while the dialog was open, so it was killed. |

## Cold start, explained

These runs were interleaved, 5 rounds, on the same registry, with a warm page cache and Chromium's sandbox on in all three builds (measured at `49e5be2`; the final build's AppImage numbers above match):

| Build | Launch to rendered list, ms (median) | `ready in` from the main process, ms |
|---|---|---|
| dev (`electron .` from the checkout) | 551–925 (672) | 125–386 |
| packaged, unpacked tree | 536–594 (578) | 135–159 |
| packaged AppImage | 1,162–1,771 (1,188) | 237–540 |

The package's own code costs nothing: the unpacked tree is as fast as dev. The extra ~0.6 s is the AppImage mounting its squashfs and reading a 224 MiB Electron binary through FUSE with zstd. The F2 baseline of 0.48 s was the dev app with `--no-sandbox`. The .deb runs the unpacked tree from `/opt/Fyso`, so expect about 0.6 s (inferred). A first launch on a fresh account took 1.5 to 2.1 s to reach the choice, because Chromium creates its profile (measured). Cold-cache numbers were not measured, because dropping the page cache needs root.

## A clean account, approximated

There is no second machine. `driver/clean-host.ts`, and `driver/create.ts` under `env -i`, started the AppImage with a fresh `HOME`, `PATH=/usr/bin:/bin` (create also had `$HOME/.local/bin`, empty before the first run) and the desktop session's variables. The checkout, its `node_modules` and its mise shims were not reachable.

- **First launch**: the choice is shown and the renderers are sandboxed. The registry and Chromium's profile live in `$HOME/.config/Fyso`, the same place the dev app uses (measured). `FYSO_HOME` still overrides it, so replacing the package file keeps the registry (inferred from `appDataDir`, unchanged).
- **Mise missing**: starting a listed environment fails in 0.27 s. The row now says "No se encontró mise, que Fyso usa para arrancar y detener entornos. Instálalo (https://mise.jdx.dev) o crea un entorno nuevo desde Fyso, que lo instala, y vuelve a intentarlo." ([screenshot](packaged/f6-clean-no-mise.png)). Before this change it pointed at a log that says `exit 127` (measured).
- **Truly cold create** (first run, at `49e5be2`): install.py bootstrapped mise 2026.11.2 into the new `~/.local/bin` with curl. It then installed every tool (994 MB of mise data, 319 MB of cache) and generated, configured and started the project in 48 s on this network (measured). Doctor then failed two checks: `claude is not signed in…` and `no coding engine is signed in: run 'claude' and /login, 'codex login --device-auth', or 'pi auth login openai-codex'`. `claude` was not even installed on that account. The window said only "No se pudo terminar de crear F3 Live", and the reason was in the log alone.
- **Fixed** (`f17816c`): a partial install that stopped at doctor now keeps doctor's failed checks and lists them under "La verificación (doctor) encontró estos problemas. Corrígelos y luego reanuda:". They also show after a relaunch ([screenshot](packaged/f6-clean-create-partial.png); measured on the same fresh account at port 10300, with tools cached from the first run; [f6-cold-create.json](packaged/confined/f6-cold-create.json)). The app still does not help the person sign in. Deciding how it should is a product decision: install.py has an unused `engine_login` message, and the Qt wizard asked before installing.
- **Default source**: every create used `FYSO_SOURCE=<repo>`. Without it, install.py first runs `git ls-remote` against `https://github.com/fyso-dev/agentic-framework.git`. That repository answers anonymously (measured), so no GitHub sign-in or device code is asked for. If it ever became private, install.py would print GitHub's device code into the log. The window shows only the last lines of that log under "Detalles" (inferred from code).

What a truly clean Ubuntu 24.04 desktop still needs. "ISO" means the official `ubuntu-24.04.5.1-desktop-amd64.manifest` (measured: fetched and read).

| Needs | On the ISO | Without it, the person sees | Checked by |
|---|---|---|---|
| `python3` | yes | "Falta Python 3", nothing created | app preflight |
| `git` | **no** | "Falta git", with `sudo apt install bubblewrap socat python3 git`; nothing created | app preflight, added here (the install workflow runs `git init`, Copier clones with git) |
| `bubblewrap` | yes | named in the preflight message | app preflight |
| `socat` | **no** | named in the preflight message | app preflight |
| unprivileged user namespaces | restricted by default (`kernel.apparmor_restrict_unprivileged_userns=1`, inferred) | the preflight names the sysctl; the AppImage shows the sandbox message | app preflight, sandbox refusal |
| `curl` or `wget` | wget yes, curl **no** | only needed to bootstrap mise | not checked (wget suffices) |
| a coding engine, installed and signed in (`claude` is not installed by anything; `pi` is installed by the workflow and needs `pi auth login openai-codex`) | no | the create ends as a partial install at doctor and now lists doctor's reasons; Resume finishes it after signing in (inferred from the resume path, not run) | doctor |
| `mise` | no | installed by the first create; starting an existing environment without it says so | `state.mise_missing_hint` |
| network to GitHub, npm and PyPI | n/a | the create fails at the step that downloads | not checked |
| FUSE | `fuse3` yes, `libfuse2t64` **no** | nothing: the static runtime needs no libfuse2 | the runtime choice (not tested without fuse3) |

## The sandbox on stock Ubuntu 24.04 (inferred)

- **AppImage.** An AppImage cannot carry a root-owned setuid `chrome-sandbox`, nor an AppArmor profile, which attaches to a fixed path, while the AppImage mounts somewhere new each run. Where user namespaces are restricted, electron-builder's `AppRun` detects it with `unshare -Ur true` and adds `--no-sandbox`. The packaged app refuses that and shows the message. One branch was not covered: if `unshare -Ur` passed while Chromium still could not create its namespace sandbox, Chromium would abort before any app code ran, and the person would see nothing.
- **.deb.** It was built, not installed, because there is no sudo here. Its `postinst` (electron-builder's template) sets `chrome-sandbox` to 4755 only where `unshare --user true` fails, otherwise 0755. With AppArmor 4 it installs `/etc/apparmor.d/fyso`, an unconfined profile with `userns,` for `/opt/Fyso/fyso`, the same shape as Ubuntu's own `chrome` and `code` profiles. `apparmor_parser --skip-kernel-load --debug` accepted the profile here (measured), which is the test the postinst applies before installing it. It also installs to `/opt/Fyso`, links `/usr/bin/fyso` and adds `fyso.desktop` (`Categories=Development;`; `desktop-file-validate` passes, measured) and a 512 px icon.
- **Open question:** the sandbox message tells a person on a restricted host to install the .deb. That advice rests on this inference, not on an installed .deb. Whether the .deb's profile also lets the app's preflight probe (`bwrap --unshare-user`, a child process) through on such a host is also unverified.

## The published framework

A package creating from the default source gets `fyso-dev/agentic-framework` at `main`. A shallow clone of `main` at `508061f` (2026-11-28) has neither of this branch's confinement fixes (measured): there is no `selftestProbes` in `confine.cjs` and no `parent_only` in `process-compose.yaml`. So a person creating a confined environment from the package today would see "No se pudo terminar de crear" at doctor's confinement selftest, now with the reason listed, and could hit failed restarts (`DataDirLeaseError`) after a stop (inferred from F3's findings). Bot Architect's first-setup fix lives in another repository and was not checked.

## Not verified

- Installing the .deb, its AppArmor profile in force, and replacing one package version with another.
- A real second machine, Wayland, KDE, a desktop without a tray (the F2 fallback was not rerun packaged), and the English copy.
- The AppImage on a host that really restricts user namespaces (the refusal ran on a simulated `unshare`), and Resume after signing in to an engine.
- The CI workflow ([desktop-linux-package.yml](../../../.github/workflows/desktop-linux-package.yml)): actionlint 1.7.7 passes, but it cannot run because nothing is pushed.
- The Biz import from the package. F4's driver accepts `FYSO_LIVE_APP`, but it was not run.
