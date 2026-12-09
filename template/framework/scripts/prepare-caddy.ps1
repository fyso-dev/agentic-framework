# Keep the rendered gateway credentials in a private directory.
$ErrorActionPreference = 'Stop'
if (!$env:FYSO_DATA) { throw 'Run this command with the Fyso project environment.' }
. (Join-Path $PSScriptRoot 'private-directory.ps1')
$null = New-FysoPrivateDirectory (Join-Path $env:FYSO_DATA 'caddy')
& node.exe (Join-Path $PSScriptRoot 'prepare-caddy-windows.cjs')
exit $LASTEXITCODE
