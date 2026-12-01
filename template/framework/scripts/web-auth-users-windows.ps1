$ErrorActionPreference = 'Stop'
if (!$env:FYSO_DATA) { throw 'Run this command with the Fyso project environment.' }
if ($env:FYSO_AUTH_UPSTREAM) { throw 'Manage users on the shared web login project.' }
if ($env:MISE_SOPS_AGE_KEY_FILE) { $env:SOPS_AGE_KEY_FILE = $env:MISE_SOPS_AGE_KEY_FILE }
if (!$env:SOPS_AGE_KEY_FILE) {
    $env:SOPS_AGE_KEY_FILE = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt'
}

$mode, $action, $username = $args
if ($mode -eq 'password' -and $action -ne '--new' -and $args.Count -le 2) {
    $username = $action
    $operation = 'show'
} elseif ($mode -eq 'password' -and $action -eq '--new' -and $args.Count -le 3) {
    $operation = 'add-generated'
} elseif ($mode -eq 'users' -and $action -in 'add','remove' -and $args.Count -le 3) {
    $operation = if ($action -eq 'add') { 'add-generated' } else { 'remove' }
} else {
    throw 'Usage: mise run web-auth:users <add|remove> [username] or mise run web-auth:password [--new] [username]'
}
if (!$username) { $username = $env:FYSO_ADMIN_USER }
if ($username -notmatch '^[a-zA-Z][a-zA-Z0-9_.-]{1,63}\z') { throw 'Invalid web username.' }
$script = Join-Path $PSScriptRoot 'web-auth-users.cjs'
if ($operation -eq 'show') {
    & node.exe $script $operation $username
    exit $LASTEXITCODE
}

. (Join-Path $PSScriptRoot 'private-directory.ps1')
$state = New-FysoPrivateDirectory (Join-Path $env:FYSO_DATA 'windows-supervisor')
$lock = [IO.File]::Open((Join-Path $state 'start.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    if (Test-Path -LiteralPath (Join-Path $state 'port')) { throw 'Run mise run down before changing Windows web users.' }
    & node.exe $script $operation $username
    exit $LASTEXITCODE
} finally {
    $lock.Dispose()
}
