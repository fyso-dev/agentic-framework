[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProjectDirectory,
    [string]$ToolsDirectory,
    [string]$ArchiveDirectory,
    [string]$InitialPassword
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath $ProjectDirectory).Path
$bootstrap = 'framework/scripts/install-windows-release-pins.cjs'
if (!(Test-Path -LiteralPath (Join-Path $project $bootstrap) -PathType Leaf)) {
    throw 'Generate the project from a template revision containing the Windows runtime.'
}

$git, $mise = & (Join-Path $PSScriptRoot 'Install-FysoNativeTools.ps1') -ToolsDirectory $ToolsDirectory -ArchiveDirectory $ArchiveDirectory
$oldPath = $env:Path
$oldSopsRops = $env:MISE_SOPS_ROPS
$oldAgeKey = $env:SOPS_AGE_KEY_FILE
$oldFrameworkPython = $env:FYSO_FRAMEWORK_PYTHON
$oldInitialPassword = $env:FYSO_INITIAL_PASSWORD
Push-Location $project
try {
    $env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$oldPath"
    # Use the pinned SOPS executable, including in profiles without a discoverable home directory.
    $env:MISE_SOPS_ROPS = 'false'
    if ($env:MISE_SOPS_AGE_KEY_FILE) {
        $env:SOPS_AGE_KEY_FILE = $env:MISE_SOPS_AGE_KEY_FILE
    } elseif (!$env:SOPS_AGE_KEY_FILE) {
        $env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
    }
    & $mise trust
    if ($LASTEXITCODE -ne 0) { throw 'Could not trust the generated project.' }
    if ($env:FYSO_RUNTIME_BUNDLE) {
        $bundle = $env:FYSO_RUNTIME_BUNDLE
        $manifest = Get-Content -LiteralPath (Join-Path $bundle 'runtime.json') -Raw | ConvertFrom-Json
        $python = Join-Path $bundle $manifest.python.executable
        $env:FYSO_FRAMEWORK_PYTHON = $python
        & $python $env:FYSO_RUNTIME_HELPER link $bundle $mise
        if ($LASTEXITCODE -ne 0) { throw 'Could not link the bundled Windows runtime tools.' }
        & $python $env:FYSO_RUNTIME_HELPER web-auth $bundle $project $mise
        if ($LASTEXITCODE -ne 0) { throw 'Could not install the bundled Windows web login.' }
        if (Test-Path -LiteralPath (Join-Path $project '.miserc.toml') -PathType Leaf) {
            & $mise install
            if ($LASTEXITCODE -ne 0) { throw 'Could not install the generated project profiles.' }
        }
    } else {
        & $mise exec core:node@24.15.0 -- node $bootstrap
        if ($LASTEXITCODE -ne 0) { throw 'Could not provision the verified Windows release binaries.' }
        # A download mise could not open as an archive ("failed to open zip archive", measured on the
        # x64 runner in 3 of 5 first creates, always one tool) fails the whole install, and the same
        # install passes again at once. This matches jdx/mise#16284 (GitHub's CDN answering status 618
        # with a short body, kept as the file up to mise 2026.11.16). Say what the download held, drop
        # it and try again, three times at most: a cache file is all that is removed.
        $downloads = Join-Path $(if ($env:MISE_DATA_DIR) { $env:MISE_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'mise' }) 'downloads'
        for ($attempt = 1; ; $attempt++) {
            & $mise install
            if ($LASTEXITCODE -eq 0) { break }
            if ($attempt -ge 3) { throw 'Could not install the generated project dependencies.' }
            Get-ChildItem -LiteralPath $downloads -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
                $head = [byte[]]::new(4)
                $stream = [IO.File]::Open($_.FullName, 'Open', 'Read', 'ReadWrite')
                try { $read = $stream.Read($head, 0, 4) } finally { $stream.Dispose() }
                Write-Host "mise download left after a failed install: $($_.Name), $($_.Length) bytes, starts $([BitConverter]::ToString($head, 0, $read))"
            }
            Remove-Item -LiteralPath $downloads -Recurse -Force -ErrorAction SilentlyContinue
            Write-Host "mise install failed (attempt $attempt of 3); trying again."
        }
    }
    try {
        if ($InitialPassword) { $env:FYSO_INITIAL_PASSWORD = $InitialPassword }
        & $mise run setup
    } finally {
        $env:FYSO_INITIAL_PASSWORD = $oldInitialPassword
    }
    if ($LASTEXITCODE -ne 0) { throw 'Could not initialize project encryption.' }
    & $mise run web-auth:install
    if ($LASTEXITCODE -ne 0) { throw 'Could not install the Windows web login service.' }
} finally {
    $env:Path = $oldPath
    $env:FYSO_FRAMEWORK_PYTHON = $oldFrameworkPython
    $env:MISE_SOPS_ROPS = $oldSopsRops
    $env:SOPS_AGE_KEY_FILE = $oldAgeKey
    Pop-Location
}
