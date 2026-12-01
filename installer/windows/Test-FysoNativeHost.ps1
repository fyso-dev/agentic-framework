[CmdletBinding()]
param(
    [ValidateRange(1030, 65520)]
    [int]$PortBase = 8400
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'Run this diagnostic on Windows.'
}
if (($PortBase % 10 -ne 0) -or ($PortBase -eq 8080)) {
    throw 'Choose a multiple of ten other than 8080 for the port base.'
}

$architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
Write-Host "Windows architecture $architecture"

foreach ($name in @('git.exe', 'mise.exe', 'node.exe', 'dagu.exe', 'process-compose.exe', 'caddy.exe', 'tinyauth.exe')) {
    $command = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    [pscustomobject]@{
        Check = $name
        Result = if ($command) { 'On PATH' } else { 'Missing from PATH' }
    }
}

# Hold successful binds until the entire block has been checked.
$listeners = @()
try {
    foreach ($port in $PortBase..($PortBase + 9)) {
        $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
        $listener.ExclusiveAddressUse = $true
        try {
            $listener.Start()
            $listeners += $listener
            $result = 'Available'
        } catch {
            $socketError = $_.Exception.GetBaseException()
            if ($socketError -isnot [System.Net.Sockets.SocketException]) { throw }
            $result = [string]$socketError.SocketErrorCode
        }
        [pscustomobject]@{ Check = "TCP 127.0.0.1:$port"; Result = $result }
    }
} finally {
    foreach ($listener in $listeners) { $listener.Stop() }
}
