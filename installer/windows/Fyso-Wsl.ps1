[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('bootstrap', 'create', 'setup', 'auth', 'up', 'doctor', 'status', 'down')]
    [string]$Action,

    [ValidateNotNullOrEmpty()]
    [string]$Distribution = 'Ubuntu',

    [ValidatePattern('^[a-z][a-z0-9-]{1,30}$')]
    [string]$ProjectSlug = 'my-project',

    [ValidateRange(1030, 65520)]
    [int]$PortBase = 8400,

    [ValidateSet('claude', 'codex', 'pi')]
    [string]$Engine = 'claude'
)

$ErrorActionPreference = 'Stop'
if (($PortBase % 10 -ne 0) -or ($PortBase -eq 8080)) {
    throw 'Choose a multiple of ten other than 8080 for the port base.'
}

$wsl = (Get-Command wsl.exe -CommandType Application).Source
$scriptPath = (Join-Path $PSScriptRoot 'fyso-wsl.sh').Replace('\', '/')
$linuxPath = & $wsl --distribution $Distribution --cd '~' --exec wslpath -a -u $scriptPath
if (($LASTEXITCODE -ne 0) -or (-not $linuxPath)) {
    throw "Could not resolve the script in $Distribution. Check wsl.exe --list --verbose."
}

& $wsl --distribution $Distribution --cd '~' --exec bash -l -- $linuxPath $Action $ProjectSlug $PortBase $Engine
if ($LASTEXITCODE -ne 0) {
    throw "Fyso action '$Action' failed in $Distribution (exit code $LASTEXITCODE)."
}
