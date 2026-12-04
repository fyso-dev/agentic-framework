# Windows PowerShell 5.1 forwards the same options as workbench.sh.
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot '../workbench/launch.ts') @args
exit $LASTEXITCODE
