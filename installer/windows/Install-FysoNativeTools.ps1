[CmdletBinding()]
param(
    [string]$ToolsDirectory,
    [string]$ArchiveDirectory
)

$ErrorActionPreference = 'Stop'
if (!$ToolsDirectory) {
    $ToolsDirectory = if ($env:FYSO_HOME) { Join-Path $env:FYSO_HOME 'tools' }
    else { Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Fyso\tools' }
}
$windowsBuild = [Environment]::OSVersion.Version.Build
$architecture = [string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
if ($env:OS -ne 'Windows_NT' -or $windowsBuild -lt 19045 -or ($windowsBuild -lt 22000 -and $architecture -ne 'X64')) {
    throw 'Fyso requires Windows 10 22H2 (x64) or Windows 11 or newer.'
}

$gitVersion = '2.56.1'
$miseVersion = '2026.11.2'
switch ([string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
    X64 {
        $gitPlatform = '64-bit'
        $gitHash = '4a92850b6e917da4fd010669b614b55dccf5b0ec333a534cc4be4700dfefdafd'
        $misePlatform = 'x64'
        $miseHash = '07a552fd755664057bc58cd4fabb8a9fedde77d6b68fcbc81b23714ac0ca034a'
    }
    Arm64 {
        if ($windowsBuild -lt 22000) { throw 'Fyso on ARM64 requires Windows 11 or newer.' }
        $gitPlatform = 'arm64'
        $gitHash = '96571e442e90523a90e5fd8661b4c4e43bc192910f3c6db938816e6955b4cc8c'
        $misePlatform = 'arm64'
        $miseHash = '7f985846540b451fe4257be611bcc8f03c446d07063846ba6534b9385f192a23'
    }
    default { throw 'Fyso requires a Windows x64 or ARM64 host.' }
}

$gitArchive = "MinGit-$gitVersion-$gitPlatform.zip"
$miseArchive = "mise-v$miseVersion-windows-$misePlatform.zip"
$tools = @(
    @{
        Archive = $gitArchive
        Hash = $gitHash
        Url = "https://github.com/git-for-windows/git/releases/download/v$gitVersion.windows.1/$gitArchive"
        Folder = "git-$gitVersion-$gitPlatform"
        Executable = 'cmd\git.exe'
    }
    @{
        Archive = $miseArchive
        Hash = $miseHash
        Url = "https://github.com/jdx/mise/releases/download/v$miseVersion/$miseArchive"
        Folder = "mise-$miseVersion-$misePlatform"
        Executable = 'mise\bin\mise.exe'
    }
)

$root = (New-Item -Path $ToolsDirectory -ItemType Directory -Force).FullName
foreach ($tool in $tools) {
    $destination = Join-Path $root $tool.Folder
    $executable = Join-Path $destination $tool.Executable
    if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) {
        if (Test-Path -LiteralPath $destination) {
            throw "Incomplete tool directory at $destination. Choose another tools directory."
        }
        $stage = Join-Path $root ([Guid]::NewGuid().ToString('N'))
        $null = New-Item -Path $stage -ItemType Directory
        try {
            $payload = Join-Path $stage 'payload'
            $bundled = if ($env:FYSO_RUNTIME_BUNDLE) { Join-Path $env:FYSO_RUNTIME_BUNDLE "bootstrap/$($tool.Folder)" }
            if ($bundled -and (Test-Path -LiteralPath $bundled -PathType Container)) {
                Copy-Item -LiteralPath $bundled -Destination $payload -Recurse
            } else {
                if ($ArchiveDirectory) {
                    $archive = Join-Path $ArchiveDirectory $tool.Archive
                } else {
                    $archive = Join-Path $stage $tool.Archive
                    Invoke-WebRequest -UseBasicParsing -Uri $tool.Url -OutFile $archive
                }
                if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $tool.Hash) {
                    throw "Checksum mismatch for $($tool.Archive)."
                }
                Expand-Archive -LiteralPath $archive -DestinationPath $payload
            }
            if (-not (Test-Path -LiteralPath (Join-Path $payload $tool.Executable) -PathType Leaf)) {
                throw "Expected executable missing from $($tool.Archive)."
            }
            [System.IO.Directory]::Move($payload, $destination)
        } finally {
            Remove-Item -LiteralPath $stage -Recurse -Force
        }
    }
    $executable
}
