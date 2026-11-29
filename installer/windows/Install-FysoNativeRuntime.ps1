[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProjectDirectory,
    [string]$ToolsDirectory = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Fyso\tools'),
    [string]$ArchiveDirectory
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
Push-Location $project
try {
    $env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$oldPath"
    # Use the pinned SOPS executable, including in profiles without a discoverable home directory.
    $env:MISE_SOPS_ROPS = 'false'
    & $mise trust
    if ($LASTEXITCODE -ne 0) { throw 'Could not trust the generated project.' }
    & $mise exec core:node@24.15.0 -- node $bootstrap
    if ($LASTEXITCODE -ne 0) { throw 'Could not provision the verified Windows release binaries.' }
    & $mise install
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the generated project dependencies.' }
    & $mise run setup
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize project encryption.' }
    & $mise run web-auth:install
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the Windows web login service.' }
} finally {
    $env:Path = $oldPath
    $env:MISE_SOPS_ROPS = $oldSopsRops
    Pop-Location
}
