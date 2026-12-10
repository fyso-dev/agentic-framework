# Executable fixture for asset selection, integrity checks, and Preview migration.
$ErrorActionPreference = 'Stop'
$installerScript = Join-Path $PSScriptRoot '../../install-stable.ps1'
$fixture = (New-Item -Path (Join-Path ([IO.Path]::GetTempPath()) ('fyso-install-test-' + [Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
$env:OS = 'Windows_NT'
$env:PROCESSOR_ARCHITECTURE = 'ARM64'
$env:PROCESSOR_ARCHITEW6432 = ''
$env:LOCALAPPDATA = $fixture
# Environments live in Electron's userData (%APPDATA%\Fyso), shared by the Preview ZIP and Setup.
$env:APPDATA = Join-Path $fixture 'Roaming'
$environments = Join-Path $env:APPDATA 'Fyso/environments.json'
$preview = Join-Path $fixture 'Programs/Fyso'
$marker = Join-Path $preview '.fyso-script-install'
$previewExe = Join-Path $preview 'Fyso.exe'
# electron-builder's per-user NSIS target: package.json's name, not productName.
$installed = Join-Path $fixture 'Programs/fyso-desktop'
$exe = Join-Path $installed 'fyso.exe'
$global:FysoInstallFixture = @{ exitCode = 0; starts = 0; payload = 'verified setup payload' }
$bytes = [Text.Encoding]::UTF8.GetBytes($global:FysoInstallFixture.payload)
$sha = [Security.Cryptography.SHA256]::Create()
$hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
$sha.Dispose()
# The old script's Fyso Preview shortcuts, tracked in memory so no real Start menu or Desktop is touched.
$previewLinks = @(foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory'))) {
    if ($folder) { Join-Path $folder 'Fyso Preview.lnk' }
})
if (!$previewLinks.Count) { throw 'No shortcut folder to exercise.' }
$global:FysoInstallFixture.links = [Collections.Generic.HashSet[string]]::new([string[]]$previewLinks)
$global:FysoInstallFixture.asset = [pscustomobject]@{ name = 'Fyso-Setup-0.1.26-x64.exe'; digest = "sha256:$hash" }

function Get-Process { param($Name, $ErrorAction) }
function Invoke-RestMethod {
    param($Uri)
    if ($Uri -notlike '*/tags/desktop-latest') { throw "Unexpected release: $Uri" }
    @{ assets = @($global:FysoInstallFixture.asset); draft = $false; prerelease = $false }
}
function Invoke-WebRequest {
    param($Uri, [switch]$UseBasicParsing, $OutFile)
    if ($Uri -notlike "*/desktop-latest/$($global:FysoInstallFixture.asset.name)") { throw "Unexpected download: $Uri" }
    [IO.File]::WriteAllText($OutFile, $global:FysoInstallFixture.payload)
}
function Test-Path {
    param($LiteralPath, $PathType = 'Any')
    if ($LiteralPath -like '*Fyso Preview.lnk') { return $global:FysoInstallFixture.links.Contains($LiteralPath) }
    Microsoft.PowerShell.Management\Test-Path -LiteralPath $LiteralPath -PathType $PathType
}
function Remove-Item {
    param($LiteralPath, [switch]$Recurse, [switch]$Force)
    if ($LiteralPath -like '*Fyso Preview.lnk') { $null = $global:FysoInstallFixture.links.Remove($LiteralPath); return }
    Microsoft.PowerShell.Management\Remove-Item -LiteralPath $LiteralPath -Recurse:$Recurse -Force:$Force
}
function Start-Process {
    param($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru)
    if ($ArgumentList -ne '/S' -or !$Wait -or !$PassThru) { throw 'Expected per-user silent Setup and a waited exit status.' }
    $global:FysoInstallFixture.starts++
    if ($global:FysoInstallFixture.exitCode -eq 0) {
        $null = New-Item -Path $installed -ItemType Directory -Force
        [IO.File]::WriteAllText($exe, 'stable')
    }
    @{ ExitCode = $global:FysoInstallFixture.exitCode }
}
function Assert-Throws {
    param([scriptblock]$Action, [string]$Message)
    try { & $Action } catch {
        if ($_.Exception.Message -notlike "*$Message*") { throw }
        return
    }
    throw "Expected an error containing: $Message"
}
try {
    $null = New-Item -Path $preview -ItemType Directory -Force
    [IO.File]::WriteAllText($marker, 'installed from ZIP')
    [IO.File]::WriteAllText($previewExe, 'legacy')
    $null = New-Item -Path (Split-Path $environments) -ItemType Directory -Force
    [IO.File]::WriteAllText($environments, 'environments')
    $global:FysoInstallFixture.exitCode = 5
    Assert-Throws { & $installerScript } 'exited with code 5'
    if (![IO.File]::Exists($marker) -or [IO.File]::ReadAllText($previewExe) -ne 'legacy') {
        throw 'Setup failure touched the previous ZIP installation.'
    }
    if ($global:FysoInstallFixture.links.Count -ne $previewLinks.Count) { throw 'Setup failure removed a Fyso Preview shortcut.' }

    $global:FysoInstallFixture.payload = 'damaged download'
    Assert-Throws { & $installerScript } 'SHA-256 mismatch'
    if ($global:FysoInstallFixture.starts -ne 1 -or ![IO.File]::Exists($marker)) {
        throw 'An unverified installer was executed or the existing installation moved.'
    }

    $global:FysoInstallFixture.payload = 'verified setup payload'
    $global:FysoInstallFixture.asset.name = 'Fyso-Setup-0.1.26-arm64.exe'
    $global:FysoInstallFixture.exitCode = 0
    & $installerScript
    if ($global:FysoInstallFixture.starts -ne 2 -or [IO.Directory]::Exists($preview) -or [IO.File]::ReadAllText($exe) -ne 'stable') {
        throw 'Stable setup did not replace the preview installation.'
    }
    # Setup creates the Fyso shortcut; the migration must leave no Fyso Preview one beside it.
    if ($global:FysoInstallFixture.links.Count) { throw "Fyso Preview shortcuts remain: $($global:FysoInstallFixture.links -join ', ')" }
    if (![IO.File]::Exists($environments) -or [IO.File]::ReadAllText($environments) -ne 'environments') {
        throw 'The migration touched the environment data.'
    }

    # Setup exiting 0 without the expected install keeps Preview, so the person still has an app.
    Microsoft.PowerShell.Management\Remove-Item -LiteralPath $installed -Recurse -Force
    $null = New-Item -Path $preview -ItemType Directory -Force
    [IO.File]::WriteAllText($marker, 'installed from ZIP')
    function Start-Process { param($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru) @{ ExitCode = 0 } }
    Assert-Throws { & $installerScript } 'fyso.exe is missing'
    if (![IO.File]::Exists($marker)) { throw 'A missing stable installation removed Preview.' }
    Write-Host 'PASS: stable ARM64 selection, x64 fallback, checksum rejection, Preview migration (shortcuts removed, environments kept)'
} finally {
    Remove-Variable FysoInstallFixture -Scope Global
    Remove-Item -LiteralPath $fixture -Recurse -Force
}
