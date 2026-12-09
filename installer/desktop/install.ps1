# Usable as `irm <url> | iex`, as `& ([scriptblock]::Create((irm <url>))) -Tag <tag>`, or as a file.
# Everything lives in one function: Invoke-Expression runs text without a script's parameter
# binding, so the script only defines the function and calls it with what it was given.
function Install-FysoPreview {
[CmdletBinding()]
param(
    [ValidatePattern('^preview-[a-z0-9][a-z0-9-]{0,62}$')][string]$Tag = 'preview-desktop',
    [switch]$Uninstall
)
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run this installer on Windows.' }
$root = Join-Path $env:LOCALAPPDATA 'Programs'
$target = Join-Path $root 'Fyso'
$backup = Join-Path $root '.fyso-preview-backup'
$exe = Join-Path $target 'Fyso.exe'
$marker = '.fyso-script-install'
$shortcuts = @(
    (Join-Path ([Environment]::GetFolderPath('Programs')) 'Fyso Preview.lnk'),
    (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Fyso Preview.lnk')
)

# WScript creates the link. The shell link property store sets the same ID as Electron.
function Set-FysoShortcutId([string]$Path) {
    if (!('FysoPreviewShortcut' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class FysoPreviewShortcut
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
    [FysoPreviewShortcut]::SetAppId($Path)
}

$null = New-Item -Path $root -ItemType Directory -Force
$lock = [IO.File]::Open((Join-Path $root '.fyso-preview.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
$stage = $null
$protocol = [Net.ServicePointManager]::SecurityProtocol
try {
    if (Test-Path -LiteralPath $backup) {
        if (!(Test-Path -LiteralPath $target)) { [IO.Directory]::Move($backup, $target) }
        elseif (Test-Path -LiteralPath (Join-Path $target $marker)) { Remove-Item -LiteralPath $backup -Recurse -Force }
    }
    if ((Test-Path -LiteralPath $target) -and !(Test-Path -LiteralPath (Join-Path $target $marker))) {
        throw "The folder $target belongs to an existing installation. Choose a Windows profile without that installation."
    }
    if (Get-Process -Name Fyso -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }) {
        throw 'Quit Fyso from its tray menu, then rerun the installer.'
    }
    if ($Uninstall) {
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
        foreach ($shortcut in $shortcuts) {
            if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut -Force }
        }
        Write-Host 'Fyso Preview removed. Environment data was kept.'
        return
    }

    # The machine's native architecture from the registry: RuntimeInformation can be null in
    # Windows PowerShell 5.1, and PROCESSOR_ARCHITECTURE reports an emulated process's own.
    # Windows PowerShell 5.1 draws Invoke-WebRequest's progress so often that it slows the
    # download several times over: stream it here with a one-line ASCII bar instead.
    function Get-FysoFile([string]$Uri, [string]$Path, [string]$Label) {
        $request = [Net.HttpWebRequest]::Create($Uri)
        $request.UserAgent = 'fyso-preview-installer'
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
    $stage = (New-Item -Path (Join-Path $root ('.fyso-preview-' + [Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
    $sums = Join-Path $stage 'SHA256SUMS'
    $zip = Join-Path $stage $asset
    [Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12
    Get-FysoFile "$base/SHA256SUMS" $sums 'Checksums'
    $pattern = '^([a-fA-F0-9]{64}) [ *]' + [regex]::Escape($asset) + '$'
    $entries = @(Get-Content -LiteralPath $sums | Select-String -Pattern $pattern -CaseSensitive)
    if ($entries.Count -eq 0 -and $architecture -eq 'arm64') {
        # Windows 11 on Arm runs x64 apps under emulation: use that build when no arm64 one is published.
        Write-Host 'No arm64 build in this preview; installing the x64 build, which Windows runs under emulation.'
        $asset = 'Fyso-windows-x64.zip'
        $zip = Join-Path $stage $asset
        $pattern = '^([a-fA-F0-9]{64}) [ *]' + [regex]::Escape($asset) + '$'
        $entries = @(Get-Content -LiteralPath $sums | Select-String -Pattern $pattern -CaseSensitive)
    }
    if ($entries.Count -ne 1) { throw "Expected exactly one checksum for $asset in $Tag." }
    Write-Host "Downloading $asset from $Tag..."
    Get-FysoFile "$base/$asset" $zip 'Fyso     '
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

    $shell = New-Object -ComObject WScript.Shell
    foreach ($path in $shortcuts) {
        $shortcut = $shell.CreateShortcut($path)
        $shortcut.TargetPath = $exe
        $shortcut.WorkingDirectory = $target
        $shortcut.IconLocation = "$exe,0"
        $shortcut.Save()
        Set-FysoShortcutId $path
    }
    Write-Host "Fyso Preview installed at $exe. Open Fyso Preview from Start or Desktop."
} finally {
    [Net.ServicePointManager]::SecurityProtocol = $protocol
    try {
        if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
    } finally {
        $lock.Dispose()
    }
}
}

try {
    Install-FysoPreview @args
} catch {
    # Run as `irm | iex`, PowerShell reports only the caller's line: show where it failed.
    Write-Host "Fyso Preview installation failed: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ($_.InvocationInfo.PositionMessage)
    Write-Host ($_.ScriptStackTrace)
    Write-Host "PowerShell $($PSVersionTable.PSVersion), $env:PROCESSOR_ARCHITECTURE"
    throw
}
