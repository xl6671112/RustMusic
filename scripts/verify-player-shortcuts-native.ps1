$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root 'src-tauri\target\release'
$deps = Join-Path $release 'deps'
$out = Join-Path $root 'outputs\player-shortcuts'
[void][IO.Directory]::CreateDirectory($out)
$source = Join-Path $PSScriptRoot 'fixtures\player-shortcuts-native.rs'
$output = Join-Path $out 'player-shortcuts-native.exe'
$crateNames = @('serde','serde_json','tauri','tauri_plugin_global_shortcut','parking_lot','rusqlite')
$selected = $null
foreach ($candidate in (Get-ChildItem -LiteralPath (Join-Path $release '.fingerprint') -Directory -Filter 'rustmusic-*' | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -File -Filter 'bin-rustmusic.json' } | Sort-Object LastWriteTime -Descending)) {
    $fingerprint = Get-Content -LiteralPath $candidate.FullName -Raw | ConvertFrom-Json
    $links = @{}
    foreach ($name in $crateNames) {
        $dependency = @($fingerprint.deps | Where-Object { $_[1] -eq $name })
        if ($dependency.Count -ne 1) { break }
        $expected = [Convert]::ToHexString([BitConverter]::GetBytes([uint64]$dependency[0][3])).ToLowerInvariant()
        $packageName = if ($name -eq 'tauri_plugin_global_shortcut') { 'tauri-plugin-global-shortcut' } else { $name }
        foreach ($directory in (Get-ChildItem -LiteralPath (Join-Path $release '.fingerprint') -Directory -Filter "$packageName-*")) {
            $hashFile = Join-Path $directory.FullName "lib-$name"
            $hash = ($directory.Name -split '-')[-1]
            $rlib = Join-Path $deps "lib$name-$hash.rlib"
            if ((Test-Path -LiteralPath $hashFile) -and (Test-Path -LiteralPath $rlib) -and (Get-Content -LiteralPath $hashFile -Raw).Trim() -eq $expected) {
                $links[$name] = $rlib
                break
            }
        }
    }
    if ($links.Count -eq $crateNames.Count) { $selected = $candidate; break }
}
if (-not $selected) { throw 'No complete production dependency set found' }
$arguments = @('--edition=2021', '--crate-name', 'player_shortcuts_native', $source, '-o', $output, '-C', 'opt-level=1', '-C', 'lto=fat', '-C', 'codegen-units=1', '-L', "dependency=$deps")
foreach ($name in $crateNames) { $arguments += @('--extern', "$name=$($links[$name])") }
foreach ($directory in (Get-ChildItem -LiteralPath (Join-Path $release 'build') -File -Filter '*.lib' -Recurse | Where-Object FullName -NotMatch '\\(arm64|x86)(\\|$)' | Select-Object -ExpandProperty DirectoryName -Unique)) {
    if (Test-Path -LiteralPath (Join-Path $directory 'msvcrt.lib')) { continue }
    $arguments += @('-L', "native=$directory")
}
foreach ($registry in (Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.cargo\registry\src') -Directory)) {
    foreach ($directory in (Get-ChildItem -LiteralPath $registry.FullName -Directory -Filter 'windows_x86_64_msvc-*')) {
        $arguments += @('-L', ('native=' + (Join-Path $directory.FullName 'lib')))
    }
}
$savedEnvironment = @{}
foreach ($name in @('CARGO_PKG_NAME','CARGO_PKG_VERSION','CARGO_PKG_AUTHORS','CARGO_PKG_DESCRIPTION','CARGO_MANIFEST_DIR','OUT_DIR')) { $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name) }
try {
    $env:CARGO_PKG_NAME = 'rustmusic-shortcut-check'
    $env:CARGO_PKG_VERSION = '0.0.0'
    $env:CARGO_PKG_AUTHORS = 'RustMusic'
    $env:CARGO_PKG_DESCRIPTION = 'Isolated player shortcut verification'
    $env:CARGO_MANIFEST_DIR = Join-Path $root 'src-tauri'
    $env:OUT_DIR = (Get-ChildItem -LiteralPath (Join-Path $release 'build') -Directory -Filter 'rustmusic-*' | Sort-Object LastWriteTime -Descending | ForEach-Object { Join-Path $_.FullName 'out' } | Where-Object { Test-Path (Join-Path $_ '__global-api-script.js') } | Select-Object -First 1)
    & rustc @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Native shortcut checker compilation failed' }
} finally {
    foreach ($entry in $savedEnvironment.GetEnumerator()) { [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value) }
}
$manifest = Join-Path $PSScriptRoot 'fixtures\player-shortcuts-native\checker.manifest'
$sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$mt = Get-ChildItem -LiteralPath $sdk -Directory | Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'x64\mt.exe' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $mt) { throw 'Windows SDK manifest tool is unavailable' }
& $mt '-manifest' $manifest "-outputresource:$output;#1"
if ($LASTEXITCODE -ne 0) { throw 'Unable to embed test-only Common Controls manifest' }
& $output
if ($LASTEXITCODE -ne 0) { throw 'Native shortcut checks failed' }
@{ passed=$true; nativeModuleSha256=(Get-FileHash -LiteralPath (Join-Path $root 'src-tauri\src\player_shortcuts.rs')).Hash; actualWindowsRegistration=$true; externalConflict=$true; hiddenCallback=$true; focusPreserved=$true; persistenceRestore=$true; scope='Isolated hidden Tauri window, in-memory database and real global-shortcut plugin. Windows WM_HOTKEY message is injected into this checker only; no physical keyboard input or existing player window is used.' } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $out 'native-result.json') -Encoding utf8
