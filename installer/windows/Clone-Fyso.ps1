[CmdletBinding()]
param(
    [string]$Destination = (Join-Path (Get-Location).Path 'agentic-framework')
)

$ErrorActionPreference = 'Stop'

if (Test-Path -LiteralPath $Destination) {
    throw "Destination already exists: $Destination"
}

if (Get-Command gh.exe -CommandType Application -ErrorAction SilentlyContinue) {
    & gh.exe repo clone fyso-dev/agentic-framework $Destination
    if ($LASTEXITCODE -eq 0) {
        Write-Output $Destination
        return
    }
    if (Test-Path -LiteralPath $Destination) {
        throw "GitHub CLI clone failed and left a destination directory: $Destination"
    }
}

if (-not (Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue)) {
    throw 'Install Git for Windows and reopen PowerShell, or clone from Ubuntu in WSL.'
}
& git.exe -c http.sslBackend=openssl clone https://github.com/fyso-dev/agentic-framework.git $Destination
if ($LASTEXITCODE -ne 0) {
    throw "Clone failed (exit code $LASTEXITCODE)."
}

Write-Output $Destination
