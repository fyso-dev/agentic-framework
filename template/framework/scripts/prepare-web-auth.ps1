# Prepare the private configuration before the supervisor starts Tinyauth directly.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
foreach ($name in 'FYSO_ROOT', 'FYSO_DATA', 'FYSO_WEB_DOMAIN', 'FYSO_HTTP_PORT', 'FYSO_AUTH_PORT', 'FYSO_AUTH_USERS') {
    if (-not [Environment]::GetEnvironmentVariable($name)) {
        throw "$name is required. Start the service with the generated project environment."
    }
}
if ($env:FYSO_BIND -and $env:FYSO_BIND -ne '127.0.0.1') {
    throw 'The local web login requires a loopback gateway.'
}

$binary = Join-Path $env:FYSO_DATA 'web-auth/bin/tinyauth.exe'
if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
    throw 'Run mise run web-auth:install first.'
}

. (Join-Path $PSScriptRoot 'private-directory.ps1')
$null = New-FysoPrivateDirectory (Join-Path $env:FYSO_DATA 'web-auth/runtime')

$render = Join-Path $env:FYSO_ROOT 'framework/scripts/web-auth-config.cjs'
& node.exe $render
if ($LASTEXITCODE -ne 0) { throw "Tinyauth config rendering failed (exit code $LASTEXITCODE)." }
