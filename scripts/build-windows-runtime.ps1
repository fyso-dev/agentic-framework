[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('x64', 'arm64')][string]$Architecture,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$IncludePreviewAssets
)
$ErrorActionPreference = 'Stop'
if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() -ne $Architecture) {
    throw "Run the bundler on Windows $Architecture."
}

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$output = (New-Item -ItemType Directory -Force $OutputDirectory).FullName
$stage = (New-Item -ItemType Directory (Join-Path $env:RUNNER_TEMP ('fyso-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)))).FullName
$tar = Join-Path $env:SystemRoot 'System32/tar.exe'

function Invoke-Checked {
    param([string]$program, [string[]]$arguments)
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program exited with $LASTEXITCODE." }
}

function Copy-Tree($source, $destination) {
    & robocopy.exe $source $destination /E /XJ /SL /NFL /NDL /NJH /NJS /NP /R:1 /W:1
    if ($LASTEXITCODE -ge 8) { throw "Could not stage $source (robocopy $LASTEXITCODE)." }
}

function Copy-Template($destination) {
    Copy-Tree (Join-Path $repo 'template') $destination
    # Git symlinks (the project's framework workflows) ship as their target text, which Windows
    # startup turns into workflows (windows-workflows.cjs). A runner checkout with real links
    # loses them in the copy, so write each one from Git itself.
    $index = [string](& $git -C $repo ls-files -s -z -- template)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot list the template in Git.' }
    $links = @($index -split "`0" | Where-Object { $_ -like '120000 *' })
    if (!$links) { throw 'The template has no Git symlinks; expected the framework workflow links.' }
    foreach ($entry in $links) {
        $meta, $path = $entry -split "`t", 2
        $target = [string](& $git -C $repo cat-file blob ($meta -split ' ')[1])
        if ($LASTEXITCODE -ne 0 -or !$target) { throw "Cannot read the Git link $path." }
        $file = Join-Path $destination $path.Substring('template/'.Length)
        # Delete removes a copied link itself (never its target) and ignores a missing file.
        [IO.File]::Delete($file)
        [IO.File]::WriteAllText($file, $target)
    }
    Write-Host "Template links written as text: $($links.Count)"
}

function Bundle-Path($path) {
    return [IO.Path]::GetRelativePath($payload, $path).Replace('\', '/')
}

try {
    $payload = (New-Item -ItemType Directory (Join-Path $stage 'bundle')).FullName
    $env:MISE_DATA_DIR = Join-Path $stage 'mise'
    $env:MISE_CACHE_DIR = Join-Path $stage 'cache'
    $env:MISE_CONFIG_DIR = Join-Path $stage 'config'
    $env:MISE_YES = '1'
    $env:MISE_NPM_PACKAGE_MANAGER = 'npm'
    $env:npm_config_audit = 'false'
    $env:npm_config_fund = 'false'

    $git, $mise = & (Join-Path $repo 'installer/windows/Install-FysoNativeTools.ps1') -ToolsDirectory (Join-Path $payload 'bootstrap')
    $env:PATH = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$env:PATH"
    $pins = Get-Content -LiteralPath (Join-Path $repo 'template/mise.toml.jinja') -Raw
    $tools = [regex]::Match($pins, '(?ms)^\[tools\]\r?\n(.*?)(?=^\[|\z)').Groups[1].Value
    $specs = @([regex]::Matches($tools, '(?m)^"([^"]+)"\s*=\s*"([^"]+)"') | ForEach-Object {
        "$($_.Groups[1].Value)@$($_.Groups[2].Value)"
    })
    $nodeSpec = @($specs | Where-Object { $_ -like 'core:node@*' })[0]
    $uvSpec = @($specs | Where-Object { $_ -like 'aqua:astral-sh/uv@*' })[0]
    $tinyauthVersion = [regex]::Match($pins, '(?m)^FYSO_TINYAUTH_VERSION = "([0-9.]+)"').Groups[1].Value
    if (!$nodeSpec -or !$uvSpec -or !$tinyauthVersion) { throw 'Missing runtime version pins.' }

    $config = Join-Path $stage 'mise.toml'
    [IO.File]::WriteAllText($config, "[tools]`n$tools")
    Push-Location $stage
    try {
        Invoke-Checked $mise @('trust', $config)
        Invoke-Checked $mise @('install', $nodeSpec)
        $node = (& $mise which node).Trim()
        Invoke-Checked $node @((Join-Path $repo 'template/framework/scripts/install-windows-release-pins.cjs'))
        for ($attempt = 1; ; $attempt++) {
            & $mise install
            if ($LASTEXITCODE -eq 0) { break }
            if ($attempt -eq 3) { throw 'Could not install the pinned Windows toolset.' }
            Remove-Item -LiteralPath (Join-Path $env:MISE_DATA_DIR 'downloads') -Recurse -Force -ErrorAction SilentlyContinue
        }
        $toolIndex = [ordered]@{}
        foreach ($spec in $specs) {
            $installed = (& $mise where $spec).Trim()
            if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $installed -PathType Container)) { throw "Could not locate $spec." }
            $id = ($spec -replace '[^a-zA-Z0-9.-]', '_')
            $destination = Join-Path $payload "tools/$id"
            Copy-Tree $installed $destination
            $toolIndex[$spec] = Bundle-Path $destination
        }

        $env:UV_PYTHON_INSTALL_DIR = Join-Path $stage 'managed-python'
        $env:UV_CACHE_DIR = Join-Path $stage 'uv-cache'
        $pythonVersion = '3.12.7'
        # The existing Windows pin has no ARM64 build in uv's catalogue.
        $pythonRequest = "cpython-$pythonVersion-windows-x86_64-none"
        $copierVersion = '9.19.1'
        $uv = (& $mise which uv).Trim()
        Invoke-Checked $uv @('python', 'install', $pythonRequest)
        $python = (& $uv python find --python-preference only-managed $pythonRequest).Trim()
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Pinned Python is missing.' }
        $pythonHome = Join-Path $payload 'python'
        Copy-Tree (Split-Path -Parent $python) $pythonHome
        $bundledPython = Join-Path $pythonHome 'python.exe'
        $copierPackages = Join-Path $payload 'copier'
        Invoke-Checked $uv @('pip', 'install', '--python', $bundledPython, '--target', $copierPackages, '--only-binary', ':all:', "copier==$copierVersion")
        # Run via the explicit Python and module path. Console launchers from pip may embed a build path.
        $env:PYTHONPATH = $copierPackages
        Invoke-Checked $bundledPython @('-m', 'copier', '--version')
        Remove-Item Env:PYTHONPATH

        $auth = (New-Item -ItemType Directory (Join-Path $payload 'tinyauth')).FullName
        $goArch = if ($Architecture -eq 'x64') { 'amd64' } else { 'arm64' }
        $asset = "tinyauth-v$tinyauthVersion-windows-$goArch.exe"
        Invoke-Checked $node @((Join-Path $repo 'template/framework/scripts/download-tinyauth.cjs'), $tinyauthVersion, $auth, $asset, 'LICENSE')
        Invoke-Checked (Join-Path $auth $asset) @('version')
    } finally {
        Pop-Location
    }

    $revision = (& $git -C $repo rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or $revision -notmatch '^[a-f0-9]{40}$') { throw 'Cannot resolve the framework revision.' }
    $source = (New-Item -ItemType Directory (Join-Path $payload 'template-source')).FullName
    Copy-Template (Join-Path $source 'template')
    Copy-Item -LiteralPath (Join-Path $repo 'copier.yml') -Destination $source
    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination (Join-Path $payload 'LICENSE')
    $manifest = [ordered]@{
        schemaVersion = 1
        platform = 'windows'
        architecture = $Architecture
        frameworkRevision = $revision
        tools = $toolIndex
        git = Bundle-Path $git
        mise = Bundle-Path $mise
        python = @{executable = 'python/python.exe'; version = $pythonVersion; architecture = 'x64'}
        copier = @{version = $copierVersion; modulePath = 'copier'}
        template = 'template-source'
        tinyauth = @{version = $tinyauthVersion; executable = "tinyauth/$asset"; source = "https://github.com/fyso-dev/agentic-framework/releases/tag/tinyauth-v$tinyauthVersion"}
    }
    $frameworkOutput = Join-Path $payload 'archives'
    $oldPythonPath = $env:PYTHONPATH
    try {
        $env:PYTHONPATH = $copierPackages
        Invoke-Checked $bundledPython @((Join-Path $repo 'scripts/build-framework.py'), $revision, $frameworkOutput)
    } finally {
        $env:PYTHONPATH = $oldPythonPath
    }
    $frameworkHash, $frameworkAsset = (Get-Content -LiteralPath (Join-Path $frameworkOutput 'SHA256SUMS') -Raw).Trim() -split '\s+'
    if ($IncludePreviewAssets) {
        Copy-Item -LiteralPath (Join-Path $frameworkOutput $frameworkAsset) -Destination $output
        Copy-Item -LiteralPath (Join-Path $auth $asset) -Destination $output
        Copy-Item -LiteralPath (Join-Path $auth 'LICENSE') -Destination (Join-Path $output 'Tinyauth-LICENSE')
    }
    $manifest.framework = @{version = $revision; sha256 = $frameworkHash; path = "archives/$frameworkAsset"}
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $payload 'runtime.json')
    Invoke-Checked $bundledPython @((Join-Path $repo 'tests/windows-runtime-copy.py'), $payload)

    $archive = Join-Path $output "fyso-runtime-windows-$Architecture.zip"
    Invoke-Checked $tar @('-caf', $archive, '-C', $payload, '.')
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
    "$hash  $(Split-Path -Leaf $archive)" | Set-Content -Encoding ascii "$archive.sha256"
    Write-Host "Bundle size: $((Get-Item -LiteralPath $archive).Length) bytes"
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
