$ErrorActionPreference = 'Stop'
if ($env:FYSO_CONFINE -and $env:FYSO_CONFINE -ne 'off') {
    throw 'The Windows runtime supports FYSO_CONFINE=off. Remove the explicit override to use the Windows default.'
}
if (!$env:FYSO_ROOT -or !$env:FYSO_DATA -or !$env:FYSO_ADMIN_PASSWORD -or !$env:FYSO_ADMIN_USER) {
    throw 'Run mise run setup and check that the project secrets decrypt.'
}
if ($env:FYSO_BIND -and $env:FYSO_BIND -ne '127.0.0.1') { throw 'The gateway must bind to loopback.' }

Write-Warning 'Dagu and OpenMausBot run without an OS sandbox on Windows.'
. (Join-Path $PSScriptRoot 'private-directory.ps1')
$state = New-FysoPrivateDirectory (Join-Path $env:FYSO_DATA 'windows-supervisor')
$config = Join-Path $state 'stack.yaml'
$endpoints = Join-Path $state 'endpoints.json'
$portFile = Join-Path $state 'port'
$tokenFile = Join-Path $state 'token'
$pc = Join-Path $PSScriptRoot 'pc-windows.ps1'

# Extension connection hooks sync with outside services (Fyso Biz), as up.sh runs them: the stack
# works without them and they run again on the next start, so a failed hook is a warning, not a
# failed start.
function Connect-FysoExtensions {
    if (Test-Path -LiteralPath 'project/omb-mcp.json') {
        & node.exe (Join-Path $PSScriptRoot 'managed-mcp.cjs')
        if ($LASTEXITCODE -ne 0) { Write-Warning 'Native MCP restore pending.' }
    }
    & node.exe (Join-Path $PSScriptRoot 'connect-extensions.cjs')
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "An extension's connection step failed (see above). The services are running; it runs again on the next start. 'mise run doctor' to inspect."
    }
}

$lock = [IO.File]::Open((Join-Path $state 'start.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
$startedHere = $false
try {
    if (Test-Path -LiteralPath $portFile) {
        try {
            & $pc status
            & node.exe (Join-Path $PSScriptRoot 'mcp-config.cjs')
            if ($LASTEXITCODE -ne 0) { Write-Warning 'Project MCP configuration needs attention.' }
            Connect-FysoExtensions
            return
        } catch {
            $statusError = $_
            $client = [Net.Sockets.TcpClient]::new()
            try {
                $client.Connect('127.0.0.1', [int](Get-Content -LiteralPath $portFile -Raw))
            } catch {
                $connectionError = $_.Exception.GetBaseException()
                if ($connectionError -is [Net.Sockets.SocketException] -and
                    $connectionError.SocketErrorCode -eq [Net.Sockets.SocketError]::ConnectionRefused) {
                    Remove-Item -LiteralPath $portFile
                    if (Test-Path -LiteralPath $tokenFile) { Remove-Item -LiteralPath $tokenFile }
                } else {
                    throw $statusError
                }
            } finally {
                $client.Dispose()
            }
            if (Test-Path -LiteralPath $portFile) { throw $statusError }
        }
    }
    Remove-Item -LiteralPath $config, $endpoints -ErrorAction SilentlyContinue
    foreach ($task in @('windows-workflows.cjs', 'mcp-config.cjs', 'extensions.cjs check', 'panel-data.cjs config', 'brand.cjs install')) {
        $file, $argument = $task -split ' ', 2
        $arguments = @(Join-Path $PSScriptRoot $file)
        if ($argument) { $arguments += $argument }
        & node.exe @arguments
        if ($LASTEXITCODE -ne 0) { throw "Project preparation failed at $file." }
    }
    if (!$env:FYSO_AUTH_UPSTREAM) {
        & (Join-Path $PSScriptRoot 'install-web-auth.ps1')
        & (Join-Path $PSScriptRoot 'prepare-web-auth.ps1')
    }
    $control = & node.exe (Join-Path $PSScriptRoot 'windows-stack.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not render the Windows supervisor configuration.' }
    $startedHere = $true
    & $pc up -Config $config -ControlPort ([int]$control)
    $port = $env:FYSO_HTTP_PORT
    $domain = $env:FYSO_WEB_DOMAIN
    $deadline = [DateTime]::UtcNow.AddMinutes(4)
    while ([DateTime]::UtcNow -lt $deadline) {
        # Use the same unauthenticated API probe as doctor. Page responses vary by user agent.
        $code = & curl.exe --noproxy '*' -s -o NUL -w '%{http_code}' --max-time 2 -H "Host: panel.${domain}:$port" "http://127.0.0.1:$port/api/denied-probe"
        if ($code -eq '401') {
            & node.exe (Join-Path $PSScriptRoot 'check-web-auth.cjs')
            if ($LASTEXITCODE -eq 0) {
                Write-Host "Panel: http://panel.${domain}:$port"
                Connect-FysoExtensions
                return
            }
        }
        Start-Sleep -Seconds 1
    }
    throw 'Windows gateway did not become ready. Check the project logs.'
} catch {
    if ($startedHere -and (Test-Path -LiteralPath $portFile)) {
        try { & $pc down } catch { Write-Warning 'The Windows supervisor could not be stopped. Check its project log.' }
    }
    if (!(Test-Path -LiteralPath $portFile)) {
        Remove-Item -LiteralPath $config, $endpoints -ErrorAction SilentlyContinue
    }
    throw
} finally {
    $lock.Dispose()
}
