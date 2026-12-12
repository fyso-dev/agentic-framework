[CmdletBinding()]
param([Parameter(Mandatory)][string]$CancelFile)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$phase = 'prepare'

function Write-Event($kind, $fields) {
    $fields.fyso = $kind
    [Console]::WriteLine(($fields | ConvertTo-Json -Compress))
}

function Stop-IfCancelled {
    if (Test-Path -LiteralPath $CancelFile) {
        Write-Event result @{phase = $phase; outcome = 'cancelled'}
        exit 130
    }
}

function Test-PortBlock([int]$port, $excluded) {
    if ($port -lt 1030 -or $port -gt 65520 -or $port % 10 -ne 0 -or $port -eq 8080) { return $false }
    $listeners = @()
    try {
        foreach ($number in $port..([Math]::Min(65535, $port + 19))) {
            if ($number -in $excluded -or $number -in (8799, 18799, 28799)) { return $false }
            $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, $number)
            $listener.ExclusiveAddressUse = $true
            $listener.Start()
            $listeners += $listener
        }
        return $true
    } catch [Net.Sockets.SocketException] {
        return $false
    } finally {
        foreach ($listener in $listeners) { $listener.Stop() }
    }
}

# Treat junctions and other Windows reparse points like symbolic links, even on ancestors.
function Get-PathAttributes([string]$path) {
    try { [IO.File]::GetAttributes($path) }
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { $null }
}

function Assert-PlainPath([string]$path) {
    for ($item = $path; $item; $item = [IO.Path]::GetDirectoryName($item)) {
        $attributes = Get-PathAttributes $item
        if ($null -ne $attributes -and ($attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The native installer cannot use a symbolic link or reparse point in a recovery path.'
        }
    }
}

function Get-PrivateStateDirectory {
    $homePath = if ($env:FYSO_HOME) { $env:FYSO_HOME }
    else { Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Fyso' }
    $directory = [IO.Path]::GetFullPath((Join-Path $homePath 'native-installs'))
    if ($directory.StartsWith('\\')) { throw 'Native recovery requires installer state on a local Windows drive.' }
    Assert-PlainPath $directory
    $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -eq (Get-PathAttributes $directory)) {
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($directory))
        Assert-PlainPath $directory
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($owner)
        $acl.SetAccessRuleProtection($true, $false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
        ))
        if ($PSVersionTable.PSEdition -eq 'Core') {
            [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($directory), $acl)
        } else {
            $null = [IO.Directory]::CreateDirectory($directory, $acl)
        }
    }
    Assert-PlainPath $directory
    $acl = Get-Acl -LiteralPath $directory
    if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $owner) {
        throw 'Native recovery requires a private installer state directory.'
    }
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference -ne $owner) {
            throw 'Native recovery requires a private installer state directory.'
        }
    }
    return $directory
}

function Get-PlainTreeFiles([string]$directory) {
    foreach ($item in Get-ChildItem -LiteralPath $directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'The native installer cannot use a symbolic link or reparse point in recovery files.'
        }
        if ($item.PSIsContainer) { Get-PlainTreeFiles $item.FullName }
        else { $item.FullName }
    }
}

function Get-TextProof([string]$text) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))) }
    finally { $hash.Dispose() }
}

function Get-FileProof([string[]]$files) {
    $proof = @(
        foreach ($path in $files | Sort-Object) {
            Assert-PlainPath $path
            if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw 'A required native installer recovery file is missing.' }
            '{0} {1}' -f (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash, $path
        }
    ) -join "`n"
    Get-TextProof $proof
}

function Get-ResourceProof {
    $files = @(
        $PSCommandPath
        foreach ($name in 'New-FysoNativeProject', 'Install-FysoNativeRuntime', 'Invoke-FysoNativeMise',
                          'Install-FysoNativeTools', 'Set-FysoNativeMiseAgeKey') {
            Join-Path $PSScriptRoot "$name.ps1"
        }
    )
    if ($env:FYSO_RUNTIME_BUNDLE) {
        $bundle = [IO.Path]::GetFullPath($env:FYSO_RUNTIME_BUNDLE)
        Assert-PlainPath $bundle
        if (!$env:FYSO_RUNTIME_HELPER) { throw 'The native runtime bundle helper is missing.' }
        # Desktop verifies the ZIP before extraction. Bind its manifest and helper here.
        $files += Join-Path $bundle 'runtime.json'
        $files += [IO.Path]::GetFullPath($env:FYSO_RUNTIME_HELPER)
    }
    Get-FileProof $files
}

