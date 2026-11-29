param([string]$Create)

function New-FysoPrivateDirectory {
    param([Parameter(Mandatory)][string]$Path)

    $directory = New-Item -Path $Path -ItemType Directory -Force
    if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Private state directory must not be a junction or symbolic link: $Path"
    }
    $owner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
        $owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
    ))
    [IO.Directory]::SetAccessControl($directory.FullName, $acl)
    $directory.FullName
}

if ($Create) {
    $ErrorActionPreference = 'Stop'
    $null = New-FysoPrivateDirectory $Create
}
