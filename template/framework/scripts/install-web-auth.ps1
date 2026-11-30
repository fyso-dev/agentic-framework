# Build the pinned, unmodified Tinyauth source for Windows using the upstream lockfiles.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
foreach ($name in 'FYSO_DATA', 'FYSO_TINYAUTH_VERSION', 'FYSO_TINYAUTH_SHA256', 'FYSO_TINYAUTH_GO', 'FYSO_TINYAUTH_PNPM') {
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

$go = "core:go@$env:FYSO_TINYAUTH_GO"
$build = (New-Item (Join-Path $destination ([Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
$archive = Join-Path $build 'source.tar.gz'
$source = (New-Item (Join-Path $build 'source') -ItemType Directory).FullName
$candidate = Join-Path $build 'tinyauth.exe'
$previousGo = @{
    CGO_ENABLED = $env:CGO_ENABLED
    GOOS = $env:GOOS
    GOARCH = $env:GOARCH
    GOTOOLCHAIN = $env:GOTOOLCHAIN
}
try {
    Invoke-Checked 'node.exe' @((Join-Path $PSScriptRoot 'download-tinyauth.cjs'), $version, $archive)
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $env:FYSO_TINYAUTH_SHA256) {
        throw 'Tinyauth source checksum mismatch.'
    }
    Invoke-Checked (Join-Path $env:SystemRoot 'System32\tar.exe') @('-xzf', $archive, '-C', $source, '--strip-components=1')
    Invoke-Checked 'mise.exe' @('install', $go)
    Push-Location (Join-Path $source 'frontend')
    try {
        $package = Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json
        if ($package.packageManager -ne "pnpm@$env:FYSO_TINYAUTH_PNPM") {
            throw 'Tinyauth frontend package manager does not match the pin.'
        }
        Invoke-Checked 'corepack.cmd' @('pnpm', 'install', '--frozen-lockfile')
        Invoke-Checked 'corepack.cmd' @('pnpm', 'run', 'build')
    } finally {
        Pop-Location
    }
    Copy-Item -LiteralPath (Join-Path $source 'frontend/dist') -Destination (Join-Path $source 'internal/assets/dist') -Recurse
    $env:CGO_ENABLED = '0'
    $env:GOOS = 'windows'
    $env:GOARCH = $target.GoArch
    $env:GOTOOLCHAIN = 'local'
    Push-Location $source
    try {
        $flags = "-s -w -X github.com/tinyauthapp/tinyauth/internal/model.Version=$version"
        Invoke-Checked 'mise.exe' @('exec', $go, '--', 'go', 'build', '-trimpath', '-tags', 'nomsgpack', '-ldflags', $flags, '-o', $candidate, './cmd/tinyauth')
    } finally {
        Pop-Location
    }
    if (!(Test-PeMachine $candidate $target.Machine)) { throw 'The compiled Tinyauth image does not match the target architecture.' }
    if (Test-Path -LiteralPath $binary -PathType Leaf) {
        [IO.File]::Replace($candidate, $binary, (Join-Path $build 'previous.exe'))
    } else {
        [IO.File]::Move($candidate, $binary)
    }
    [IO.File]::WriteAllText($marker, $version)
} finally {
    foreach ($name in $previousGo.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousGo[$name])
    }
    # Windows PowerShell cannot delete some of pnpm's long dependency paths.
    $cleanup = @'
const fs = require('node:fs');
const path = require('node:path');
const parent = path.resolve(process.argv[1]);
const stage = path.resolve(process.argv[2]);
if (path.dirname(stage) !== parent || !/^[0-9a-f]{32}$/.test(path.basename(stage))) {
  throw Error('Unexpected Tinyauth build directory.');
}
fs.rmSync(stage, {recursive: true, force: true, maxRetries: 3});
'@
    & node.exe -e $cleanup $destination $build
    if ($LASTEXITCODE -ne 0) { Write-Warning "Could not remove the Tinyauth build directory: $build" }
}
