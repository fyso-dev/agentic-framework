# Usable as `irm <url> | iex`, as `& ([scriptblock]::Create((irm <url>))) -Tag <tag>`, or as a file.
# Everything lives in one function: Invoke-Expression runs text without a script's parameter
# binding, so the script only defines the function and calls it with what it was given.
# -Tag: the release to install, the stable `desktop-latest` by default or a `preview-*` one for
# testing. -Source: read SHA256SUMS and the ZIPs from this folder or address instead of the
# release (CI tests a build before it is published). The preview script (before #234) installed
# into the same folder as "Fyso Preview": its shortcuts, lock and backup are migrated here.
function Install-Fyso {
[CmdletBinding()]
param(
    [ValidatePattern('^(desktop-latest|preview-[a-z0-9][a-z0-9-]{0,62})$')][string]$Tag = 'desktop-latest',
    [string]$Source,
    [switch]$Uninstall
)
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this installer on Windows.' }
$root = Join-Path $env:LOCALAPPDATA 'Programs'
$target = Join-Path $root 'Fyso'
$backup = Join-Path $root '.fyso-install-backup'
$exe = Join-Path $target 'Fyso.exe'
$marker = '.fyso-script-install'
$folders = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory'))
$shortcuts = @($folders | ForEach-Object { Join-Path $_ 'Fyso.lnk' })
$legacyShortcuts = @($folders | ForEach-Object { Join-Path $_ 'Fyso Preview.lnk' })
$legacyBackup = Join-Path $root '.fyso-preview-backup'
$legacyLock = Join-Path $root '.fyso-preview.lock'

# WScript creates the link. The shell link property store sets the same ID as Electron.
function Set-FysoShortcutId([string]$Path) {
    if (!('FysoShortcut' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class FysoShortcut
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PropertyKey { public Guid Format; public uint Id; }

    [StructLayout(LayoutKind.Sequential)]
    public struct PropertyValue
    {
        public ushort Type, Reserved1, Reserved2, Reserved3;
        public IntPtr Text, Padding;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface PropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropertyValue value);
        void SetValue(ref PropertyKey key, ref PropertyValue value);
        void Commit();
    }

    public static void SetAppId(string path)
    {
        var link = Activator.CreateInstance(Type.GetTypeFromCLSID(
            new Guid("00021401-0000-0000-C000-000000000046")));
        var value = new PropertyValue { Type = 31, Text = Marshal.StringToCoTaskMemUni("dev.fyso.desktop") };
        try
        {
            var file = (IPersistFile)link;
            file.Load(path, 2);
            var store = (PropertyStore)link;
            var key = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
            store.SetValue(ref key, ref value);
            store.Commit();
            file.Save(path, true);
        }
        finally
        {
            Marshal.FreeCoTaskMem(value.Text);
            Marshal.FinalReleaseComObject(link);
        }
    }
}
'@
    }
    [FysoShortcut]::SetAppId($Path)
}

