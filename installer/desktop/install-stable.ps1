# Run as a file or with irm <url> | iex.
& {
    $ErrorActionPreference = 'Stop'
    if ($env:OS -ne 'Windows_NT') { throw 'Run this installer on Windows.' }
    $native = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($native -notin @('AMD64', 'ARM64')) { throw "Unsupported architecture: $native" }
    if (Get-Process -Name Fyso -ErrorAction SilentlyContinue) {
        throw 'Quit Fyso from its tray menu and run the installer again.'
    }

    $mutex = New-Object System.Threading.Mutex($false, 'Local\FysoStableInstall')
    $stage = $null
    $backup = $null
    $locked = $false
    $target = Join-Path $env:LOCALAPPDATA 'Programs/Fyso'
    $protocol = [Net.ServicePointManager]::SecurityProtocol
    try {
        $locked = $mutex.WaitOne(0)
        if (!$locked) { throw 'Another Fyso installation is running.' }
        [Net.ServicePointManager]::SecurityProtocol = $protocol -bor [Net.SecurityProtocolType]::Tls12

        $repo = 'fyso-dev/agentic-framework'
        $tag = 'desktop-latest'
        $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/tags/$tag"
        if ($release.draft -or $release.prerelease) { throw 'The stable release is not published.' }
        $arch = if ($native -eq 'ARM64') { 'arm64' } else { 'x64' }
        $assets = @($release.assets | Where-Object { $_.name -match "^Fyso-Setup-\d+\.\d+\.\d+-$arch\.exe$" })
        if ($arch -eq 'arm64' -and !$assets.Count) {
            Write-Host 'Installing the x64 build using Windows on Arm emulation.'
            $assets = @($release.assets | Where-Object { $_.name -match '^Fyso-Setup-\d+\.\d+\.\d+-x64\.exe$' })
        }
        if ($assets.Count -ne 1 -or $assets[0].digest -notmatch '^sha256:([a-f0-9]{64})$') {
            throw 'Expected exactly one Windows installer with a SHA-256 digest in the stable release.'
        }
        $expected = $Matches[1]
        $asset = $assets[0].name
        $stage = (New-Item -Path (Join-Path ([IO.Path]::GetTempPath()) ('fyso-install-' + [Guid]::NewGuid().ToString('N'))) -ItemType Directory).FullName
        $installer = Join-Path $stage $asset
        Write-Host "Downloading $asset..."
        Invoke-WebRequest -Uri "https://github.com/$repo/releases/download/$tag/$asset" -UseBasicParsing -OutFile $installer
        if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $expected) {
            throw "SHA-256 mismatch for $asset. Run the command again if the release just changed."
        }

        # Preview unpacked its ZIP into the same folder. Keep a rollback copy until NSIS succeeds.
        if (Test-Path -LiteralPath (Join-Path $target '.fyso-script-install') -PathType Leaf) {
            $backup = "$target.backup-$([Guid]::NewGuid().ToString('N'))"
            [IO.Directory]::Move($target, $backup)
        }
        try {
            $process = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -PassThru
            if ($process.ExitCode -ne 0) { throw "Fyso Setup exited with code $($process.ExitCode)." }
            if ($backup -and !(Test-Path -LiteralPath (Join-Path $target 'Fyso.exe') -PathType Leaf)) {
                throw 'Fyso Setup did not replace the previous installation.'
            }
        } catch {
            if ($backup) {
                if (Test-Path -LiteralPath $target) { [IO.Directory]::Move($target, "$backup.failed") }
                [IO.Directory]::Move($backup, $target)
            }
            throw
        }
        if ($backup) {
            foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('DesktopDirectory'))) {
                if ($folder) {
                    $link = Join-Path $folder 'Fyso Preview.lnk'
                    if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force }
                }
            }
            Remove-Item -LiteralPath $backup -Recurse -Force
        }
        Write-Host 'Fyso is installed. Open Fyso from Start.'
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $protocol
        try {
            if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
        } finally {
            if ($locked) { $mutex.ReleaseMutex() }
            $mutex.Dispose()
        }
    }
}
