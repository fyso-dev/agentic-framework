# Control a generated Windows process-compose configuration over authenticated loopback.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('up', 'status', 'down', 'logs')][string]$Action,
    [string]$Config,
    [ValidateRange(1024, 65535)][int]$ControlPort,
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_.-]*$')][string]$ProcessName
)

$ErrorActionPreference = 'Stop'
if (!$env:FYSO_ROOT -or !$env:FYSO_DATA) { throw 'Run this command with the Fyso project environment.' }
$install = & mise.exe where 'aqua:F1bonacc1/process-compose'
if ($LASTEXITCODE -ne 0 -or !$install) { throw 'Could not locate the pinned Process Compose installation.' }
$executable = Join-Path $install 'process-compose.exe'
$state = Join-Path $env:FYSO_DATA 'windows-supervisor'
$portFile = Join-Path $state 'port'
$tokenFile = Join-Path $state 'token'

if ($Action -ne 'up') {
    if (!(Test-Path -LiteralPath $portFile -PathType Leaf)) { throw 'This project has no Windows supervisor instance.' }
    $port = [int](Get-Content -LiteralPath $portFile -Raw)
    $client = @('--address', '127.0.0.1', '--port', $port, '--token-file', $tokenFile)
    switch ($Action) {
        'status' { & $executable @client process list }
        'down' { & $executable @client down }
        'logs' {
            if (!$ProcessName) { throw 'Specify a project process with mise run logs <process>.' }
            & $executable @client process logs --follow -- $ProcessName
        }
    }
    if ($LASTEXITCODE -ne 0) { throw "Supervisor $Action failed (exit code $LASTEXITCODE)." }
    if ($Action -eq 'down') {
        Remove-Item -LiteralPath $portFile, $tokenFile
        Remove-Item -LiteralPath (Join-Path $state 'stack.yaml'), (Join-Path $state 'endpoints.json') -ErrorAction SilentlyContinue
    }
    return
}

if (!$Config -or !$ControlPort) { throw 'Specify the generated Windows configuration and its control port.' }
$configPath = (Resolve-Path -LiteralPath $Config).Path
. (Join-Path $PSScriptRoot 'private-directory.ps1')
$null = New-FysoPrivateDirectory $state

# Exclusive creation prevents two concurrent starts from changing each other's credentials.
$reservation = [IO.File]::Open($portFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
try {
    $bytes = [Text.Encoding]::ASCII.GetBytes([string]$ControlPort)
    $reservation.Write($bytes, 0, $bytes.Length)
} finally {
    $reservation.Dispose()
}

$token = [Guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText($tokenFile, $token)
$log = Join-Path $state 'process-compose.log'
$arguments = @('--address', '127.0.0.1', '--port', $ControlPort, '--token-file', $tokenFile,
    '--config', $configPath, '--log-file', $log, '--disable-dotenv', 'up', '--tui=false')
$process = $null
try {
    Push-Location -LiteralPath $env:FYSO_ROOT
    try {
        $supervisorId = & node.exe (Join-Path $PSScriptRoot 'start-windows-supervisor.cjs') $executable $state @arguments
    } finally {
        Pop-Location
    }
    if ($LASTEXITCODE -ne 0) { throw "Could not launch the Windows supervisor. See $log." }
    $process = [Diagnostics.Process]::GetProcessById([int]$supervisorId)
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    while ([DateTime]::UtcNow -lt $deadline -and !$process.HasExited) {
        try {
            $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$ControlPort/processes")
            $request.Proxy = $null
            $request.AllowAutoRedirect = $false
            $request.Timeout = 2000
            $request.Headers['X-PC-Token-Key'] = $token
            $response = $request.GetResponse()
            try {
                if ([int]$response.StatusCode -eq 200) { return }
            } finally {
                $response.Dispose()
            }
        } catch [Net.WebException] {
            if ($_.Exception.Response) { $_.Exception.Response.Dispose() }
        }
        Start-Sleep -Milliseconds 300
    }
    throw "Could not verify this project's Windows supervisor. See $log."
} catch {
    if (!$process -or $process.HasExited) {
        Remove-Item -LiteralPath $portFile, $tokenFile -ErrorAction SilentlyContinue
    }
    throw
} finally {
    if ($process) { $process.Dispose() }
}
