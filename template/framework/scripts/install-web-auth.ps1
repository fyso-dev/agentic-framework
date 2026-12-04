# Install the pinned Tinyauth binary from the bundled runtime or Fyso release.
$architecture = ([string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture).ToLowerInvariant()
& node.exe (Join-Path $PSScriptRoot 'cache-tinyauth.cjs') $architecture
if ($LASTEXITCODE -ne 0) { throw "Could not install Tinyauth (exit $LASTEXITCODE)." }
