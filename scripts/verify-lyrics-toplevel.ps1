# Build lyrics_capture_check with custom-protocol,acceptance-tests first.
param(
    [string]$PlayerPath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'src-tauri\target\release\examples\lyrics_capture_check.exe'),
    [string]$SpoutProbePath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'outputs\spout-native-check\Release\spout_roundtrip_check.exe')
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$output = Join-Path $root ('outputs\lyrics-toplevel\' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Path $output -Force | Out-Null
$exe = Join-Path $output 'rustmusic.exe'
Copy-Item -LiteralPath $PlayerPath -Destination $exe
$manifestTool = 'C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\mt.exe'
& $manifestTool -nologo '-manifest' (Join-Path $root 'outputs\obs-lyrics-tests.manifest') "-outputresource:$exe;#1"
if ($LASTEXITCODE -ne 0) { throw 'Unable to set the isolated player manifest' }
if (-not (Test-Path -LiteralPath $SpoutProbePath)) { throw 'Build the native Spout receiver probe first' }

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public sealed class TopLevelLyricsFixture : IDisposable {
    private readonly TcpListener listener;
    private readonly Thread worker;
    private readonly byte[] response;
    private int requests;
    public string Url { get; private set; }
    public int Requests { get { return requests; } }
    public TopLevelLyricsFixture(string html) {
        var body = Encoding.UTF8.GetBytes(html);
        var header = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n");
        response = new byte[header.Length + body.Length];
        Buffer.BlockCopy(header, 0, response, 0, header.Length);
        Buffer.BlockCopy(body, 0, response, header.Length, body.Length);
        listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        Url = "http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port + "/";
        worker = new Thread(() => {
            try {
                while (true) using (var client = listener.AcceptTcpClient()) {
                    try {
                        client.ReceiveTimeout = 3000;
                        var stream = client.GetStream();
                        var buffer = new byte[8192];
                        stream.Read(buffer, 0, buffer.Length);
                        stream.Write(response, 0, response.Length);
                        Interlocked.Increment(ref requests);
                    } catch (IOException) {}
                }
            } catch (SocketException) {} catch (ObjectDisposedException) {}
        });
        worker.IsBackground = true;
        worker.Start();
    }
    public void Dispose() { listener.Stop(); worker.Join(5000); }
}
public static class TopLevelLyricsWindow {
    private delegate bool EnumWindowProc(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowProc callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int count);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    public static string ClassName(IntPtr window) {
        var name = new StringBuilder(256);
        if (GetClassName(window, name, name.Capacity) == 0) throw new InvalidOperationException("Unable to read the capture window class");
        return name.ToString();
    }
    public static IntPtr Find(uint targetProcessId) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((window, parameter) => {
            uint processId;
            GetWindowThreadProcessId(window, out processId);
            if (processId != targetProcessId) return true;
            var title = new StringBuilder(512);
            GetWindowText(window, title, title.Capacity);
            if (!title.ToString().Contains("\u8bf7\u4f7f\u7528\u6e38\u620f\u6355\u6349")) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
}
'@

$html = @'
<!doctype html><style>html,body{margin:0;background:transparent;overflow:hidden}div{position:absolute;left:90px;top:100px;color:#fff;font:64px sans-serif;text-shadow:0 0 24px #e040e0;animation:move 1s linear infinite alternate}@keyframes move{to{transform:translateX(260px)}}span{color:rgba(50,220,100,.45)}i{position:absolute;top:20px;width:40px;height:40px}#opaque{left:20px;background:#fff}#translucent{left:80px;background:rgba(50,220,100,.45)}#glow{left:140px;background:rgba(224,64,224,.35);box-shadow:0 0 18px rgba(224,64,224,.35)}</style><i id="opaque"></i><i id="translucent"></i><i id="glow"></i><div>TopLevel <span>Spout</span></div>
'@
$fixture = [TopLevelLyricsFixture]::new($html)
$sessions = [Collections.Generic.List[object]]::new()

function Wait-Message($Session, [scriptblock]$Predicate, [int]$TimeoutMilliseconds = 30000) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMilliseconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        $line = $Session.Process.StandardOutput.ReadLineAsync()
        $remaining = [Math]::Max(1, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds)
        if (-not $line.Wait($remaining)) { throw "Renderer response timed out: $($Session.Id)" }
        if ($null -eq $line.Result) { throw "Renderer pipe closed unexpectedly: $($Session.Id)" }
        $Session.Messages.Add($line.Result)
        $message = $line.Result | ConvertFrom-Json
        if ($message.error -or $message.spoutError) { throw "Renderer error: $($line.Result)" }
        if (& $Predicate $message) { return $message }
    }
    throw "Expected renderer response was not received: $($Session.Id)"
}
function Send-Command($Session, $Command) {
    $Session.Process.StandardInput.WriteLine(($Command | ConvertTo-Json -Compress))
    $Session.Process.StandardInput.Flush()
}
function Get-OwnedTree($Session) {
    $all = @(Get-CimInstance Win32_Process)
    $renderer = @($all | Where-Object { $_.ExecutablePath -eq $exe -and $_.CommandLine.Contains($Session.Id) -and $_.CommandLine.Contains('--lyrics-capture') })
    if (-not $renderer.Count) { return @() }
    $ids = @($renderer.ProcessId)
    do {
        $added = @($all | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | ForEach-Object ProcessId)
        $ids += $added
    } while ($added.Count)
    $processes = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
    foreach ($process in $processes) { $null = $process.Handle }
    return $processes
}
function Start-Session([bool]$Window, [bool]$Spout, [string]$Geometry = 'null') {
    $id = 'toplevel-' + [Guid]::NewGuid().ToString('N')
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($argument in @('--lyrics-capture', $id, "TopLevel fixture $id", $Geometry, (@{window=$Window;spout=$Spout} | ConvertTo-Json -Compress))) { $info.ArgumentList.Add($argument) }
    foreach ($key in @('RUSTMUSIC_CAPTURE_FRAME_DIRECTORY','RUSTMUSIC_CAPTURE_TEST_EXIT','RUSTMUSIC_CAPTURE_PERFORMANCE_PATH')) { $info.Environment.Remove($key) | Out-Null }
    $info.Environment['RUSTMUSIC_CAPTURE_SOURCE_URL'] = $fixture.Url
    $info.Environment['WEBVIEW2_USER_DATA_FOLDER'] = Join-Path $output "webview-$id"
    $session = @{ Id=$id; Process=[Diagnostics.Process]::Start($info); Messages=[Collections.Generic.List[string]]::new(); Tree=@(); RendererId=0 }
    $sessions.Add($session)
    $ready = Wait-Message $session { param($value) $null -ne $value.visible }
    if ($ready.windowOpen -ne $Window -or $ready.visible -ne $Window -or $ready.spoutEnabled -ne $Spout) { throw 'Unexpected initial output states' }
    if ($ready.appUserModelId -ne 'com.rustmusic.lyrics') { throw 'The renderer did not set its independent taskbar AppUserModelID' }
    $session.AppUserModelId = $ready.appUserModelId
    if ($session.Process.HasExited) { throw 'The lyric renderer exited before its window was verified' }
    $renderer = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $exe -and $_.CommandLine.Contains($id) -and $_.CommandLine.Contains('--lyrics-capture') })
    if ($renderer.Count -ne 1) { throw 'Expected exactly one isolated lyric renderer' }
    if ($renderer[0].ProcessId -ne $session.Process.Id) { throw 'Unexpected renderer process identity' }
    $session.RendererId = [int]$renderer[0].ProcessId
    $session.Tree = @(Get-OwnedTree $session)
    $session.Window = [TopLevelLyricsWindow]::Find($session.RendererId)
    if ($session.Window -eq [IntPtr]::Zero -or [TopLevelLyricsWindow]::GetWindow($session.Window, 4) -ne [IntPtr]::Zero -or [TopLevelLyricsWindow]::GetParent($session.Window) -ne [IntPtr]::Zero) { throw 'The lyric window has a parent or owner instead of being top-level' }
    if (([TopLevelLyricsWindow]::GetWindowLongPtr($session.Window, -16).ToInt64() -band 0x40000000) -ne 0) { throw 'The lyric window still has WS_CHILD style' }
    if ([TopLevelLyricsWindow]::ClassName($session.Window) -ne 'RustMusicLyricsCapture') { throw 'The lyric window shares the player window class' }
    return $session
}
function Invoke-SpoutProbe([string[]]$ProbeArguments, [int]$ExpectedExitCode = 0) {
    $info = [Diagnostics.ProcessStartInfo]::new($SpoutProbePath)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    foreach ($argument in $ProbeArguments) { $info.ArgumentList.Add($argument) }
    $probe = [Diagnostics.Process]::Start($info)
    try {
        if (-not $probe.WaitForExit(15000)) { $probe.Kill(); throw 'Spout receiver timed out' }
        $stdout = $probe.StandardOutput.ReadToEnd()
        $stderr = $probe.StandardError.ReadToEnd()
        if ($probe.ExitCode -ne $ExpectedExitCode) { throw "Spout probe failed ($($probe.ExitCode)): $stdout $stderr" }
        return ($stdout | ConvertFrom-Json)
    } finally { $probe.Dispose() }
}
function Check-Spout($Session, [string]$Label) {
    $result = Invoke-SpoutProbe @('--receive', "RustMusic-Lyrics-$($Session.Id)", '3')
    $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $output "$Label-spout.json") -Encoding utf8
    return $result
}
function Check-SenderReleased($Session) {
    $result = Invoke-SpoutProbe @('--sender-exists', "RustMusic-Lyrics-$($Session.Id)") 3
    if ($result.exists -ne $false) { throw 'Spout sender remained registered after shutdown' }
}
function Wait-Released($Session) {
    $end = $Session.Process.StandardOutput.ReadToEndAsync()
    if (-not $end.Wait(20000)) { throw 'Renderer retained its output pipe after shutdown' }
    if ($end.Result.Trim()) { $Session.Messages.Add($end.Result.Trim()) }
    if (-not $Session.Process.WaitForExit(5000) -or $Session.Process.ExitCode -ne 0) { throw 'The renderer did not exit cleanly' }
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        $remaining = @($Session.Tree | Where-Object { -not $_.HasExited })
        if (-not $remaining.Count) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Isolated renderer/WebView processes remain alive: $($remaining.Id -join ', ')"
}

