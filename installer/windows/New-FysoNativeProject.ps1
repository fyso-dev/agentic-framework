[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-z][a-z0-9-]{1,30}$')]
    [string]$ProjectSlug,

    [Parameter(Mandatory)]
    [string]$Destination,

    [ValidateRange(1030, 65520)]
    [int]$PortBase = 8400,

    [ValidateSet('claude', 'codex', 'pi')]
    [string]$Engine = 'claude',

    [string]$TemplateSource = 'https://github.com/fyso-dev/agentic-framework.git',
    [string]$TemplateRef,
    [string]$ToolsDirectory,
    [string]$ArchiveDirectory,
    [string]$ProjectName = $ProjectSlug,
    [ValidatePattern('^[a-zA-Z][a-zA-Z0-9_.-]{1,63}$')]
    [string]$AdminUser = 'admin'
)

$ErrorActionPreference = 'Stop'
if (($PortBase % 10 -ne 0) -or ($PortBase -eq 8080)) {
    throw 'Choose a multiple of ten other than 8080 for the port base.'
}
$destinationPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $destinationPath) { throw "Destination already exists: $destinationPath" }
# Python preserves the extended path during Copier's recursive writes. Keep the
# normal Windows path for Git and for the desktop registry.
$copyDestination = if ($destinationPath.StartsWith('\\?\')) { $destinationPath }
elseif ($destinationPath.StartsWith('\\')) { '\\?\UNC\' + $destinationPath.Substring(2) }
else { '\\?\' + $destinationPath }
if (Test-Path -LiteralPath $TemplateSource -ErrorAction SilentlyContinue) {
    $TemplateSource = (Resolve-Path -LiteralPath $TemplateSource).Path
} elseif (!$TemplateRef) {
    $TemplateRef = 'main'
}

$git, $mise = & (Join-Path $PSScriptRoot 'Install-FysoNativeTools.ps1') -ToolsDirectory $ToolsDirectory -ArchiveDirectory $ArchiveDirectory
$oldPath = $env:Path
try {
    $env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$oldPath"
    if ($env:FYSO_RUNTIME_BUNDLE) {
        $bundle = $env:FYSO_RUNTIME_BUNDLE
        $manifest = Get-Content -LiteralPath (Join-Path $bundle 'runtime.json') -Raw | ConvertFrom-Json
        $python = Join-Path $bundle $manifest.python.executable
        # The runtime helper takes the pinned local archive from runtime.json for archive mode.
        & $python $env:FYSO_RUNTIME_HELPER copy $bundle $TemplateSource $copyDestination `
            "project_name=$ProjectName" "project_slug=$ProjectSlug" "port_base=$PortBase" "engine=$Engine" "admin_user=$AdminUser"
    } else {
        # The caller may already be inside a project with a different SOPS key.
        $arguments = @(
            '--no-config', 'exec', 'aqua:astral-sh/uv@0.5.1', '--', 'uvx', '--python', '3.12.7',
            '--from', 'copier==9.19.1', 'copier', 'copy', '--trust', '--defaults'
        )
        if ($TemplateRef) { $arguments += "--vcs-ref=$TemplateRef" }
        $arguments += @('--data', "project_name=$ProjectName", '--data', "project_slug=$ProjectSlug", '--data', "admin_user=$AdminUser",
            '--data', "port_base=$PortBase", '--data', "engine=$Engine", '--', $TemplateSource, $copyDestination)
        & $mise @arguments
    }
    if ($LASTEXITCODE -ne 0) { throw "Project generation failed (exit code $LASTEXITCODE)." }
    & $git -C $destinationPath init --initial-branch=main
    if ($LASTEXITCODE -ne 0) { throw "Project Git initialization failed (exit code $LASTEXITCODE)." }
    # The project's own workflows commit (snapshots, Bot Architect). As on Linux and macOS:
    # the person's Git identity when there is one, else the account name, in the project only.
    $account = if ($env:USERNAME) { $env:USERNAME } else { 'fyso' }
    $identity = [ordered]@{ 'user.name' = $account; 'user.email' = "$account@localhost.local" }
    foreach ($key in $identity.Keys) {
        $null = & $git -C $destinationPath config $key
        if ($LASTEXITCODE -eq 0) { continue }
        & $git -C $destinationPath config $key $identity[$key]
        if ($LASTEXITCODE -ne 0) { throw "Project Git identity failed (exit code $LASTEXITCODE)." }
    }
} finally {
    $env:Path = $oldPath
}
