# Native Windows runtime

The target is a generated Fyso project that runs on Windows, opens the authenticated panel in a Windows browser, and starts and stops its own processes from PowerShell. Each project has its own data, ports, credentials and supervisor. The Windows runtime runs Dagu and OpenMausBot without an OS sandbox. The current WSL installer is a separate delivery path.

Windows 10 22H2 (build 19045) on x64, or Windows 11 or newer on x64 or ARM64, is required. Windows x64 (Intel and AMD) is the primary target. The native path was tested end to end on Windows 11 ARM64. The x64 runtime binaries were exercised under x64 emulation on that host. The [x64 acceptance run](#windows-11-x64-acceptance) is still pending.

The [desktop app](../installer/desktop/README.md) uses these PowerShell scripts to generate and prepare new Windows environments. The desktop release workflow checks creation, the web login and the start and stop actions through the packaged app on Windows x64.

When a previous Windows supervisor leaves its state behind, the next start clears that state if its loopback port refuses the connection. If the port accepts connections but the status check fails, startup preserves the state and reports the original error.

The desktop candidate was installed through NSIS on Windows 11 ARM64 under x64 emulation. The app generated and configured an isolated project. After resuming it with the startup fixes, doctor, registration, and stop passed. Restart was intermittent on that host, so the authenticated desktop lifecycle still needs the Windows x64 acceptance run.

PowerShell handles installation and lifecycle commands. Each project has its own ten-port block, encrypted credentials, data and authenticated supervisor. The runtime provisions Pi through mise. Install the Claude or Codex CLI separately if you select it, and sign in to the selected engine interactively.

`Install-FysoNativeTools.ps1` is the standalone bootstrap for pinned MinGit and mise. It checks the Windows build and CPU architecture, verifies the official ZIP archives with pinned SHA-256 hashes, and installs portable copies under the current user's local application data. It returns the executable paths for the next installer stage. Use `-ArchiveDirectory` to supply the original release ZIPs from a local cache.

`New-FysoNativeProject.ps1` runs the bootstrap, pinned uv, Python and Copier, then initializes the generated directory as a Git repository. Mise invokes the generator without loading any enclosing project's configuration or encrypted settings. The ARM64 smoke generated a project from the published template into a path with spaces. The pinned uv selected its Windows x64 build, which ran under Windows ARM64 emulation.

`Install-FysoNativeRuntime.ps1 -ProjectDirectory <path>` prepares an existing project generated from a revision containing the native Windows files. It verifies and links the pinned native SOPS, age and GitHub CLI release assets, lets mise install the remaining project dependencies, initializes encrypted project settings, and downloads the pinned Tinyauth release binary. A failed installation can be retried on the same generated project. [SOPS release assets](https://github.com/getsops/sops/releases/expanded_assets/v3.13.3) · [age release assets](https://github.com/FiloSottile/age/releases/expanded_assets/v1.3.2) · [GitHub CLI release assets](https://github.com/cli/cli/releases/expanded_assets/v2.95.0)

The Windows installer uses the pinned SOPS executable for mise's encrypted environment files. Before any mise call, `Install-FysoNativeRuntime.ps1` and `Invoke-FysoNativeMise.ps1` run `Set-FysoNativeMiseAgeKey.ps1`, which resolves one absolute key path: `MISE_SOPS_AGE_KEY_FILE`, then `SOPS_AGE_KEY_FILE`, then `.config/mise/age.txt` in the user's profile. Both variables get that same path. When the project already has `secrets.enc.yaml`, the script opens the key first and stops with an access error if it cannot, before mise starts. First setup still creates the key and its permissions in `setup.ps1`.

Fyso Desktop runs setup, `up` and `doctor` as the Windows user who owns the installation, with the bundled mise and a process-local `Path`, so a global mise is not required. `Path` only selects executables: Windows still authorizes the key by the account that starts the process. From an isolated account, `fyso_status` reports availability; the authenticated `doctor` runs from Fyso Desktop under the owner account.

## Preassembled Windows runtime bundle

The [shared runtime bundle workflow](../.github/workflows/runtime-bundle.yml) packages the pinned tools, Tinyauth, template and panel, and Python with Copier. It builds a ZIP and SHA-256 file for Windows, Linux and macOS in x64 and ARM64. See the [runtime release format](installer.md#versioned-runtime-bundles).

The ZIP's `runtime.json` describes the relative paths, mise tool specs and framework commit. The pinned Python 3.12.7 tool for Copier is x64 and runs under emulation on Windows ARM64. Run the bundled Python with `PYTHONPATH` pointing to its `copier` directory and invoke `python -m copier` to use its preinstalled modules. Tools are staged separately so an installer can link them into mise after extraction without copying runner-specific shims. The bundle is available for Windows testing before switching the regular desktop creation flow to it.

## Install from a local checkout

Run from the framework checkout in PowerShell. Supply a source or ref you trust because Copier runs the template's tasks. The portable bootstrap reuses previously verified installs in the tools directory.

```powershell
$project = Join-Path (Split-Path -Parent $PWD.Path) 'fyso-demo'
$installer = Join-Path $PWD.Path 'installer\windows'
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "$installer\New-FysoNativeProject.ps1" -ProjectSlug fyso-demo -Destination $project -TemplateSource $PWD.Path -PortBase 8400
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "$installer\Install-FysoNativeRuntime.ps1" -ProjectDirectory $project

$git, $mise = & powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "$installer\Install-FysoNativeTools.ps1"
$env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$env:Path"
$env:MISE_SOPS_ROPS = 'false'
$env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
Set-Location $project
& $mise run up
& $mise run doctor
Start-Process 'http://panel.fyso-demo-8400.localhost:8400'
```

Use the panel URL printed by `mise run up` if your project name or port differs. Sign in with the local credentials printed by setup. Use `mise run down` to stop the project. Assign each concurrently running project a different ten-port block with `-PortBase`. For projects generated with the experimental Windows template, remove the old `FYSO_CONFINE = "strict"` setting from the project's mise configuration or explicitly set it to `"off"` in the Windows project.

Use `mise run logs caddy`, `mise run logs dagu` or `mise run logs omb` to follow one project's logs. Use `mise run secrets` to edit encrypted settings. On Windows this opens Notepad by default. Set `SOPS_EDITOR` to use a different editor that waits for the file to close.

Use `mise run web-auth:password` to read the administrator's password. Stop the project with `mise run down` before adding a local user with `mise run web-auth:users add <username>`, removing one with `mise run web-auth:users remove <username>`, or rotating a password with `mise run web-auth:password -- --new <username>`. Start the project again to use the new credentials. These mutations invalidate existing web sessions. Grant each user the appropriate app access in `project/auth/tinyauth.yaml`.

## How to test

1. Run the installation commands above, retaining the setup credentials. Verify that `mise run up`, `mise run doctor` and `mise run status` succeed.
2. Open the printed panel URL in a private browser window. Confirm the login redirect and sign in. Open Dagu and OpenMausBot from the panel and check that both load using that session.
3. Generate a sibling project with a different slug and `-PortBase 8410`. Start both projects. Try the first project's password on the second, then sign in with the second project's own password. Stop the first project and verify that the second still works. Stop the second project at the end.

From the framework checkout, run the focused regressions with Node.js 24.15.0:

```powershell
node --test tests/windows-workflows.test.cjs tests/mcp-loopback.test.cjs tests/composio-setup.test.cjs
git diff --check
```

On Windows, these tests reported 13 passes and one Unix-domain-socket test skipped.

## Verification status

| Area | Verified | Still open |
|---|---|---|
| Installation and startup | Online MinGit and mise bootstrap on ARM64. A fresh generated project built Tinyauth, initialized encrypted settings and passed startup, doctor and shutdown with warm dependency caches. | First end-to-end install on a clean Windows 11 x64 host or VM. |
| Panel, Dagu and OpenMausBot | Firefox desktop sign-in on ARM64. Authenticated HTTP checks against all three services on ARM64 and with x64 runtime binaries under emulation. | Browser sign-in on Windows 11 x64. Signed-in engine execution remains unverified. |
| Extensions (Fyso Business) | On the Windows Server 2025 x64 runner, the installed desktop app brought an environment from a fake Fyso Business (`driver/live-biz.ts` against `driver/fake-biz.ts`): `fyso-ext-biz` installed, its connection hook created the Biz Partner bot and delivered a department team, its API answered over authenticated loopback, the panel's Fyso Business sign-in completed. The panel's extension update (`fyso-ext-install`, `MODE=update`, the panel's own requests) brought a new extension commit into the running project without stopping it; the extension's scheduled `ext-biz-dispatch` and `ext-biz-sync` ran through Dagu and printed their results; the setup check and `extensions/biz/doctor.cjs` passed; Stop and Start. No window of the environment showed from before the app started to the end. [Run](https://github.com/fyso-dev/agentic-framework/actions/runs/46731074904) | A real Fyso Business account on a Windows 11 PC. Installing a new extension and removing one from the panel (the update path is the same code). |
| Project separation | Two ARM64 projects rejected each other's credentials and session tokens, and stopped independently. | Repeat the two-project test on Windows 11 x64. |

## Implementation notes

| Boundary | Implementation |
|---|---|
| Process supervisor and workflows | Windows uses process-compose 1.124.0 and Dagu 2.25.2 (the Windows evidence below is from 2.24.0; not rerun, D122). Startup materializes workflow links as YAML when the checkout stores links as plain text. |
| Gateway and web login | Windows uses Caddy 2.11.9 and installs the pinned Tinyauth release binary for the host architecture and verifies its checksum and PE machine field. |
| Private service transport | Windows uses authenticated loopback for supervisor control and project-private loopback transports for connectors and remote MCP. |
| Extensions | The extension lifecycle is Node, the same code as Linux and macOS: `ext.cjs` runs the `ext:*` tasks, the panel's install, update, removal and recovery (`fyso-ext-install`, `fyso-ext-remove`), the desktop app's install and saving an extension's secrets (`configured`); `ext.sh` hands over. Connection hooks (`connect-extensions.cjs`) and extension checks (`doctor.cjs`, run by `mise run doctor`, the panel's setup check and after saving secrets) run through the launcher's Node entry. An extension change in a running project reloads its supervisor (`windows-stack.cjs reload`, then process-compose `project update`, the login and the gateway): the core services keep running exactly as they are, so Dagu, which may be running the panel action itself, is never stopped. Extension workflows start their programs as `mise exec -- node framework/scripts/extensions.cjs run <ext> -- node <script>` with `working_dir: ../..` (PowerShell has no Bash and Dagu does not expand `${FYSO_ROOT}` there). The supervisor runs each extension process through the launcher's Node entry (`extensions.cjs run`) and gives the extension a private loopback port and token (`FYSO_EXT_LISTEN`, `FYSO_EXT_TOKEN`); the gateway reaches it through `framework/caddy/ext-tcp.caddy`, adding the token. Its readiness probe is that API's `/health`. Hooks must be `connect.cjs`; a Bash-only hook is skipped with a notice. The panel's setup check and bot plan and apply (`panel-actions.cjs`), Bot Architect's snapshot (`snapshot.cjs`) and the path check (`check-paths.cjs`) are Node too. |
| Agent sandbox | Outside the scope of this Windows runtime. Previous AppContainer experiments are recorded below. |
| Project operations | The generated mise tasks, process configuration and several Dagu workflows run Bash scripts. Port required launch and workflow commands as they enter the acceptance path. Reuse shared JavaScript and generated configuration where they already work across platforms. |

## No console windows

On the x64 runner, a running environment showed a Windows Terminal window with a tab per service (`caddy.exe`, `dagu.exe`, `tinyauth.exe`, `node.exe`, `powershell.exe`). The supervisor was started detached, which in libuv means `DETACHED_PROCESS`: it had no console, so every console program it started got a console of its own, which Windows Terminal showed. Starting it attached gives it a console without a window (`CREATE_NO_WINDOW`) that its programs share, but puts it in Node's kill-on-close job, so it ended with the launching script. `pc-windows.ps1` (#140) therefore starts the supervisor with `Start-Process -WindowStyle Hidden`: it gets a hidden console that its programs inherit, and it outlives the launching script. This replaced an earlier detached keeper process that did the same from Node. The desktop app reads a native `mise` task's output through pipes for the same reason: with the log file's handle libuv drops `CREATE_NO_WINDOW`, and an app with no console then gives the task a console of its own.

The runner check (`driver/windows-watch.ts`) enumerates every visible top-level window (`EnumWindows`) every few seconds, compared with the desktop before the app started, through the local create, Stop and Start (`driver/live-create.ts`) and the whole Fyso Business run (`driver/live-biz.ts`). [Run](https://github.com/fyso-dev/agentic-framework/actions/runs/46731074904). Closing the old windows did not stop anything: on the previous template, ending the console tabs of a running environment left every supervisor process running and the signed-in panel answering. Never close the whole Windows Terminal window on a runner: the runner's own agent is a tab of it.

## First-install downloads

In 3 of 5 first creates on the x64 runner, `mise install` failed on one tool with `failed to open zip archive` (always `aqua:BurntSushi/ripgrep`, in under a second), and the same install passed at once on a re-run. In mise's source that message is the zip reader rejecting the downloaded file's content after the file opened. `Install-FysoNativeRuntime.ps1` now tries `mise install` up to three times, and before each retry records every file left in mise's downloads folder (name, size, first bytes) in the create log and removes that cache.

The same kind of failure hit the Linux runner too, on two tools at once: sops (`not a sigstore or cosign bundle: expected value at line 2 column 1`) and ripgrep (`no checksum entry found ... in checksum file`), each a download that was not the asset. This matches [jdx/mise#16284](https://github.com/jdx/mise/issues/16284): GitHub's release CDN sometimes answers with the nonstandard status 618 and a short body, which mise up to 2026.11.16 keeps as the file; mise retries those responses from 2026.12.0 ([#16283](https://github.com/jdx/mise/pull/16283)). Nothing in our logs shows the 618 itself. Each tool step of the Linux and macOS install workflow (`installer/make-dag.py`) now also tries three times; mise 2026.11.2 replaces a bad file left in its downloads folder by itself, so nothing is removed there. When the mise pin moves to 2026.12.x or later, both retries can go. In the runs after these changes no retry fired, so the retry path itself is proven only by a local test of the step (it passes after two failed attempts and fails after three).

## Git identity of a new project

A Fyso Business create on the x64 runner ended partial: Bot Architect's first snapshot commit failed with `Author identity unknown`, because the runner's Git has no identity and the native create (`New-FysoNativeProject.ps1`) only ran `git init`. It now sets the identity in the project when Git has none, as `install.py` does on Linux and macOS: the person's own, else the account name and `<account>@localhost.local`. Unlike Linux and macOS, the native create still makes no first commit; the project's first commit is its first snapshot.

## First integration test

Run the preliminary host diagnostic from the repository root in PowerShell:

```powershell
.\installer\windows\Test-FysoNativeHost.ps1 -PortBase 8400
```

This reports architecture, commands on PATH and whether Windows can reserve all ten project ports on IPv4 loopback. It releases the listeners before returning. The PATH inventory is diagnostic and does not resolve the tools installed in a particular mise project.

The Windows ARM64 bootstrap installed and ran MinGit 2.56.1 and mise 2026.11.2 with Git removed from PATH. It passed both the local cache path and the online path into an empty tools directory, verifying the pinned SHA-256 digests in both cases. A rerun reused the installations with no archives available.

The x64 bootstrap branch was exercised on Windows ARM64 using a disposable copy with only the architecture selector forced to x64. Both official release ZIPs matched the installer's pinned SHA-256 digests. MinGit and mise ran under x64 emulation and the second bootstrap reused both. The x64 Node 24.15.0 release passed the applicable MCP and connector tests. The x64 release-pin helper verified and linked age, SOPS and GitHub CLI, and all three reported the expected versions under mise. Mise fetched x64 binaries for Dagu, Caddy and process-compose, and x64 Dagu ran a PowerShell workflow that wrote the expected output inside the fixture. This run covers x64 assets and emulation on the ARM64 host. Validation on an x64 Windows 11 installation remains open.

On the ARM64 host, an x64 mise cache reached all 14 pinned dependencies. The generated project then ran x64 mise, Node, Dagu, Caddy and process-compose under emulation, alongside the previously built ARM64 Tinyauth. Windows doctor passed. Authenticated HTTP requests reached the real panel and both service APIs, and the project shut down successfully.

A subsequent run built Tinyauth 5.2.0 from the pinned source for Windows x64 and verified the executable's PE machine field. The same generated project then ran with x64 Tinyauth as well, passed Windows doctor and authenticated HTTP checks against the panel, Dagu and OpenMausBot. The build forced the x64 target in a disposable copy of the installer because the host was ARM64.

On ARM64, process-compose 1.124.0 supervised Caddy 2.11.9 in a directory with spaces. A list request without the control token returned HTTP 401. The authenticated client listed Caddy, shut down the supervisor and closed the gateway listener. Use an `entrypoint` array with forward slashes for Windows executable paths. The shell command form failed to launch a quoted executable path through `cmd /C`.

The Windows supervisor helper starts process-compose on loopback with a token in an ACL-protected project directory. The generated Windows `status` and `down` tasks use that state. Two simultaneous Caddy fixtures returned HTTP 401 for unauthenticated control requests. Stopping one instance closed its listener and left the sibling reachable.

Windows startup checks the ten project ports before launching the supervisor. An ARM64 test held the OpenMausBot port in a separate listener and confirmed the startup configuration rejected the collision, left that listener open and released the ports it had already checked.

On the x64 runner, the extension install's stop and start left OpenMausBot's data-directory lease behind and OpenMausBot refused to start, naming a PID that Windows had already given to another process: on Windows it judges the lease by PID alone. The startup configuration now removes that lease after it has proven OpenMausBot's ports free under the start lock with no supervisor running, and records what it removed in `logs/omb-lease.log`.

Two generated Windows ARM64 projects ran simultaneously with separate ten-port blocks and fresh credentials. Each project authenticated to its own panel, Dagu and OpenMausBot, and the OpenMausBot environment IDs differed. Each rejected the other project's password and session token, including when the token was presented under the expected cookie name. Stopping one project closed its gateway and the sibling still accepted its own login.

The stock Caddy configuration now quotes project paths. ARM64 Caddy failed to adapt the old configuration when the project path contained spaces. It adapted the revised configuration and retained the panel path and a discovered extension route.

The generated configuration derives Dagu's MCP authorization header directly in mise. A native ARM64 mise run produced the expected header from a disposable credential file and selected the Windows command for a task with `run_windows`. Dagu 2.24.0 executed a PowerShell step and wrote the expected output in its isolated run directory.

The Windows setup script created a private age key and initialized encrypted Dagu and web credentials with the pinned Windows builds of age, SOPS and Caddy. The fixture verified the bcrypt hash, the age key's ACL and the unchanged encrypted file on rerun. SOPS receives the initial plaintext over stdin.

The Windows project-key helper creates a separate age recipient under `.data/confine` with a private inherited ACL. A fresh ARM64 fixture confirmed that this key decrypts the project's secrets and that a second run preserves the encrypted file. The AppContainer launcher still needs to grant the project identity access to this key.

The Tinyauth frontend and Go executable built successfully on Windows ARM64 using the pinned source and locked dependencies. The Windows preparation script applies a current-user ACL to the runtime directory and renders the configuration. With the stock Caddyfile, an isolated HTTP fixture verified the login redirect, unauthenticated API rejection, a successful login and access to the protected panel route. The authenticated HTTP test used a fixture page as the panel. A PowerShell wrapper left the child authority running on shutdown. Launching Tinyauth directly from process-compose closed the authority, gateway and supervisor listeners.

The installer checks the PE machine field before reusing a cached Tinyauth executable and before installing a new build. A same-version cache copied from the other Windows architecture is rebuilt for the current host.

The pinned OpenMausBot 0.1.141 package installed via mise and served its webhook health endpoint on native Windows ARM64 using an empty fixture profile. Both service ports closed after the fixture stopped. Engine sign-in, agent execution and confinement were outside this dependency smoke test.

A Windows ARM64 HTTP run used the real compiled Fyso panel, Caddy, Tinyauth, Dagu and OpenMausBot on separate fixture ports. Anonymous requests to Dagu and OpenMausBot returned 401 through Caddy. The authenticated session loaded the panel and returned JSON from both native APIs. This fixture started Dagu and OpenMausBot as dedicated test processes with empty engine credentials and separate data directories.

The pinned OpenMausBot CLI aborted during libuv shutdown after writing a working token. The Windows gateway preparation script uses the same pairing requests against the explicit project loopback port and adapts the stock Caddyfile into private JSON configuration. The HTTP fixture passed again with Caddy launched directly from that JSON and the service credentials removed from its parent environment.

The Windows connector setup process listens on an explicit IPv4 loopback port and keeps its existing project authorization and origin checks. The integrated ARM64 fixture received HTTP 401 before login and reached the connector input validator after login through Caddy. The connector tests also confirmed that a port conflict leaves the existing listener in place.

Remote MCP on Windows can use a dedicated loopback port with a private Caddy credential separate from the client bearer. A focused ARM64 test required both credentials for an enabled MCP request and still denied browser requests. The full HTTP fixture rejected direct access to the MCP listener and passed Caddy requests through to the standard no-HTTPS-provider response. A real Windows HTTPS provider and extension API transport still need verification.

In the Windows Copier project, the startup preparation scripts generated MCP and panel metadata, validated extensions, and rendered the default OpenMausBot team using the mise-installed YAML package. Normalized glob results preserve framework and extension grouping on Windows.

An isolation probe called `CreateRestrictedToken` with a project-specific SID and the Windows restricted-code SID. The managed session's caller token was already restricted and the call returned Win32 87 before starting a child. Project ACL isolation remains unverified. Test the restriction mechanism on a Windows 11 x64 desktop account and verify access to its own project, denial of sibling data and the required service communication. [Windows restricted tokens](https://learn.microsoft.com/en-us/windows/win32/secauthz/restricted-tokens)

A separate AppContainer probe derived a disposable package SID without registering a user profile. Windows rejected the process launch with Win32 2 before either file operation. The follow-up profile registration also failed in this managed session with HRESULT 0x80070002, before it could start the child. A desktop-host experiment needs a registered AppContainer profile and the required network capability before testing the full runtime. [Launch an AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)

On the same Windows ARM64 machine under its desktop user token, a registered AppContainer ran native Node. A disposable project granted its profile SID access and had a low integrity label. Node could read and write within the project, and Windows denied sibling reads and writes. TCP worked between endpoints in the same AppContainer. A connection to a listener in the unpackaged host timed out. A host-created `LOCAL` named pipe with a profile SID access rule returned `ENOENT` inside the AppContainer. The gateway needs a transport that admits the intended project and preserves the boundary to the rest of the host. [Windows IPC and loopback](https://learn.microsoft.com/en-us/windows/uwp/communication/interprocess-communication)

A round trip passed with anonymous pipe handles given explicitly to a Node process at launch. The host then sent a Dagu health request to a contained process over those handles. That process called Dagu on container loopback and returned the authenticated HTTP 200 response to the host. The gateway still needs a persistent bridge for concurrent HTTP requests and WebSockets.

Dagu 2.24.0 ran `start-all` in the disposable AppContainer and returned HTTP 200 to a basic-authenticated health request from another process in that container. OpenMausBot's secondary Node process initially failed because module resolution tried to inspect the drive root. Applying the Node symlink-preservation options through the inherited environment allowed OpenMausBot to get past that failure. A traced copy then stalled when the Pi provider requested its catalog over child-process pipes.

A standalone AppContainer probe reproduced the stall with the pinned Node 24.15.0. A child launched with `stdio: 'inherit'` or `stdio: 'ignore'` exited with the expected status. With `stdio: 'pipe'`, `spawn()` never returned before the probe deadline. The upstream libuv fix uses the AppContainer-local named-pipe namespace. A Windows runtime candidate needs to pass piped child creation before running OpenMausBot or its engines inside the container. [Node.js backport discussion](https://github.com/nodejs/node/issues/66374) · [libuv fix](https://github.com/libuv/libuv/pull/5181)

The Windows doctor command uses native health probes for Dagu, OpenMausBot, Tinyauth and connector setup. OpenMausBot must match the environment ID on disk for the active project. All four probes passed in the ARM64 HTTP fixture.

The generated Windows startup task renders the process-compose configuration and prepares Caddy after the backend readiness checks. In a disposable ARM64 project, the supervisor reached readiness, returned the panel URL and listed all seven processes. Authenticated HTTP tests then loaded the panel and accessed both real backend APIs. The fixture stopped the supervisor afterward.

On Windows checkouts without symbolic links, startup materializes the framework workflow references into YAML files for Dagu. The next start refreshes a generated copy when its source changes and preserves project edits. An ARM64 runtime test verified that the authenticated Dagu catalog listed several framework workflows that previously appeared only as plain-text link targets.

On Windows 11 ARM64, Firefox Nightly 163.0a1 ran in a desktop window with a disposable profile through Mozilla geckodriver 0.37.1. The browser opened the panel, followed the redirect to Tinyauth, submitted the project credentials, returned to the Fyso panel and received HTTP 200 from `/api/session`. The fixture used the checksum-verified Firefox archive and the Mozilla-signed executable. Edge automation remains unverified after a launch failure and a later timeout.

The clean-cache ARM64 install fetched pinned Windows assets for Dagu, process-compose, Caddy and Node. SOPS verification could not create its Sigstore TUF cache in the managed profile. GitHub CLI and the standalone pnpm executable also returned a release-attestation identity mismatch. The Tinyauth task now downloads the source with the installed Node runtime and keeps the source checksum check. The ARM64 download matched the pinned SHA-256. Frontend builds use Node's bundled Corepack with the pnpm version pinned by both Fyso and the upstream package manifest. Corepack resolved the expected version 11.1.2.

The release-pin provisioner verified and linked SOPS 3.13.3, age 1.3.2 and GitHub CLI 2.95.0 on ARM64. Mise then confirmed all 14 pinned dependencies. The combined installer reran successfully on the generated project with its dependency cache, encrypted settings and built Tinyauth already present. A combined clean-machine run remains unverified.

A new ARM64 project was generated from a local Git checkout while the caller was inside a separate encrypted Fyso project. The runtime installer used the existing dependency caches, downloaded Go 1.26.8, initialized fresh project secrets and built Tinyauth from source in the new project. The generated project passed normal startup, doctor, the authenticated panel, Dagu and OpenMausBot HTTP probes, desktop Firefox sign-in and shutdown. Rerunning the installer left the encrypted settings, age key and Tinyauth binary byte-for-byte unchanged.

Native Windows tasks added a local web user, retrieved and rotated its generated password, and verified that the rotated password authenticated. The project's existing panel allowlist still denied the user access. Changing users while the project was running failed without altering the encrypted file. Removal succeeded after shutdown.

## Windows 11 x64 acceptance

1. Use a Windows 11 x64 host or x64 VM. Confirm that `[Runtime.InteropServices.RuntimeInformation]::OSArchitecture` reports `X64`.
2. Follow the local checkout installation with an empty tools directory. Confirm that the bootstrap downloads the requested tools and that setup installs the checksum-verified Tinyauth release binary for the host architecture.
3. Run `mise run up` and `mise run doctor`. Open the printed URL and sign in through Tinyauth. Confirm that the panel loads and the Dagu and OpenMausBot interfaces open from the same session.
4. Repeat with a second project on a different port block. Confirm that the first project's credentials fail on the second, then run `mise run down` in the first project and confirm the second still accepts its own login.
