[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProjectDirectory,
    [string]$ToolsDirectory,
    [string]$ArchiveDirectory,
    [string]$InitialPassword
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath $ProjectDirectory).Path
$bootstrap = 'framework/scripts/install-windows-release-pins.cjs'
if (!(Test-Path -LiteralPath (Join-Path $project $bootstrap) -PathType Leaf)) {
    throw 'Generate the project from a template revision containing the Windows runtime.'
}

$git, $mise = & (Join-Path $PSScriptRoot 'Install-FysoNativeTools.ps1') -ToolsDirectory $ToolsDirectory -ArchiveDirectory $ArchiveDirectory
$oldPath = $env:Path
$oldSopsRops = $env:MISE_SOPS_ROPS
$oldAgeKey = $env:SOPS_AGE_KEY_FILE
$oldInitialPassword = $env:FYSO_INITIAL_PASSWORD
Push-Location $project
try {
    $env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$oldPath"
    # Use the pinned SOPS executable, including in profiles without a discoverable home directory.
    $env:MISE_SOPS_ROPS = 'false'
    if ($env:MISE_SOPS_AGE_KEY_FILE) {
        $env:SOPS_AGE_KEY_FILE = $env:MISE_SOPS_AGE_KEY_FILE
    } elseif (!$env:SOPS_AGE_KEY_FILE) {
        $env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
    }
    & $mise trust
    if ($LASTEXITCODE -ne 0) { throw 'Could not trust the generated project.' }
    & $mise exec core:node@24.15.0 -- node $bootstrap
    if ($LASTEXITCODE -ne 0) { throw 'Could not provision the verified Windows release binaries.' }
    & $mise install
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the generated project dependencies.' }
    try {
        if ($InitialPassword) { $env:FYSO_INITIAL_PASSWORD = $InitialPassword }
        & $mise run setup
    } finally {
        $env:FYSO_INITIAL_PASSWORD = $oldInitialPassword
    }
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize project encryption.' }
    & $mise run web-auth:install
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the Windows web login service.' }
} finally {
    $env:Path = $oldPath
    $env:MISE_SOPS_ROPS = $oldSopsRops
    $env:SOPS_AGE_KEY_FILE = $oldAgeKey
    Pop-Location
}
