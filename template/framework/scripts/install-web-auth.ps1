# Install the pinned Tinyauth binary from the Fyso release.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
foreach ($name in 'FYSO_DATA', 'FYSO_TINYAUTH_VERSION') {
    if (-not [Environment]::GetEnvironmentVariable($name)) {
        throw "$name is required. Run this script from the project with mise exec."
    }
}

function Invoke-Checked {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program exited with code $LASTEXITCODE." }
}

function Test-PeMachine {
    param([string]$Path, [int]$Machine)
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($reader.BaseStream.Length -lt 64 -or $reader.ReadUInt16() -ne 0x5a4d) { return $false }
        $reader.BaseStream.Position = 60
        $offset = $reader.ReadUInt32()
        if ($offset -lt 64 -or $offset -gt ($reader.BaseStream.Length - 6)) { return $false }
        $reader.BaseStream.Position = $offset
        return ($reader.ReadUInt32() -eq 0x4550 -and $reader.ReadUInt16() -eq $Machine)
    } finally {
        $reader.Dispose()
    }
}

$target = switch ([string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
    X64 { @{ GoArch = 'amd64'; Machine = 0x8664 } }
    Arm64 { @{ GoArch = 'arm64'; Machine = 0xaa64 } }
    default { throw 'Tinyauth requires a Windows x64 or ARM64 host.' }
}
$version = $env:FYSO_TINYAUTH_VERSION
$destination = (New-Item (Join-Path $env:FYSO_DATA 'web-auth/bin') -ItemType Directory -Force).FullName
$binary = Join-Path $destination 'tinyauth.exe'
$marker = Join-Path $destination 'version'
if ((Test-Path -LiteralPath $binary -PathType Leaf) -and (Test-Path -LiteralPath $marker -PathType Leaf)) {
    if ((Get-Content -LiteralPath $marker -Raw).Trim() -eq $version -and
        (Test-PeMachine $binary $target.Machine)) { return }
}

$stage = (New-Item (Join-Path $destination ([Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
$asset = "tinyauth-v$version-windows-$($target.GoArch).exe"
$candidate = Join-Path $stage $asset
try {
    Invoke-Checked 'node.exe' @((Join-Path $PSScriptRoot 'download-tinyauth.cjs'), $version, $stage, $asset)
    if (!(Test-PeMachine $candidate $target.Machine)) { throw 'The Tinyauth executable does not match the host architecture.' }
    if (Test-Path -LiteralPath $binary -PathType Leaf) {
        [IO.File]::Replace($candidate, $binary, (Join-Path $stage 'previous.exe'))
    } else {
        [IO.File]::Move($candidate, $binary)
    }
    [IO.File]::WriteAllText($marker, $version)
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
