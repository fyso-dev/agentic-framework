# The Windows script install (install.ps1) against a local copy of the release, on a disposable
# Windows profile (a CI runner): a fresh install, an upgrade over what the preview script left
# (before #234: "Fyso Preview" shortcuts, `.fyso-preview-*` lock, backup and staging folders), a
# ZIP whose SHA-256 does not match SHA256SUMS, and -Uninstall. The environment data must survive
# every step. Each run of install.ps1 is a new Windows PowerShell 5.1, as `irm <url> | iex` runs.
#   powershell -ExecutionPolicy Bypass -File driver/install-script.ps1 -Zip <Fyso-windows-*.zip> -Evidence <dir>
# It writes to %LOCALAPPDATA%\Programs, the Start menu, the Desktop and %APPDATA%\Fyso: run it
# only on a throwaway machine.
param(
    [Parameter(Mandatory)][string]$Zip,
    [Parameter(Mandatory)][string]$Evidence
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this check on Windows.' }
$script = Join-Path $PSScriptRoot '..\install.ps1'
$null = New-Item -ItemType Directory -Force -Path $Evidence
$log = Join-Path $Evidence 'install-script.log'
$root = Join-Path $env:LOCALAPPDATA 'Programs'
$target = Join-Path $root 'Fyso'
$exe = Join-Path $target 'Fyso.exe'
$folders = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory'))

function Note([string]$Text) { Write-Host $Text; Add-Content -LiteralPath $log -Value $Text }
function Check([bool]$Condition, [string]$What) {
    if (!$Condition) { Note "FAIL: $What"; throw $What }
    Note "ok: $What"
}

# A release folder as publish-release.sh lays it out: the script, the ZIP and SHA256SUMS.
function New-Release([string]$Name, [switch]$Tampered) {
    $folder = Join-Path $Evidence $Name
    $null = New-Item -ItemType Directory -Force -Path $folder
    Copy-Item -LiteralPath $Zip -Destination $folder
    Copy-Item -LiteralPath $script -Destination (Join-Path $folder 'install.ps1')
    $asset = Split-Path -Leaf $Zip
    $hash = (Get-FileHash -LiteralPath $Zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($Tampered) { $hash = ('0' * 64) }
    $lines = @("$hash  $asset")
    $lines += "$((Get-FileHash -LiteralPath $script -Algorithm SHA256).Hash.ToLowerInvariant())  install.ps1"
    [IO.File]::WriteAllText((Join-Path $folder 'SHA256SUMS'), (($lines -join "`n") + "`n"))
    return $folder
}

# install.ps1 as the documented one-liner runs it, in a new Windows PowerShell.
function Invoke-Installer([string]$Release, [string]$Arguments) {
    $command = "& ([scriptblock]::Create((Get-Content -Raw -LiteralPath '$Release\install.ps1'))) -Source '$Release' $Arguments"
    # A failing run writes to stderr, which Windows PowerShell 5.1 turns into a terminating error
    # under 'Stop': the exit code decides here.
    $ErrorActionPreference = 'Continue'
    $output = & powershell.exe -NoProfile -ExecutionPolicy Bypass -Command $command 2>&1 | Out-String
    $code = $LASTEXITCODE
    Add-Content -LiteralPath $log -Value "--- install.ps1 $Arguments (exit $code) ---`n$output"
    Write-Host $output
    return [pscustomobject]@{ Code = $code; Output = $output }
}

function Get-Shortcuts([string]$Folder) { @(Get-ChildItem -LiteralPath $Folder -Filter 'Fyso*.lnk' -Force -ErrorAction SilentlyContinue) }

function Check-Shortcuts([string]$Step) {
    $shell = New-Object -ComObject WScript.Shell
    $shellApp = New-Object -ComObject Shell.Application
    foreach ($folder in $folders) {
        $links = @(Get-Shortcuts $folder)
        Check ($links.Count -eq 1 -and $links[0].Name -eq 'Fyso.lnk') "${Step}: exactly one Fyso shortcut, Fyso.lnk, in $folder (found: $($links.Name -join ', '))"
        $link = $shell.CreateShortcut($links[0].FullName)
        Check ($link.TargetPath -eq $exe) "${Step}: Fyso.lnk opens $exe"
        Check ($link.IconLocation -eq "$exe,0") "${Step}: Fyso.lnk shows Fyso.exe's icon ($($link.IconLocation))"
        $id = $shellApp.Namespace($folder).ParseName('Fyso.lnk').ExtendedProperty('System.AppUserModel.ID')
        Check ($id -eq 'dev.fyso.desktop') "${Step}: Fyso.lnk carries the app's AppUserModelID ($id)"
    }
}

function Check-Messages([string]$Step, [string]$Output) {
    Check ($Output -notmatch '(?i)preview') "${Step}: no installer message says Preview"
}

# The person's environments, which no step may touch.
$data = Join-Path $env:APPDATA 'Fyso'
$registry = Join-Path $data 'environments.json'
$null = New-Item -ItemType Directory -Force -Path $data
if (!(Test-Path -LiteralPath $registry)) {
    Set-Content -LiteralPath $registry -Encoding utf8 -Value '{"version":1,"environments":[{"id":"install-script-check"}]}'
}
$dataHash = (Get-FileHash -LiteralPath $registry -Algorithm SHA256).Hash
function Check-Data([string]$Step) {
    Check ((Test-Path -LiteralPath $registry) -and (Get-FileHash -LiteralPath $registry -Algorithm SHA256).Hash -eq $dataHash) "${Step}: environments.json is untouched"
}

Check (!(Test-Path -LiteralPath $target)) "no previous installation in $target"
$release = New-Release 'release'

# 1. A fresh install.
$run = Invoke-Installer $release ''
Check ($run.Code -eq 0) 'fresh install: install.ps1 succeeds'
Check (Test-Path -LiteralPath $exe -PathType Leaf) 'fresh install: Fyso.exe is installed'
Check ((Get-Content -LiteralPath (Join-Path $target '.fyso-script-install')) -eq 'desktop-latest') 'fresh install: the marker names the stable release'
Check-Shortcuts 'fresh install'
Check-Messages 'fresh install' $run.Output
Check-Data 'fresh install'

# 2. What the preview script left: its marker, its two "Fyso Preview" shortcuts, its lock and an
# interrupted run's backup and staging folders.
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in $folders) {
    Remove-Item -LiteralPath (Join-Path $folder 'Fyso.lnk') -Force
    $old = $shell.CreateShortcut((Join-Path $folder 'Fyso Preview.lnk'))
    $old.TargetPath = $exe
    $old.WorkingDirectory = $target
    $old.IconLocation = "$exe,0"
    $old.Save()
}
Set-Content -LiteralPath (Join-Path $target '.fyso-script-install') -Value 'preview-desktop' -Encoding ascii
[IO.File]::WriteAllBytes((Join-Path $root '.fyso-preview.lock'), [byte[]]@())
$null = New-Item -ItemType Directory -Force -Path (Join-Path $root '.fyso-preview-backup')
Set-Content -LiteralPath (Join-Path $root '.fyso-preview-backup\Fyso.exe') -Value 'old'
$staleStage = Join-Path $root ('.fyso-preview-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Force -Path $staleStage
$staleNewStage = Join-Path $root ('.fyso-install-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Force -Path $staleNewStage
Check (@(Get-Shortcuts $folders[0]).Name -contains 'Fyso Preview.lnk') 'old install: Fyso Preview.lnk is in Start'

$run = Invoke-Installer $release ''
Check ($run.Code -eq 0) 'upgrade from the preview script: install.ps1 succeeds'
Check ((Get-Content -LiteralPath (Join-Path $target '.fyso-script-install')) -eq 'desktop-latest') 'upgrade: the marker names the stable release'
Check-Shortcuts 'upgrade'
Check (!(Test-Path -LiteralPath (Join-Path $root '.fyso-preview-backup'))) 'upgrade: the old backup is gone'
Check (!(Test-Path -LiteralPath (Join-Path $root '.fyso-preview.lock'))) 'upgrade: the old lock is gone'
Check (!(Test-Path -LiteralPath $staleStage)) 'upgrade: the old staging folder is gone'
Check (!(Test-Path -LiteralPath $staleNewStage)) 'upgrade: an interrupted run''s staging folder is gone'
Check-Messages 'upgrade' $run.Output
Check-Data 'upgrade'

# 3. A ZIP that does not match SHA256SUMS is refused and the installation stays as it was.
$before = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash
$run = Invoke-Installer (New-Release 'tampered' -Tampered) ''
Check ($run.Code -ne 0) 'checksum mismatch: install.ps1 fails'
Check ($run.Output -match 'SHA-256 mismatch') 'checksum mismatch: it says why'
Check ((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -eq $before) 'checksum mismatch: the installed app is unchanged'
Check-Shortcuts 'checksum mismatch'
Check-Data 'checksum mismatch'

# 4. -Uninstall removes the app and every Fyso shortcut, old and new, and keeps the data.
$old = $shell.CreateShortcut((Join-Path $folders[1] 'Fyso Preview.lnk'))
$old.TargetPath = $exe
$old.Save()
$run = Invoke-Installer $release '-Uninstall'
Check ($run.Code -eq 0) 'uninstall: install.ps1 -Uninstall succeeds'
Check (!(Test-Path -LiteralPath $target)) 'uninstall: the app folder is gone'
foreach ($folder in $folders) { Check (@(Get-Shortcuts $folder).Count -eq 0) "uninstall: no Fyso shortcut is left in $folder" }
Check-Messages 'uninstall' $run.Output
Check-Data 'uninstall'

# 5. Installed again, for the smoke run of the installed app that follows.
$run = Invoke-Installer $release ''
Check ($run.Code -eq 0 -and (Test-Path -LiteralPath $exe)) 'reinstall: install.ps1 succeeds'
Check-Shortcuts 'reinstall'
Note "install-script: all checks passed ($exe)"
