# Builds the store upload zip: dist/scout-edge-<version>.zip with manifest.json at the root.
# Usage (from repo root):  powershell -ExecutionPolicy Bypass -File scripts/package.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Never ship a build that talks to a developer's localhost backend. (The staged manifest is
# also stripped of localhost host_permissions below.)
if (Select-String -Path background/service_worker.js -Pattern '^\s*const USE_LOCAL_BACKEND\s*=\s*true' -Quiet) {
  throw "USE_LOCAL_BACKEND is true in background/service_worker.js - set it to false before packaging."
}

# Debug logging writes candidate-derived data to the console (the page console, for content scripts).
if (Select-String -Path background/service_worker.js -Pattern '^\s*const DEBUG\s*=\s*true' -Quiet) {
  throw "DEBUG is true in background/service_worker.js - set it to false before packaging."
}
if (Select-String -Path content_scripts/debug.js -Pattern '^\s*var SCOUT_DEBUG\s*=\s*true' -Quiet) {
  throw "SCOUT_DEBUG is true in content_scripts/debug.js - set it to false before packaging."
}
# No raw console.log outside the debug wrappers: scoutLog() in content scripts, debugLog() in the worker.
$rawLogs = Select-String -Path background/*.js, content_scripts/*.js, popup/*.js, offscreen/*.js -Pattern 'console\.log\(' |
  Where-Object { $_.Line -notmatch 'if \((SCOUT_)?DEBUG\) console\.log' }
if ($rawLogs) {
  throw "Ungated console.log - use scoutLog()/debugLog():`n$(($rawLogs | ForEach-Object { "$($_.Filename):$($_.LineNumber)" }) -join "`n")"
}

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$stage = Join-Path $root "dist/stage"
$zip = Join-Path $root "dist/scout-edge-$version.zip"

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null
if (Test-Path $zip) { Remove-Item -Force $zip }

# Stage manifest.json without dev-only localhost hosts (the repo copy keeps them for unpacked dev
# loads). Filter as text, not ConvertFrom-Json | ConvertTo-Json: on PS 5.1 that round-trip
# reformats the file, \u-escapes characters and truncates past -Depth. ReadAllText (not
# Get-Content) so the UTF-8 em dash in "name" survives; written back as UTF-8 without BOM.
$manifestText = [System.IO.File]::ReadAllText((Join-Path $root "manifest.json"))
$manifestText = $manifestText -replace '(?m)^[ \t]*"https?://(localhost|127\.0\.0\.1)(:\d+)?/[^"]*",?[ \t]*\r?\n', ''
$manifestText = $manifestText -replace ',(\s*\])', '$1'   # entry removed was last in its array
$null = $manifestText | ConvertFrom-Json                    # throws if the filter broke the JSON
$leftover = [regex]::Matches($manifestText, '[^"\s]*(localhost|127\.0\.0\.1)[^"\s]*') | ForEach-Object { $_.Value }
if ($leftover) { throw "Packaged manifest still references a localhost host: $($leftover -join ', ')" }
$stagedManifest = Join-Path $stage "manifest.json"
[System.IO.File]::WriteAllText($stagedManifest, $manifestText, (New-Object System.Text.UTF8Encoding $false))

foreach ($d in "background", "content_scripts", "offscreen", "popup", "lib", "icons") {
  Copy-Item -Recurse $d (Join-Path $stage $d)
}
# The 300x300 logo is uploaded separately in Partner Center, not shipped in the package.
Remove-Item -Force (Join-Path $stage "icons/store-logo-300.png") -ErrorAction SilentlyContinue

# Fail fast if any file the manifest names is missing from the package.
$m = $manifestText | ConvertFrom-Json
$refs = @($m.background.service_worker, $m.side_panel.default_path) +
        @($m.icons.PSObject.Properties.Value) +
        @($m.action.default_icon.PSObject.Properties.Value) +
        @($m.content_scripts | ForEach-Object { $_.js }) +
        @($m.web_accessible_resources | ForEach-Object { $_.resources }) +
        @("offscreen/offscreen.html", "lib/ort-wasm-simd-threaded.jsep.wasm")
foreach ($f in $refs) {
  if (-not (Test-Path (Join-Path $stage $f))) { throw "Missing from package: $f" }
}

# Not Compress-Archive: on PowerShell 5.1 it writes backslash entry names, which
# extension stores reject. Write entries with forward slashes explicitly.
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::Open($zip, "Create")
try {
  Get-ChildItem $stage -Recurse -File | ForEach-Object {
    $entry = $_.FullName.Substring($stage.Length + 1) -replace "\\", "/"
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $entry) | Out-Null
  }
} finally { $archive.Dispose() }
Remove-Item -Recurse -Force $stage
Write-Host "Built $zip ($([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB)"
