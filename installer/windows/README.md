# Install Fyso on Windows with WSL 2

For the PowerShell installer, native runtime verification, and outstanding Windows x64 checks, see the [native Windows guide](../../docs/windows-native.md).

Fyso runs inside Ubuntu on WSL 2. The Windows browser connects to the local gateway. These scripts use the repository's Copier and mise commands. The repository also contains a separate Qt installer recipe with Windows acceptance still pending. [Upstream installation guide](https://github.com/fyso-dev/agentic-framework/blob/main/docs/installation.md) · [Qt installer](https://github.com/fyso-dev/agentic-framework/blob/main/installer/qt/README.md)

## Clone the template

Install Git for Windows and reopen PowerShell. To create a separate checkout from the directory containing this guide, run:

```powershell
.\Clone-Fyso.ps1 -Destination ..\..\..\agentic-framework-copy
```

The default destination is `agentic-framework` under the current directory. The script tries `gh` when available and falls back to Git over HTTPS if GitHub CLI cannot clone. The public repository accepts an HTTPS clone without signing in. [Git for Windows](https://git-scm.com/install/windows)

If your local execution policy disables scripts, check `Get-ExecutionPolicy -List`. Where your Windows policy permits it, run `Set-ExecutionPolicy -Scope Process RemoteSigned` in the PowerShell window you use for the installer.

## Prepare Ubuntu

In an elevated PowerShell window, install WSL and Ubuntu if needed:

```powershell
wsl.exe --install -d Ubuntu
```

Restart if Windows asks, open Ubuntu to create a Linux user, and confirm the distribution reports version 2 with `wsl.exe --list --verbose`. For another Ubuntu distribution name, pass `-Distribution <name>` to every script invocation. [Microsoft WSL installation](https://learn.microsoft.com/en-us/windows/wsl/install)

Return to an ordinary PowerShell window in the scripts directory:

```powershell
.\Fyso-Wsl.ps1 bootstrap
wsl.exe -d Ubuntu --cd '~'
```

Inside Ubuntu, configure the Git identity used by the initial commit and later snapshots. Install and sign in to the appropriate coding CLI inside Ubuntu for the bots you intend to run. The default generation option is Claude. The Copier template also accepts Codex or Pi.

```bash
git config --global user.name "Your name"
git config --global user.email "you@example.com"
exit
```

## Create and start a project

```powershell
.\Fyso-Wsl.ps1 create -ProjectSlug my-project -PortBase 8400 -Engine claude
.\Fyso-Wsl.ps1 setup -ProjectSlug my-project
.\Fyso-Wsl.ps1 up -ProjectSlug my-project
.\Fyso-Wsl.ps1 doctor -ProjectSlug my-project
```

`create` uses the public `main` template and creates a separate project under `~/Fyso/my-project` in Ubuntu. Review the upstream template before running this step because Copier runs with `--trust`. Choose a free block of ten ports across Windows and Ubuntu. During `setup`, set the local web password when prompted. The default username is `admin`. Keep a secure backup of the age key.

In the Windows browser, open `http://panel.my-project-8400.localhost:8400`. Sign in and confirm that the panel, Dagu and OpenMausBot open through the gateway. Substitute your slug and port in the URL when using other values. [WSL networking](https://learn.microsoft.com/en-us/windows/wsl/networking)

## Operate and troubleshoot

Use `status`, `auth`, `doctor` or `down` in place of `up`. If an action fails after creation, open Ubuntu and run the failing command from the generated project. If `mise install` failed during creation, resume it there with `~/.local/bin/mise install` when mise was installed by the bootstrap. Preserve the existing project and its encrypted credentials.

For a confinement error, check the Linux requirements in the upstream guide before retrying `up`. Ubuntu 24.04 and newer can restrict unprivileged user namespaces. The script leaves the host policy and Fyso's default confinement in place. [Fyso confinement](https://github.com/fyso-dev/agentic-framework/blob/main/docs/confinement.md)

If doctor passes inside WSL and the Windows browser cannot connect, check Windows port occupancy, localhost forwarding and hostname resolution. Test the intended host from PowerShell with `curl.exe --noproxy "*" --resolve panel.my-project-8400.localhost:8400:127.0.0.1 -I http://panel.my-project-8400.localhost:8400/`. An HTTP redirect to the login host confirms the panel route is reachable.
