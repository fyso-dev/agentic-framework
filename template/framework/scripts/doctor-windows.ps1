$ErrorActionPreference = 'Stop'
$failed = 0
foreach ($setting in 'FYSO_ADMIN_PASSWORD', 'FYSO_ADMIN_USER', 'FYSO_ROOT', 'FYSO_DATA') {
    if (![Environment]::GetEnvironmentVariable($setting)) {
        Write-Host "Missing $setting. Run mise run setup and check your age key."
        $failed++
    }
}
if ($env:FYSO_ADMIN_PASSWORD -eq 'admin') {
    Write-Host 'Rotate the default technical credential before running this project.'
    $failed++
}
if (!$env:FYSO_AUTH_UPSTREAM -and !$env:FYSO_AUTH_USERS) {
    Write-Host 'Local web users are missing. Run mise run setup.'
    $failed++
}
if ($env:FYSO_BIND -and $env:FYSO_BIND -ne '127.0.0.1') {
    Write-Host 'The gateway must bind to loopback.'
    $failed++
}
if ($env:OPENMAUSBOT_URL -ne "http://127.0.0.1:$env:FYSO_OMB_PORT") {
    Write-Host 'OpenMausBot is not explicitly targeted at this project.'
    $failed++
}
if ($env:FYSO_DATA -and !$env:FYSO_CONNECTOR_SETUP_PORT) {
    $state = Join-Path $env:FYSO_DATA 'windows-supervisor/endpoints.json'
    if (Test-Path -LiteralPath $state -PathType Leaf) {
        $env:FYSO_CONNECTOR_SETUP_PORT = (Get-Content -LiteralPath $state -Raw | ConvertFrom-Json).connector
    }
}

foreach ($service in 'web-auth', 'dagu', 'omb', 'connector-setup') {
    & node.exe (Join-Path $PSScriptRoot 'health-windows.cjs') $service
    if ($LASTEXITCODE -eq 0) { Write-Host "$service ready" }
    else { Write-Host "$service unavailable"; $failed++ }
}
& node.exe (Join-Path $PSScriptRoot 'check-web-auth.cjs')
if ($LASTEXITCODE -ne 0) { $failed++ }

# Each extension's check through its launcher, as doctor.sh runs them: one `<ok|failed> <file>` line each.
foreach ($line in @(& node.exe (Join-Path $PSScriptRoot 'extensions.cjs') doctors)) {
    $state, $check = "$line" -split ' ', 2
    if ($state -eq 'ok') { Write-Host "$check ok" } else { Write-Host "$check failed"; $failed++ }
}

if (Get-Command claude -ErrorAction SilentlyContinue) {
    foreach ($line in @(& node.exe (Join-Path $PSScriptRoot 'claude-trust.cjs'))) { Write-Host $line }
}

if ($env:FYSO_WEB_SCHEME -eq 'https') {
    & node.exe (Join-Path $PSScriptRoot 'gateway-probe.cjs')
    if ($LASTEXITCODE -ne 0) { $failed++ }
}

Write-Host 'Windows runtime checks cover service readiness and the web login boundary.'
exit ([int]($failed -gt 0))
