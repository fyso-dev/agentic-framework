# Executable fixture for asset selection, integrity checks, and migration rollback.
$ErrorActionPreference = 'Stop'
$installerScript = Join-Path $PSScriptRoot '../../install-stable.ps1'
$fixture = (New-Item -Path (Join-Path ([IO.Path]::GetTempPath()) ('fyso-install-test-' + [Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
$env:OS = 'Windows_NT'
$env:PROCESSOR_ARCHITECTURE = 'ARM64'
$env:PROCESSOR_ARCHITEW6432 = ''
$env:LOCALAPPDATA = $fixture
$target = Join-Path $fixture 'Programs/Fyso'
$marker = Join-Path $target '.fyso-script-install'
$exe = Join-Path $target 'Fyso.exe'
$global:FysoInstallFixture = @{ exitCode = 0; starts = 0; payload = 'verified setup payload' }
$bytes = [Text.Encoding]::UTF8.GetBytes($global:FysoInstallFixture.payload)
$sha = [Security.Cryptography.SHA256]::Create()
$hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
$sha.Dispose()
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
function Remove-Item {
    param($LiteralPath, [switch]$Recurse, [switch]$Force)
    if ($LiteralPath -like '*Fyso Preview.lnk') { return }
    Microsoft.PowerShell.Management\Remove-Item -LiteralPath $LiteralPath -Recurse:$Recurse -Force:$Force
}
function Start-Process {
    param($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru)
    if ($ArgumentList -ne '/S' -or !$Wait -or !$PassThru) { throw 'Expected per-user silent Setup and a waited exit status.' }
    $global:FysoInstallFixture.starts++
    $null = New-Item -Path $target -ItemType Directory -Force
    [IO.File]::WriteAllText($exe, 'stable')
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
    $null = New-Item -Path $target -ItemType Directory -Force
    [IO.File]::WriteAllText($marker, 'installed from ZIP')
    [IO.File]::WriteAllText($exe, 'legacy')
    $global:FysoInstallFixture.exitCode = 5
    Assert-Throws { & $installerScript } 'exited with code 5'
    if (![IO.File]::Exists($marker) -or [IO.File]::ReadAllText($exe) -ne 'legacy') {
        throw 'Setup failure did not restore the previous ZIP installation.'
    }

    $global:FysoInstallFixture.payload = 'damaged download'
    Assert-Throws { & $installerScript } 'SHA-256 mismatch'
    if ($global:FysoInstallFixture.starts -ne 1 -or ![IO.File]::Exists($marker)) {
        throw 'An unverified installer was executed or the existing installation moved.'
    }

    $global:FysoInstallFixture.payload = 'verified setup payload'
    $global:FysoInstallFixture.asset.name = 'Fyso-Setup-0.1.26-arm64.exe'
    $global:FysoInstallFixture.exitCode = 0
    & $installerScript
    if ($global:FysoInstallFixture.starts -ne 2 -or [IO.File]::Exists($marker) -or [IO.File]::ReadAllText($exe) -ne 'stable') {
        throw 'Stable setup did not replace the preview installation.'
    }
    Write-Host 'PASS: stable ARM64 selection, x64 fallback, checksum rejection and migration rollback'
} finally {
    Remove-Variable FysoInstallFixture -Scope Global
    Remove-Item -LiteralPath $fixture -Recurse -Force
}
