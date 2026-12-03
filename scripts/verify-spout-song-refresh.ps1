param([string]$Fixture = 'src-tauri/target/release/examples/lyrics_capture_check.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'outputs/spout-song-refresh'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$exe = Join-Path $output 'lyrics-spout-check.exe'
Copy-Item -LiteralPath (Join-Path $root $Fixture) -Destination $exe -Force
& 'C:/Program Files (x86)/Windows Kits/10/bin/10.0.26100.0/x64/mt.exe' -nologo '-manifest' (Join-Path $root 'outputs/obs-lyrics-tests.manifest') "-outputresource:$exe;#1"
if ($LASTEXITCODE -ne 0) { throw 'Fixture manifest failed' }
$receiver = Join-Path $root 'outputs/spout-native-check/Release/spout_roundtrip_check.exe'
$name = "RustMusic-song-refresh-$PID"
$info = [Diagnostics.ProcessStartInfo]::new($exe)
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardInput = $true
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$info.Environment['RUSTMUSIC_CAPTURE_SPOUT_NAME'] = $name
$info.Environment['RUSTMUSIC_CAPTURE_WINDOW'] = '0'
$sender = [Diagnostics.Process]::Start($info)
$continuous = $null
try {
    $ready = $sender.StandardOutput.ReadLineAsync()
    if (-not $ready.Wait(35000)) { throw 'Fixture startup timed out' }
    $ready.Result | Set-Content (Join-Path $output 'ready.json')
    if (-not ($ready.Result | ConvertFrom-Json).spoutEnabled) { throw "Fixture startup failed: $($ready.Result)" }
    $baseline = & $receiver --receive $name 3
    $baseline | Set-Content (Join-Path $output 'baseline.json')
    if ($LASTEXITCODE -ne 0) { throw "Initial Spout image failed: $baseline" }
    $receiveInfo = [Diagnostics.ProcessStartInfo]::new($receiver)
    $receiveInfo.UseShellExecute = $false
    $receiveInfo.CreateNoWindow = $true
    $receiveInfo.RedirectStandardOutput = $true
    $receiveInfo.RedirectStandardError = $true
    foreach ($argument in @('--receive', $name, '12')) { $receiveInfo.ArgumentList.Add($argument) }
    $continuous = [Diagnostics.Process]::Start($receiveInfo)
    Start-Sleep -Seconds 2
    foreach ($sequence in @(1, 2, 3)) {
        $sender.StandardInput.WriteLine((@{command='spout-refresh'; sequence=$sequence} | ConvertTo-Json -Compress))
        $sender.StandardInput.Flush()
        Start-Sleep -Seconds 2
        if ($sender.HasExited) { throw "Sender exited during refresh: $($sender.StandardOutput.ReadToEnd()) $($sender.StandardError.ReadToEnd())" }
    }
    if (-not $continuous.WaitForExit(25000)) { throw 'Continuous receiver timed out' }
    $received = $continuous.StandardOutput.ReadToEnd()
    $received | Set-Content (Join-Path $output 'continuous.json')
    if ($continuous.ExitCode -ne 0) { throw "Continuous Spout receiver failed: $received $($continuous.StandardError.ReadToEnd())" }
    $after = & $receiver --receive $name 3
    $after | Set-Content (Join-Path $output 'after-refresh.json')
    if ($LASTEXITCODE -ne 0) { throw "Post-refresh Spout image failed: $after" }
    @{passed=$true; baseline=($baseline | ConvertFrom-Json); continuous=($received | ConvertFrom-Json); after=($after | ConvertFrom-Json)} | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $output 'report.json')
    Get-Content (Join-Path $output 'report.json')
} finally {
    if (-not $sender.HasExited) {
        $sender.StandardInput.WriteLine('{"command":"close"}')
        $sender.StandardInput.Flush()
        if (-not $sender.WaitForExit(10000)) { $sender.Kill() }
    }
    if ($continuous -and -not $continuous.HasExited) { $continuous.Kill() }
}
