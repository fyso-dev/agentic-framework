[CmdletBinding()]
param([Parameter(Mandatory)][string]$CancelFile)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$phase = 'prepare'

function Write-Event($kind, $fields) {
    $fields.fyso = $kind
    [Console]::WriteLine(($fields | ConvertTo-Json -Compress))
}

function Stop-IfCancelled {
    if (Test-Path -LiteralPath $CancelFile) {
        Write-Event result @{phase = $phase; outcome = 'cancelled'}
        exit 130
    }
}

function Test-PortBlock([int]$port, $excluded) {
    if ($port -lt 1030 -or $port -gt 65520 -or $port % 10 -ne 0 -or $port -eq 8080) { return $false }
    $listeners = @()
    try {
        foreach ($number in $port..([Math]::Min(65535, $port + 19))) {
            if ($number -in $excluded -or $number -in (8799, 18799, 28799)) { return $false }
            $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, $number)
            $listener.ExclusiveAddressUse = $true
            $listener.Start()
            $listeners += $listener
        }
        return $true
    } catch [Net.Sockets.SocketException] {
        return $false
    } finally {
        foreach ($listener in $listeners) { $listener.Stop() }
    }
}

try {
    $request = [Console]::ReadLine() | ConvertFrom-Json
    Stop-IfCancelled
    if ([Environment]::OSVersion.Version.Build -lt 22000) { throw 'Fyso requires Windows 11 or newer.' }
    $parent = [IO.Path]::GetFullPath($request.folder)
    if ($parent.StartsWith('\\')) { throw 'Choose a folder on a local Windows drive.' }
    # A canary desktop app (D114) sends its own port range; others look from 8400 to 9900.
    $first, $end = 8400, 9900
    if ($null -ne $request.port_range) {
        $first, $end = [int]$request.port_range[0], [int]$request.port_range[1]
        if (@($request.port_range).Count -ne 2 -or $first -lt 1030 -or $first -ge $end -or $end -gt 65540 -or $first % 10 -ne 0) {
            throw 'Invalid project port range.'
        }
    }
    $port = [int]$request.port
    if (!$port) {
        for ($port = $first; $port -lt $end; $port += 20) {
            if (Test-PortBlock $port $request.excluded_ports) { break }
        }
        if ($port -ge $end) { throw 'No project port block is available.' }
    } elseif (!(Test-PortBlock $port $request.excluded_ports)) {
        throw "Project port block $port is unavailable."
    }
    $slug = ($request.name.Normalize([Text.NormalizationForm]::FormD) -replace '\p{Mn}', '').ToLowerInvariant()
    $slug = ($slug -replace '[^a-z0-9]+', '-').Trim('-')
    if ($slug -notmatch '^[a-z]' -or $slug -match '^(con|prn|aux|nul|com[0-9]|lpt[0-9])$') { $slug = "fyso-$slug" }
    if ($slug.Length -lt 2) { $slug += '-project' }
    $base = $slug.Substring(0, [Math]::Min(31, $slug.Length)).TrimEnd('-')
    $slug = $base
    for ($i = 2; Test-Path -LiteralPath (Join-Path $parent $slug); $i++) {
        $suffix = "-$i"
        $slug = $base.Substring(0, [Math]::Min($base.Length, 31 - $suffix.Length)) + $suffix
    }
    $folder = Join-Path $parent $slug
    $source = $request.source -replace '^gh:([^/]+/[^/]+)$', 'https://github.com/$1.git'
    $env:MISE_YES = '1'
    Write-Event target @{folder = $folder; slug = $slug; port = $port; url = "http://panel.$slug-${port}.localhost:$port"}
    $phase = 'workflow'
    Write-Event phase @{phase = $phase}
    # Step events use the existing Dagu log shape.
    [Console]::WriteLine('{"msg":"Step started","step":"generate"}')
    & (Join-Path $PSScriptRoot 'New-FysoNativeProject.ps1') -ProjectSlug $slug -ProjectName $request.name `
        -AdminUser $request.admin -PortBase $port -Destination $folder -Engine $request.engine `
        -TemplateSource $source -TemplateRef $request.ref
    Stop-IfCancelled
    [Console]::WriteLine('{"msg":"Step started","step":"setup"}')
    & (Join-Path $PSScriptRoot 'Install-FysoNativeRuntime.ps1') -ProjectDirectory $folder -InitialPassword $request.password
    $phase = 'registered'
    Write-Event phase @{phase = $phase}
    Stop-IfCancelled
    $mise = Join-Path $PSScriptRoot 'Invoke-FysoNativeMise.ps1'
    Set-Location -LiteralPath $folder
    [Console]::WriteLine('{"msg":"Step started","step":"start"}')
    & $mise run up
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the native Windows runtime.' }
    Stop-IfCancelled
    $phase = 'doctor'
    Write-Event phase @{phase = $phase}
    & $mise run doctor
    if ($LASTEXITCODE -ne 0) { throw 'The native Windows runtime failed its health checks.' }
    Stop-IfCancelled
    Write-Event result @{phase = $phase; outcome = 'done'}
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    Write-Event result @{phase = $phase; outcome = 'failed'}
    exit 1
}
