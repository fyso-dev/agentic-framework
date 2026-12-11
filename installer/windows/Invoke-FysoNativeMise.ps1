$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'Set-FysoNativeMiseAgeKey.ps1') -ProjectDirectory $PWD.Path
$git, $mise = & (Join-Path $PSScriptRoot 'Install-FysoNativeTools.ps1')
$env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$env:Path"
$env:MISE_SOPS_ROPS = 'false'
if ($args.Count -eq 2 -and $args[0] -eq 'run' -and $args[1] -eq 'up') {
    # The background Windows supervisor can keep mise's task output pipes open.
    & $mise run --raw up
} else {
    & $mise @args
}
exit $LASTEXITCODE
