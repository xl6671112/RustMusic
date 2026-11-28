param([string]$Fixture = 'src-tauri\target\release\examples\lyrics_capture_check.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root 'outputs\lyrics-spout'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$exe = Join-Path $output 'lyrics-spout-check.exe'
Copy-Item -LiteralPath (Join-Path $root $Fixture) -Destination $exe -Force
$receiver = Join-Path $root 'outputs\spout-native-check\Release\spout_roundtrip_check.exe'
$manifestTool = 'C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\mt.exe'
& $manifestTool -nologo '-manifest' (Join-Path $root 'outputs\obs-lyrics-tests.manifest') "-outputresource:$exe;#1"
if ($LASTEXITCODE -ne 0) { throw 'Unable to set isolated fixture manifest' }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SpoutFixtureWindow {
    private delegate bool EnumWindowProc(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowProc callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    public static IntPtr Find(uint target) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((window, parameter) => {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != target) return true;
            var title = new StringBuilder(512);
            GetWindowText(window, title, title.Capacity);
            if (!title.ToString().Contains("请使用游戏捕捉")) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    public static bool ResizeClient(IntPtr window, int width, int height) {
        Rect outer, client;
        if (!GetWindowRect(window, out outer) || !GetClientRect(window, out client)) return false;
        return SetWindowPos(window, IntPtr.Zero, 100, 100,
            width + outer.right - outer.left - client.right + client.left,
            height + outer.bottom - outer.top - client.bottom + client.top, 0x0014);
    }
}
'@
function Read-Reply($Process, [string]$Property) {
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        $line = $Process.StandardOutput.ReadLineAsync()
        if (-not $line.Wait(30000)) { throw "Timed out waiting for $Property" }
        if (-not $line.Result) { throw "Fixture exited while waiting for $Property" }
        $reply = $line.Result | ConvertFrom-Json
        if ($reply.error -or $reply.spoutError) { throw ($reply | ConvertTo-Json -Compress) }
        if ($reply.PSObject.Properties.Name -contains $Property) { return $reply }
    }
    throw "Missing fixture reply: $Property"
}
function Send-Command($Process, $Command) {
    $Process.StandardInput.WriteLine(($Command | ConvertTo-Json -Compress))
    $Process.StandardInput.Flush()
}
function Start-Fixture([string]$Name, [bool]$Window, [string]$Geometry = 'null') {
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.Environment['RUSTMUSIC_CAPTURE_SPOUT_NAME'] = $Name
    $info.Environment['RUSTMUSIC_CAPTURE_WINDOW'] = $(if ($Window) { '1' } else { '0' })
    $info.ArgumentList.Add($Geometry)
    $process = [Diagnostics.Process]::Start($info)
    $ready = Read-Reply $process 'spoutEnabled'
    if (-not $ready.spoutEnabled -or $ready.visible -ne $Window) { throw 'Unexpected fixture output state' }
    Write-Output -NoEnumerate $process
}
function Receive-Frame([string]$Name, [int]$Seconds = 3) {
    $result = & $receiver --receive $Name $Seconds
    if ($LASTEXITCODE -ne 0) { throw "Spout receiver failed: $result" }
    return ($result | ConvertFrom-Json)
}
function Assert-Sender([string]$Name, [bool]$Exists) {
    $result = & $receiver --sender-exists $Name
    $reply = $result | ConvertFrom-Json
    if ($reply.exists -ne $Exists) { throw "Unexpected sender registration: $Name $result" }
}
$first = $null
$second = $null
$nameA = "RustMusic-fixture-A-$PID"
$nameB = "RustMusic-fixture-B-$PID"
try {
    $first = Start-Fixture $nameA $false
    $handle = [SpoutFixtureWindow]::Find($first.Id)
    if ($handle -eq [IntPtr]::Zero -or [SpoutFixtureWindow]::IsWindowVisible($handle)) { throw 'Spout-only fixture exposed its HWND' }
    $hidden = Receive-Frame $nameA
    $second = Start-Fixture $nameB $true '{"width":640,"height":360}'
    $independent = Receive-Frame $nameB
    if ($independent.sizes[0][0] -ne 640 -or $hidden.sizes[0][0] -ne 960) { throw 'Canvas sender sizes leaked between processes' }
    Send-Command $first @{command='window';enabled=$true}
    $shown = Read-Reply $first 'windowOpen'
    if (-not $shown.windowOpen -or -not [SpoutFixtureWindow]::IsWindowVisible($handle)) { throw 'Spout-only fixture did not open its window' }
    $windowAndSpout = Receive-Frame $nameA
    if (-not [SpoutFixtureWindow]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Unable to close isolated window title bar' }
    $closed = Read-Reply $first 'windowOpen'
    if ($closed.windowOpen -or $first.HasExited) { throw 'Closing window stopped its Spout renderer' }
    $afterWindowClose = Receive-Frame $nameA
    Send-Command $first @{command='window';enabled=$true}
    $null = Read-Reply $first 'windowOpen'
    if (-not [SpoutFixtureWindow]::ResizeClient($handle, 640, 360)) { throw 'Unable to resize isolated window' }
    $resized = Receive-Frame $nameA
    if (@($resized.sizes | Where-Object { $_[0] -eq 640 -and $_[1] -eq 360 }).Count -eq 0) { throw 'Spout did not follow canvas resize' }
    Send-Command $first @{command='minimize'}
    Start-Sleep -Milliseconds 300
    if (-not [SpoutFixtureWindow]::IsIconic($handle)) { throw 'Fixture did not minimize' }
    $minimized = Receive-Frame $nameA
    Send-Command $first @{command='spout';enabled=$false}
    $disabled = Read-Reply $first 'spoutEnabled'
    if ($disabled.spoutEnabled -or $first.HasExited) { throw 'Disabling Spout stopped the window renderer' }
    Assert-Sender $nameA $false
    Send-Command $first @{command='spout';enabled=$true}
    $enabled = Read-Reply $first 'spoutEnabled'
    if (-not $enabled.spoutEnabled) { throw 'Unable to enable Spout dynamically' }
    $reenabled = Receive-Frame $nameA
    Send-Command $first @{command='hibernate'}
    if (-not $first.WaitForExit(20000) -or $first.ExitCode -ne 0) { throw 'Spout hibernation did not exit cleanly' }
    Assert-Sender $nameA $false
    if ($second.HasExited) { throw 'Closing one sender also closed the other canvas' }
    $otherStillRunning = Receive-Frame $nameB
    Send-Command $second @{command='close'}
    if (-not $second.WaitForExit(20000) -or $second.ExitCode -ne 0) { throw 'Second sender did not exit cleanly' }
    Assert-Sender $nameB $false
    $report = @{passed=$true; fixture=$exe; spoutOnly=$hidden; independentCanvas=$independent; windowAndSpout=$windowAndSpout; afterWindowClose=$afterWindowClose; resized=$resized; minimized=$minimized; reenabled=$reenabled; otherStillRunning=$otherStillRunning; toggles=$true; senderCleanup=$true; actualObsModified=$false}
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $output 'report.json') -Encoding utf8
    $report | ConvertTo-Json -Depth 8
} finally {
    foreach ($process in @($first,$second)) {
        if ($process -and -not $process.HasExited) {
            try { Send-Command $process @{command='close'} } catch {}
            if (-not $process.WaitForExit(10000)) { $process.Kill() }
        }
    }
}
