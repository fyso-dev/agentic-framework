# TEMPORARY: the owner's native Windows scripts run the way the desktop app will run them
# (hidden powershell.exe -File, no profile, non-interactive), timed, on a CI runner.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$installer = Join-Path $repo 'installer\windows'
$work = (New-Item (Join-Path $env:RUNNER_TEMP 'spike') -ItemType Directory -Force).FullName
$parent = (New-Item (Join-Path $work 'Fyso Spike') -ItemType Directory -Force).FullName
$project = Join-Path $parent 'ci-native'
$port = 12100
$password = 'una clave de prueba larga'
$passwordFile = Join-Path $work 'initial-password'
[IO.File]::WriteAllText($passwordFile, "$password`n")
$results = [ordered]@{ os = [Environment]::OSVersion.VersionString; arch = [string][Runtime.InteropServices.RuntimeInformation]::OSArchitecture }

function Invoke-Timed([string]$Name, [scriptblock]$Body) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    Write-Host "::group::$Name"
    $code = 0
    try { & $Body; $code = $LASTEXITCODE } catch { Write-Host "ERROR: $_"; $code = -1 }
    Write-Host '::endgroup::'
    $seconds = [int]$clock.Elapsed.TotalSeconds
    Write-Host "STEP $Name exit=$code seconds=$seconds"
    $results[$Name] = @{ exit = $code; seconds = $seconds }
    return $code
}

function Invoke-Script([string]$File, [string[]]$Arguments) {
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $installer $File) @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File exited $LASTEXITCODE" }
}

$script:tools = $null
$null = Invoke-Timed 'tools' { $script:tools = Invoke-Script 'Install-FysoNativeTools.ps1' @(); $script:tools | ForEach-Object { Write-Host $_ } }
$null = Invoke-Timed 'tools-again' { Invoke-Script 'Install-FysoNativeTools.ps1' @() }
$git, $mise = $script:tools | Where-Object { $_ -like '*.exe' }
$generate = Invoke-Timed 'generate' {
    Invoke-Script 'New-FysoNativeProject.ps1' @('-ProjectSlug', 'ci-native', '-Destination', $project, '-PortBase', "$port", '-Engine', 'claude', '-TemplateSource', $repo, '-TemplateRef', $env:GITHUB_SHA)
}
$env:FYSO_INITIAL_PASSWORD_FILE = $passwordFile
$runtime = Invoke-Timed 'runtime' { Invoke-Script 'Install-FysoNativeRuntime.ps1' @('-ProjectDirectory', $project) }
Remove-Item Env:FYSO_INITIAL_PASSWORD_FILE

$env:Path = "$(Split-Path -Parent $git);$(Split-Path -Parent $mise);$env:Path"
$env:MISE_SOPS_ROPS = 'false'
$env:MISE_YES = '1'
$env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
Set-Location $project
$null = Invoke-Timed 'up' { & $mise run up }
$null = Invoke-Timed 'status' { & $mise run status }
$null = Invoke-Timed 'doctor' { & $mise run doctor }
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object Name, Id, MainWindowTitle | Format-Table | Out-String | Write-Host
$supervisor = Join-Path $project '.data\windows-supervisor'
Get-ChildItem -LiteralPath $supervisor -ErrorAction SilentlyContinue | Select-Object Name | Out-String | Write-Host
$null = Invoke-Timed 'login' {
    $env:SPIKE_PORT = "$port"; $env:SPIKE_DOMAIN = "ci-native-$port.localhost"; $env:SPIKE_PASSWORD = $password
    & $mise exec -- node (Join-Path $PSScriptRoot 'native-spike-login.cjs')
}
$null = Invoke-Timed 'down' { & $mise run down }
$results['portFileAfterDown'] = Test-Path -LiteralPath (Join-Path $supervisor 'port')
$null = Invoke-Timed 'up-warm' { & $mise run up }
# A crash or reboot: the supervisor is gone but its port file stays.
$pcs = Get-Process process-compose -ErrorAction SilentlyContinue
$results['supervisors'] = @($pcs).Count
$pcs | Stop-Process -Force
Start-Sleep -Seconds 3
Get-Process caddy, dagu, tinyauth -ErrorAction SilentlyContinue | Stop-Process -Force
$results['portFileAfterKill'] = Test-Path -LiteralPath (Join-Path $supervisor 'port')
$null = Invoke-Timed 'up-after-kill' { & $mise run up }
$null = Invoke-Timed 'down-after-kill' { & $mise run down }
Set-Location $work
$results | ConvertTo-Json -Depth 4 | Write-Host
if ($generate -ne 0 -or $runtime -ne 0) { exit 1 }
