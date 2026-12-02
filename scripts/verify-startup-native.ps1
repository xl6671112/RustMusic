$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'outputs\startup-tests'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$manifest = Join-Path $root 'src-tauri\windows-app-manifest.xml'
$manifestHash = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
$sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
$mt = Get-ChildItem -LiteralPath $sdk -Directory |
    Sort-Object Name -Descending |
    ForEach-Object { Join-Path $_.FullName 'x64\mt.exe' } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
if (-not $mt) { throw 'Windows SDK manifest tool was not found' }
$build = & cargo test --manifest-path (Join-Path $root 'src-tauri\Cargo.toml') --bin rustmusic --locked --features custom-protocol --no-run --message-format=json 2> (Join-Path $out 'build-stderr.txt')
if ($LASTEXITCODE) { throw 'Native startup test build failed; see build-stderr.txt' }
$artifact = $build | ForEach-Object {
    try { $_ | ConvertFrom-Json } catch { }
} | Where-Object { $_.reason -eq 'compiler-artifact' -and $_.profile.test -and $_.target.name -eq 'rustmusic' -and $_.executable } | Select-Object -Last 1
if (-not $artifact) { throw 'Cargo did not return a native test executable' }
$source = [IO.Path]::GetFullPath($artifact.executable)
$sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
$copy = Join-Path $out 'startup-unit-tests.exe'
$passed = $false
$testCount = 0
$exitCode = $null
try {
    Copy-Item -LiteralPath $source -Destination $copy -Force
    $testManifest = Join-Path $out 'unit-tests-as-invoker.manifest'
    & $mt "-inputresource:$copy;#1" "-out:$testManifest" | Set-Content (Join-Path $out 'manifest-extract.txt')
    if ($LASTEXITCODE) { throw 'Cannot extract derived test manifest' }
    $xml = Get-Content -LiteralPath $testManifest -Raw
    if (-not $xml.Contains('level="requireAdministrator"')) { throw 'Unexpected generated test execution level' }
    $xml.Replace('level="requireAdministrator"', 'level="asInvoker"') | Set-Content -LiteralPath $testManifest -Encoding utf8
    & $mt '-manifest' $testManifest "-outputresource:$copy;#1" | Set-Content (Join-Path $out 'manifest-embed.txt')
    if ($LASTEXITCODE) { throw 'Cannot embed test-only manifest' }
    $text = & $copy startup_ --nocapture 2>&1
    $exitCode = $LASTEXITCODE
    $text | Set-Content -LiteralPath (Join-Path $out 'startup.txt')
    $text | Write-Output
    $summary = [regex]::Match(($text -join "`n"), 'test result: ok\. (\d+) passed; (\d+) failed;')
    if ($exitCode -ne 0 -or -not $summary.Success) { throw 'Native startup regression tests failed or returned no successful summary' }
    $testCount = [int]$summary.Groups[1].Value
    if ($testCount -le 0 -or [int]$summary.Groups[2].Value -ne 0) { throw 'Startup regression check requires at least one passing test and zero failures' }
    $passed = $true
} finally {
    $manifestUnchanged = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -eq $manifestHash
    $sourceUnchanged = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -eq $sourceHash
    [ordered]@{
        version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
        passed = $passed -and $manifestUnchanged -and $sourceUnchanged
        filter = 'startup_'; passedTests = $testCount; exitCode = $exitCode
        originalTestExecutable = $source; originalSHA256 = $sourceHash
        officialManifestUnchanged = $manifestUnchanged; originalTestExecutableUnchanged = $sourceUnchanged
        derivedTestExecutable = $copy
        realPlayerStarted = $false; realAudioDevicesChanged = $false; missingWebView2Simulated = $false
        scope = 'Code regression tests only. No real player launch, real audio device changes or missing WebView2 simulation.'
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $out 'result.json')
    if (-not $manifestUnchanged -or -not $sourceUnchanged) { throw 'Official manifest or original generated test executable changed during validation' }
}
