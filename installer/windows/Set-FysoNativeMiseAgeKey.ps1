[CmdletBinding()]
param([Parameter(Mandatory)][string]$ProjectDirectory)

$ErrorActionPreference = 'Stop'
$key = $env:MISE_SOPS_AGE_KEY_FILE
if (!$key) { $key = $env:SOPS_AGE_KEY_FILE }
if (!$key) {
    $profilePath = [Environment]::GetFolderPath('UserProfile')
    if (!$profilePath) {
        throw 'Windows could not locate the user profile. Run Fyso as the installation owner or configure MISE_SOPS_AGE_KEY_FILE.'
    }
    $key = Join-Path $profilePath '.config/mise/age.txt'
}
$key = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($key)

if (Test-Path -LiteralPath (Join-Path $ProjectDirectory 'secrets.enc.yaml') -PathType Leaf) {
    try {
        $stream = [IO.File]::OpenRead($key)
        $stream.Dispose()
    } catch {
        throw 'Cannot open the age key for this Fyso project. Run Fyso as the Windows user who initialized it and restore the original key if it is missing.'
    }
}

$env:MISE_SOPS_AGE_KEY_FILE = $key
$env:SOPS_AGE_KEY_FILE = $key
