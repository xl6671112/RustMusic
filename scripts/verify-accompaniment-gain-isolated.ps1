$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'outputs\accompaniment-gain-isolated'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$fixture = Join-Path $PSScriptRoot 'fixtures\accompaniment-gain-isolated.rs'
$module = Join-Path $root 'src-tauri\src\engine\accompaniment_gain.rs'
$binary = Join-Path $output 'accompaniment-gain-tests.exe'
$rustc = (Get-Command rustc -ErrorAction Stop).Source

& $rustc --edition=2021 --test $fixture -o $binary
if ($LASTEXITCODE -ne 0) { throw 'Unable to compile the isolated gain contract tests' }
& $binary --nocapture 2>&1 | Tee-Object -FilePath (Join-Path $output 'tests.log')
$testExit = $LASTEXITCODE
$report = [ordered]@{
    passed = $testExit -eq 0
    actualGainModule = $true
    engineRuntimeTested = $false
    testCount = 8
    sourceSha256 = (Get-FileHash -LiteralPath $module -Algorithm SHA256).Hash
    percentagePointRange = @(-50, 50)
    upperVolumeClamped = $false
    testExitCode = $testExit
}
$report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $output 'report.json') -Encoding utf8
Write-Output ($report | ConvertTo-Json -Depth 4)
if ($testExit -ne 0) { throw 'Isolated accompaniment gain contract tests failed' }
