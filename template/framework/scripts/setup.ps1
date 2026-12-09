# Initialize project encryption with the same age key location used by mise.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$key = $env:MISE_SOPS_AGE_KEY_FILE
if (!$key) { $key = $env:SOPS_AGE_KEY_FILE }
if (!$key) { $key = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.config/mise/age.txt' }
$key = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($key)

if (!(Test-Path -LiteralPath $key -PathType Leaf)) {
    $parent = (New-Item (Split-Path -Parent $key) -ItemType Directory -Force).FullName
    $stage = (New-Item (Join-Path $parent ([Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
    $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    try {
        $dirAcl = [System.Security.AccessControl.DirectorySecurity]::new()
        $dirAcl.SetAccessRuleProtection($true, $false)
        $dirAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
            $owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
        ))
        Set-Acl -LiteralPath $stage -AclObject $dirAcl
        $candidate = Join-Path $stage 'age.txt'
        & age-keygen.exe -o $candidate
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the age key.' }
        $fileAcl = [System.Security.AccessControl.FileSecurity]::new()
        $fileAcl.SetAccessRuleProtection($true, $false)
        $fileAcl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'Allow'))
        Set-Acl -LiteralPath $candidate -AclObject $fileAcl
        [IO.File]::Move($candidate, $key)
    } finally {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}

$env:SOPS_AGE_KEY_FILE = $key
& node.exe (Join-Path $PSScriptRoot 'setup-windows.cjs')
exit $LASTEXITCODE