try {
    $first = Start-Session $true $true
    $normal = Check-Spout $first 'window-open'
    Send-Command $first @{command='minimize'}
    $minimizeDeadline = [DateTime]::UtcNow.AddSeconds(5)
    while (-not [TopLevelLyricsWindow]::IsIconic($first.Window)) {
        if ([DateTime]::UtcNow -gt $minimizeDeadline) { throw 'The isolated capture window did not minimize' }
        Start-Sleep -Milliseconds 50
    }
    $minimized = Check-Spout $first 'window-minimized'
    Send-Command $first @{command='window';enabled=$true}
    $null = Wait-Message $first { param($value) $value.windowOpen -eq $true -and $value.visible -eq $true }
    if ([TopLevelLyricsWindow]::IsIconic($first.Window)) { throw 'The isolated capture window did not restore' }
    if (-not [TopLevelLyricsWindow]::PostMessage($first.Window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Unable to close the lyric title bar' }
    $null = Wait-Message $first { param($value) $value.windowOpen -eq $false -and $value.visible -eq $false }
    if ([TopLevelLyricsWindow]::IsWindowVisible($first.Window)) { throw 'Title-bar close left the capture window visible' }
    $closed = Check-Spout $first 'window-closed'
    Send-Command $first @{command='window';enabled=$true}
    $null = Wait-Message $first { param($value) $value.windowOpen -eq $true -and $value.visible -eq $true }
    if (-not [TopLevelLyricsWindow]::IsWindowVisible($first.Window)) { throw 'Reopening did not show the capture window' }
    $reopened = Check-Spout $first 'window-reopened'
    $first.Tree = @(Get-OwnedTree $first)
    if (@($first.Tree | Where-Object ProcessName -eq 'msedgewebview2').Count -lt 1) { throw 'The fixture did not exercise WebView2 rendering' }
    $memory = ($first.Tree | Measure-Object WorkingSet64 -Sum).Sum
    Send-Command $first @{command='hibernate'}
    $geometry = (Wait-Message $first { param($value) $null -ne $value.geometry }).geometry
    Wait-Released $first
    Check-SenderReleased $first

    $second = Start-Session $false $true ($geometry | ConvertTo-Json -Compress)
    if ([TopLevelLyricsWindow]::IsWindowVisible($second.Window)) { throw 'Spout-only output unexpectedly displayed a window' }
    $spoutOnly = Check-Spout $second 'spout-only'
    if (@($spoutOnly.sizes).Count -ne 1 -or $spoutOnly.sizes[0][0] -ne $geometry.width -or $spoutOnly.sizes[0][1] -ne $geometry.height) { throw 'Restoring the renderer changed its saved output resolution' }
    $second.Tree = @(Get-OwnedTree $second)
    $second.Process.StandardInput.Close()
    Wait-Released $second
    Check-SenderReleased $second
    if ($fixture.Requests -lt 2) { throw 'The renderer did not use the isolated HTTP fixture' }
    $report = [ordered]@{
        passed=$true; isolatedUrl=$fixture.Url; requests=$fixture.Requests
        rendererIds=@($first.RendererId,$second.RendererId)
        independentWindowOwner=$true; noChildStyle=$true; windowClass='RustMusicLyricsCapture'; pipesConnected=$true
        appUserModelIds=@($first.AppUserModelId,$second.AppUserModelId)
        closeWindowKeepsSpout=$true; reopenWindow=$true; minimizedSpoutFrames=$true; spoutOnly=$true
        hibernateReleasedProcessIds=@($first.Tree.Id); releasedWorkingSetBytes=$memory
        eofReleasedProcessIds=@($second.Tree.Id); spoutSendersReleased=$true; geometry=$geometry
        frames=@{normal=$normal;minimized=$minimized;closed=$closed;reopened=$reopened;spoutOnly=$spoutOnly}
    }
    $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $output 'report.json') -Encoding utf8
    Write-Output ($report | ConvertTo-Json -Depth 10)
} finally {
    foreach ($session in $sessions) {
        try { $session.Process.StandardInput.Close() } catch {}
        $owned = @($session.Tree) + @(Get-OwnedTree $session)
        foreach ($process in $owned) {
            try { if (-not $process.WaitForExit(5000)) { $process.Kill() } } catch {}
        }
        $session.Messages | Set-Content -LiteralPath (Join-Path $output "$($session.Id)-stdout.log") -Encoding utf8
        $session.Process.Dispose()
    }
    $fixture.Dispose()
}