function Get-ProjectProof([string]$folder) {
    $files = @(
        Join-Path $folder '.copier-answers.yml'
        Join-Path $folder 'mise.toml'
        Join-Path $folder '.git/config'
        foreach ($name in '.miserc.toml', 'mise.local.toml') {
            $path = Join-Path $folder $name
            if ($null -ne (Get-PathAttributes $path)) { $path }
        }
        foreach ($name in 'bootstrap', 'framework/scripts', '.mise', '.config/mise') {
            $directory = Join-Path $folder $name
            Assert-PlainPath $directory
            if (Test-Path -LiteralPath $directory -PathType Container) { Get-PlainTreeFiles $directory }
        }
    )
    $files += Join-Path $folder 'framework/scripts/install-windows-release-pins.cjs'
    Get-FileProof $files
}

function Save-Ledger([string]$next) {
    $ledger.next = $next
    $temp = Join-Path $privateDirectory ([Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        $stream = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes(($ledger | ConvertTo-Json -Compress))
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Flush($true)
        } finally { $stream.Dispose() }
        if ([IO.File]::Exists($ledgerFile)) { [IO.File]::Replace($temp, $ledgerFile, [NullString]::Value) }
        else { [IO.File]::Move($temp, $ledgerFile) }
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Write-Checkpoint {
    Write-Event checkpoint @{id = $ledger.id; mode = 'windows'; next = $ledger.next}
}

function Assert-SetupRetrySafe([string]$folder) {
    # setup-windows.cjs preserves initialized credentials, so a newly supplied password
    # cannot safely replace an earlier one. Reject even a partial encryption initialization.
    foreach ($name in '.sops.yaml', 'secrets.enc.yaml') {
        if ($null -ne (Get-PathAttributes (Join-Path $folder $name))) {
            throw 'Native setup recovery is unsafe after credential initialization has begun.'
        }
    }
}

function Assert-CleanResumeRequest($request) {
    if ($request.install_id -isnot [string] -or $request.install_id -cnotmatch '\A[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\z') {
        throw 'Native recovery requires a canonical installation ID.'
    }
    if ($null -eq $request.resume) { return }
    if ($request.resume.id -cne $request.install_id -or $request.resume.mode -cne 'windows' -or
        $request.resume.next -cnotin ('setup', 'start') -or
        $request.resume.slug -isnot [string] -or $request.resume.slug -cnotmatch '\A[a-z][a-z0-9-]{1,30}\z' -or
        ($request.port -isnot [int] -and $request.port -isnot [long]) -or $request.port -lt 1030 -or $request.port -gt 65520 -or $request.password -isnot [string] -or !$request.password) {
        throw 'Invalid native installation resume request.'
    }
}

$lock = $null
try {
    $request = [Console]::ReadLine() | ConvertFrom-Json
    Stop-IfCancelled
    $windowsBuild = [Environment]::OSVersion.Version.Build
    $architecture = [string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
    if ($windowsBuild -lt 19045 -or ($windowsBuild -lt 22000 -and $architecture -ne 'X64')) {
        throw 'Fyso requires Windows 10 22H2 (x64) or Windows 11 or newer.'
    }
    $tracked = $request.PSObject.Properties.Name -contains 'install_id'
    $resuming = $request.PSObject.Properties.Name -contains 'resume'
    if ($resuming -and (!$tracked -or $null -eq $request.resume)) { throw 'Invalid native installation resume request.' }
    if ($tracked) { Assert-CleanResumeRequest $request }

    $parent = [IO.Path]::GetFullPath($request.folder)
    if ($parent -ne [IO.Path]::GetPathRoot($parent)) { $parent = $parent.TrimEnd([char[]]@('\', '/')) }
    if ($parent.StartsWith('\\')) { throw 'Choose a folder on a local Windows drive.' }
    if ($tracked) { Assert-PlainPath $parent }
    $privateDirectory = Get-PrivateStateDirectory
    $lockPath = Join-Path $privateDirectory 'installer.lock'
    Assert-PlainPath $lockPath
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw 'Another native installation is already in progress.' }
    Stop-IfCancelled
    $source = $request.source -replace '^gh:([^/]+/[^/]+)$', 'https://github.com/$1.git'
    $port = [int]$request.port
    $next = 'setup'

    if ($tracked) {
        $sourceProof = Get-TextProof (ConvertTo-Json -InputObject @($source, [string]$request.ref) -Compress)
        $ledgerFile = Join-Path $privateDirectory ($request.install_id + '.json')
        Assert-PlainPath $ledgerFile
        if ($resuming) {
            if (!(Test-Path -LiteralPath $ledgerFile -PathType Leaf)) { throw 'No native installation checkpoint was found.' }
            $ledger = Get-Content -LiteralPath $ledgerFile -Raw | ConvertFrom-Json
            $slug = $request.resume.slug
            $folder = Join-Path $parent $slug
            if ($ledger.version -ne 1 -or $ledger.id -cne $request.install_id -or $ledger.mode -cne 'windows' -or
                $ledger.next -cne $request.resume.next -or $ledger.slug -cne $slug -or $ledger.port -ne $port -or
                $ledger.parent -ine $parent -or $ledger.folder -ine $folder -or $ledger.engine -cne $request.engine -or
                $ledger.name -cne $request.name -or $ledger.admin -cne $request.admin -or
                $ledger.source -cne $sourceProof -or
                $ledger.distribution -cne [string]$env:FYSO_FRAMEWORK_DIST) {
                throw 'The native installation checkpoint does not match this request.'
            }
            Assert-PlainPath $folder
            $marker = Join-Path $folder '.git/fyso-native-install'
            Assert-PlainPath $marker
            if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or
                [IO.File]::ReadAllText($marker) -cne $ledger.marker) {
                throw 'The generated native project does not match its checkpoint.'
            }
            $null = Get-PlainTreeFiles $folder
            if ($ledger.resources -cne (Get-ResourceProof) -or $ledger.project -cne (Get-ProjectProof $folder)) {
                throw 'Native installer resources or the generated project changed since the checkpoint.'
            }
            $next = $ledger.next
            if ($next -eq 'setup') { Assert-SetupRetrySafe $folder }
        } elseif ($null -ne (Get-PathAttributes $ledgerFile)) {
            throw 'This native installation ID has already been used.'
        }
    }

    # A canary desktop app (D114) sends its own port range; others look from 8400 to 9900.
    $first, $end = 8400, 9900
    if ($null -ne $request.port_range) {
        $first, $end = [int]$request.port_range[0], [int]$request.port_range[1]
        if (@($request.port_range).Count -ne 2 -or $first -lt 1030 -or $first -ge $end -or $end -gt 65540 -or $first % 10 -ne 0) {
            throw 'Invalid project port range.'
        }
    }
    if (!$port) {
        for ($port = $first; $port -lt $end; $port += 20) {
            if (Test-PortBlock $port $request.excluded_ports) { break }
        }
        if ($port -ge $end) { throw 'No project port block is available.' }
    } elseif (!(Test-PortBlock $port $request.excluded_ports)) {
        throw "Project port block $port is unavailable."
    }

    if (!$resuming) {
        $slug = ($request.name.Normalize([Text.NormalizationForm]::FormD) -replace '\p{Mn}', '').ToLowerInvariant()
        $slug = ($slug -replace '[^a-z0-9]+', '-').Trim('-')
        if ($slug -notmatch '^[a-z]' -or $slug -match '^(con|prn|aux|nul|com[0-9]|lpt[0-9])$') { $slug = "fyso-$slug" }
        if ($slug.Length -lt 2) { $slug += '-project' }
        $base = $slug.Substring(0, [Math]::Min(31, $slug.Length)).TrimEnd('-')
        $slug = $base
        for ($i = 2; Test-Path -LiteralPath (Join-Path $parent $slug); $i++) {
            $suffix = "-$i"
            $slug = $base.Substring(0, [Math]::Min($base.Length, 31 - $suffix.Length)) + $suffix
        }
        $folder = Join-Path $parent $slug
        if ($tracked) {
            Assert-PlainPath $folder
            $ledger = [pscustomobject]@{
                version = 1; id = $request.install_id; mode = 'windows'; next = ''
                parent = $parent; folder = $folder; slug = $slug; port = $port
                engine = $request.engine; name = $request.name; admin = $request.admin
                source = $sourceProof; distribution = [string]$env:FYSO_FRAMEWORK_DIST
                resources = Get-ResourceProof; project = ''; marker = [Guid]::NewGuid().ToString('N')
            }
            # Claim the ID before generation, without publishing a recoverable checkpoint.
            Save-Ledger 'generating'
        }
    }

    $env:MISE_YES = '1'
    Write-Event target @{folder = $folder; slug = $slug; port = $port; url = "http://panel.$slug-${port}.localhost:$port"}
    $phase = 'workflow'
    Write-Event phase @{phase = $phase}
    if (!$resuming) {
        # Step events use the existing Dagu log shape.
        [Console]::WriteLine('{"msg":"Step started","step":"generate"}')
        & (Join-Path $PSScriptRoot 'New-FysoNativeProject.ps1') -ProjectSlug $slug -ProjectName $request.name `
            -AdminUser $request.admin -PortBase $port -Destination $folder -Engine $request.engine `
            -TemplateSource $source -TemplateRef $request.ref
        if ($tracked) {
            $marker = Join-Path $folder '.git/fyso-native-install'
            Assert-PlainPath $marker
            $stream = [IO.File]::Open($marker, 'CreateNew', 'Write', 'None')
            try {
                $bytes = [Text.Encoding]::UTF8.GetBytes($ledger.marker)
                $stream.Write($bytes, 0, $bytes.Length)
                $stream.Flush($true)
            } finally { $stream.Dispose() }
            $ledger.project = Get-ProjectProof $folder
            Save-Ledger 'setup'
        }
    }
    if ($tracked) { Write-Checkpoint }
    Stop-IfCancelled
    if ($next -eq 'setup') {
        [Console]::WriteLine('{"msg":"Step started","step":"setup"}')
        # A terminated parent cannot establish whether a child is still changing the target.
        if ($tracked) { Save-Ledger 'setup-running' }
        try {
            & (Join-Path $PSScriptRoot 'Install-FysoNativeRuntime.ps1') -ProjectDirectory $folder -InitialPassword $request.password
        } catch {
            if ($tracked -and $null -eq (Get-PathAttributes (Join-Path $folder '.sops.yaml')) -and
                $null -eq (Get-PathAttributes (Join-Path $folder 'secrets.enc.yaml'))) {
                Save-Ledger 'setup'
            }
            throw
        }
        if ($tracked) {
            $ledger.project = Get-ProjectProof $folder
            Save-Ledger 'start'
            Write-Checkpoint
        }
    }
    $phase = 'registered'
    Write-Event phase @{phase = $phase}
    Stop-IfCancelled
    $mise = Join-Path $PSScriptRoot 'Invoke-FysoNativeMise.ps1'
    Set-Location -LiteralPath $folder
    [Console]::WriteLine('{"msg":"Step started","step":"start"}')
    if ($tracked) { Save-Ledger 'start-running' }
    & $mise run up
    if ($LASTEXITCODE -ne 0) {
        if ($tracked) { Save-Ledger 'start' }
        throw 'Could not start the native Windows runtime.'
    }
    if ($tracked) { Save-Ledger 'verification' }
    Stop-IfCancelled
    $phase = 'doctor'
    Write-Event phase @{phase = $phase}
    & $mise run doctor
    if ($LASTEXITCODE -ne 0) { throw 'The native Windows runtime failed its health checks.' }
    Stop-IfCancelled
    if ($tracked) { Save-Ledger 'done' }
    Write-Event result @{phase = $phase; outcome = 'done'}
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    Write-Event result @{phase = $phase; outcome = 'failed'}
    exit 1
} finally {
    if ($null -ne $lock) { $lock.Dispose() }
}
