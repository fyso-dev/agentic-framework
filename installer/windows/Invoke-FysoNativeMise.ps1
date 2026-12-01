$ErrorActionPreference = 'Stop'
$git, $mise = & (Join-Path $PSScriptRoot 'Install-FysoNativeTools.ps1')
$env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$env:Path"
$env:MISE_SOPS_ROPS = 'false'
if ($env:MISE_SOPS_AGE_KEY_FILE) {
    $env:SOPS_AGE_KEY_FILE = $env:MISE_SOPS_AGE_KEY_FILE
} elseif (!$env:SOPS_AGE_KEY_FILE) {
    $env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
}
if ($args.Count -eq 2 -and $args[0] -eq 'run' -and $args[1] -eq 'up') {
    # The background Windows supervisor can keep mise's task output pipes open.
    & $mise run --raw up
} else {
    & $mise @args
}
exit $LASTEXITCODE