$null = New-Item -Path $root -ItemType Directory -Force
$lock = [IO.File]::Open((Join-Path $root '.fyso-install.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
$oldLock = $null
$stage = $null
$protocol = [Net.ServicePointManager]::SecurityProtocol
try {
    # The preview script's lock: held, it is still running; free, its leftovers can go.
    if (Test-Path -LiteralPath $legacyLock) {
        try { $oldLock = [IO.File]::Open($legacyLock, 'Open', 'ReadWrite', 'None') }
        catch { throw 'Another Fyso installer is running. Wait for it to finish, then rerun this one.' }
    }
    # Staging folders an interrupted run left behind (no other run holds the locks now).
    $leftovers = if ($oldLock) { '^\.fyso-(install|preview)-[0-9a-f]{32}$' } else { '^\.fyso-install-[0-9a-f]{32}$' }
    Get-ChildItem -LiteralPath $root -Directory -Force |
        Where-Object { $_.Name -match $leftovers } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    # An interrupted run left the previous installation aside: put it back, or drop it when the
    # new one is in place.
    foreach ($aside in @($legacyBackup, $backup)) {
        if (Test-Path -LiteralPath $aside) {
            if (!(Test-Path -LiteralPath $target)) { [IO.Directory]::Move($aside, $target) }
            elseif (Test-Path -LiteralPath (Join-Path $target $marker)) { Remove-Item -LiteralPath $aside -Recurse -Force }
        }
    }
    if ((Test-Path -LiteralPath $target) -and !(Test-Path -LiteralPath (Join-Path $target $marker))) {
        throw "The folder $target belongs to an existing installation. Choose a Windows profile without that installation."
    }
    if (Get-Process -Name Fyso -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) {
        throw 'Quit Fyso from its tray menu, then rerun the installer.'
    }
    if ($Uninstall) {
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
        foreach ($shortcut in $shortcuts + $legacyShortcuts) {
            if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
        }
        Write-Host 'Fyso removed. Environment data was kept.'
        return
    }

    # The machine's native architecture from the registry: RuntimeInformation can be null in
    # Windows PowerShell 5.1, and PROCESSOR_ARCHITECTURE reports an emulated process's own.
    # Windows PowerShell 5.1 draws Invoke-WebRequest's progress so often that it slows the
    # download several times over: stream it here with a one-line ASCII bar instead.
    function Get-FysoFile([string]$Uri, [string]$Path, [string]$Label) {
        if ($Uri -notmatch '^https?://') {
            Copy-Item -LiteralPath $Uri -Destination $Path
            Write-Host ('{0} {1:N1} MB' -f $Label, ((Get-Item -LiteralPath $Path).Length / 1MB))
            return
        }
        $request = [Net.HttpWebRequest]::Create($Uri)
        $request.UserAgent = 'fyso-installer'
        $response = $request.GetResponse()
        try {
            $total = $response.ContentLength
            $in = $response.GetResponseStream()
            $out = [IO.File]::Open($Path, 'CreateNew', 'Write', 'None')
            try {
                $buffer = New-Object byte[] 1048576
                $done = [long]0
                $shown = -1
                while (($read = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
                    $out.Write($buffer, 0, $read)
                    $done += $read
                    if ($total -gt 0) {
                        $percent = [int][Math]::Floor($done * 100 / $total)
                        if ($percent -ne $shown) {
                            $shown = $percent
                            $filled = [int][Math]::Floor($percent * 30 / 100)
                            $bar = ('#' * $filled) + ('-' * (30 - $filled))
                            $line = '{0} [{1}] {2,3}%  {3:N1} / {4:N1} MB' -f $Label, $bar, $percent, ($done / 1MB), ($total / 1MB)
                            Write-Host -NoNewline ("`r" + $line)
                        }
                    }
                }
                if ($total -gt 0) { Write-Host '' } else { Write-Host ('{0} {1:N1} MB' -f $Label, ($done / 1MB)) }
            } finally {
                $out.Dispose()
                $in.Dispose()
            }
        } finally {
            $response.Dispose()
        }
    }

    $native = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' -Name PROCESSOR_ARCHITECTURE).PROCESSOR_ARCHITECTURE
    $architecture = switch ($native) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { "$native".ToLowerInvariant() } }
    if ($architecture -notin @('x64', 'arm64')) { throw "Unsupported architecture: $architecture" }
    $asset = "Fyso-windows-$architecture.zip"
    $base = "https://github.com/fyso-dev/agentic-framework/releases/download/$Tag"
    $from = $Tag
    if ($Source) {
        $base = $Source.TrimEnd('/', '\')
        if ($base -notmatch '^https?://') { $base = (Resolve-Path -LiteralPath $base).ProviderPath }
        $from = $base
    }
    $stage = (New-Item -Path (Join-Path $root ('.fyso-install-' + [Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
    $sums = Join-Path $stage 'SHA256SUMS'
    $zip = Join-Path $stage $asset
    [Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12
    $join = if ($base -match '^https?://') { '/' } else { '\' }
    Get-FysoFile "$base${join}SHA256SUMS" $sums 'Checksums'
    $pattern = '^([a-fA-F0-9]{64}) [ *]' + [regex]::Escape($asset) + '$'
    $entries = @(Get-Content -LiteralPath $sums | Select-String -Pattern $pattern -CaseSensitive)
    if ($entries.Count -eq 0 -and $architecture -eq 'arm64') {
        # Windows 11 on Arm runs x64 apps under emulation: use that build when no arm64 one is published.
        Write-Host 'No arm64 build in this release; installing the x64 build, which Windows runs under emulation.'
        $asset = 'Fyso-windows-x64.zip'
        $zip = Join-Path $stage $asset
        $pattern = '^([a-fA-F0-9]{64}) [ *]' + [regex]::Escape($asset) + '$'
        $entries = @(Get-Content -LiteralPath $sums | Select-String -Pattern $pattern -CaseSensitive)
    }
    if ($entries.Count -ne 1) { throw "Expected exactly one checksum for $asset in $from." }
    Write-Host "Downloading $asset from $from..."
    Get-FysoFile "$base$join$asset" $zip 'Fyso     '
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $entries[0].Matches[0].Groups[1].Value) {
        throw "SHA-256 mismatch for $asset."
    }
    Unblock-File -LiteralPath $zip
    $payload = Join-Path $stage 'app'
    Expand-Archive -LiteralPath $zip -DestinationPath $payload
    if (!(Test-Path -LiteralPath (Join-Path $payload 'Fyso.exe') -PathType Leaf)) {
        throw 'The ZIP does not contain Fyso.exe.'
    }
    Set-Content -LiteralPath (Join-Path $payload $marker) -Value $Tag -Encoding ascii
    if (Test-Path -LiteralPath $target) { [IO.Directory]::Move($target, $backup) }
    try {
        [IO.Directory]::Move($payload, $target)
    } catch {
        if (Test-Path -LiteralPath $backup) { [IO.Directory]::Move($backup, $target) }
        throw
    }
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Recurse -Force }

    # One Fyso shortcut in Start and on the Desktop: the preview script's go.
    foreach ($shortcut in $legacyShortcuts) {
        if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($path in $shortcuts) {
        $shortcut = $shell.CreateShortcut($path)
        $shortcut.TargetPath = $exe
        $shortcut.WorkingDirectory = $target
        $shortcut.IconLocation = "$exe,0"
        $shortcut.Save()
        Set-FysoShortcutId $path
    }
    Write-Host "Fyso installed at $exe. Open Fyso from Start or the Desktop."
} finally {
    [Net.ServicePointManager]::SecurityProtocol = $protocol
    try {
        if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
    } finally {
        if ($oldLock) {
            $oldLock.Dispose()
            Remove-Item -LiteralPath $legacyLock -Force -ErrorAction SilentlyContinue
        }
        $lock.Dispose()
    }
}
}

try {
    Install-Fyso @args
} catch {
    # Run as `irm | iex`, PowerShell reports only the caller's line: show where it failed.
    Write-Host "Fyso installation failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ($_.InvocationInfo.PositionMessage)
    Write-Host ($_.ScriptStackTrace)
    Write-Host "PowerShell $($PSVersionTable.PSVersion), $env:PROCESSOR_ARCHITECTURE"
    throw
}
