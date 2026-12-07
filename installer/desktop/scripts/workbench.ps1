# Windows PowerShell 5.1 forwards the same options as workbench.sh.
$ErrorActionPreference = 'Stop'
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) {
    [Console]::Error.WriteLine('Node.js is missing from PATH. Use the pinned Node.js version in installer/desktop/mise.toml or run this launcher through mise exec from installer/desktop.')
    exit 1
}
& $node.Source (Join-Path $PSScriptRoot '../workbench/launch.ts') @args
exit $LASTEXITCODE
