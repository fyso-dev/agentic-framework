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

    # The display name (default: the slug) and the panel's first user (default: Copier's, admin).
    [string]$ProjectName,
    [ValidatePattern('^[a-zA-Z][a-zA-Z0-9_.-]{1,63}$')]
    [string]$AdminUser,

    [string]$TemplateSource = 'https://github.com/fyso-dev/agentic-framework.git',
    [string]$TemplateRef,
    [string]$ToolsDirectory = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Fyso\tools'),
    [string]$ArchiveDirectory
)

$ErrorActionPreference = 'Stop'
if (($PortBase % 10 -ne 0) -or ($PortBase -eq 8080)) {
    throw 'Choose a multiple of ten other than 8080 for the port base.'
}
$destinationPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $destinationPath) { throw "Destination already exists: $destinationPath" }
if (Test-Path -LiteralPath $TemplateSource -ErrorAction SilentlyContinue) {
    $TemplateSource = (Resolve-Path -LiteralPath $TemplateSource).Path
} elseif (!$TemplateRef) {
    $TemplateRef = 'main'
}

$git, $mise = & (Join-Path $PSScriptRoot 'Install-FysoNativeTools.ps1') -ToolsDirectory $ToolsDirectory -ArchiveDirectory $ArchiveDirectory
$oldPath = $env:Path
try {
    $env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$oldPath"
    # The caller may already be inside a project with a different SOPS key.
    $arguments = @(
        '--no-config', 'exec', 'aqua:astral-sh/uv@0.5.1', '--', 'uvx', '--python', '3.12.7',
        '--from', 'copier==9.19.1', 'copier', 'copy', '--trust', '--defaults'
    )
    if ($TemplateRef) { $arguments += "--vcs-ref=$TemplateRef" }
    if (!$ProjectName) { $ProjectName = $ProjectSlug }
    $arguments += @('--data', "project_name=$ProjectName", '--data', "project_slug=$ProjectSlug",
        '--data', "port_base=$PortBase", '--data', "engine=$Engine")
    if ($AdminUser) { $arguments += @('--data', "admin_user=$AdminUser") }
    $arguments += @('--', $TemplateSource, $destinationPath)
    & $mise @arguments
    if ($LASTEXITCODE -ne 0) { throw "Project generation failed (exit code $LASTEXITCODE)." }
    & $git -C $destinationPath init --initial-branch=main
    if ($LASTEXITCODE -ne 0) { throw "Project Git initialization failed (exit code $LASTEXITCODE)." }
} finally {
    $env:Path = $oldPath
}
