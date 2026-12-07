$ErrorActionPreference = 'Stop'
if (!$env:FYSO_DATA) { throw 'Run this command with the Fyso project environment.' }
if ($env:MISE_SOPS_AGE_KEY_FILE) { $env:SOPS_AGE_KEY_FILE = $env:MISE_SOPS_AGE_KEY_FILE }
if (!$env:SOPS_AGE_KEY_FILE) {
    $env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
}
if (!$env:SOPS_EDITOR -and !$env:EDITOR) { $env:SOPS_EDITOR = 'notepad.exe' }
. (Join-Path $PSScriptRoot 'private-directory.ps1')
$env:TEMP = New-FysoPrivateDirectory (Join-Path $env:FYSO_DATA 'secrets-edit')
$env:TMP = $env:TEMP
& sops.exe edit secrets.enc.yaml
exit $LASTEXITCODE
