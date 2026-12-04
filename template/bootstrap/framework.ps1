$ErrorActionPreference = 'Stop'
if ($args[0] -eq 'install' -and $env:FYSO_FRAMEWORK_DIST -ne 'archive' -and !(Test-Path -LiteralPath 'framework-pin.json')) { exit 0 }
$arguments = @('run', '--no-project', '--python', '3.12.7')
if ($args[0] -eq 'migrate') { $arguments += @('--with', 'copier==9.19.1') }
if ($env:FYSO_FRAMEWORK_PYTHON -and $args[0] -eq 'install') {
    & $env:FYSO_FRAMEWORK_PYTHON (Join-Path $PSScriptRoot 'framework.py') @args
} else {
    & uv @arguments (Join-Path $PSScriptRoot 'framework.py') @args
}
exit $LASTEXITCODE
