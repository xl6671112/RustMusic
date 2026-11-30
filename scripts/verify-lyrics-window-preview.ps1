param(
    [string]$Executable,
    [string]$RunName = 'fixed',
    [switch]$ExpectLegacyFailure
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Executable) { $Executable = Join-Path $root 'src-tauri\target\release\examples\lyrics_capture_check.exe' }
$output = Join-Path $root "outputs\lyrics-window-preview\$RunName"
New-Item -ItemType Directory -Path $output -Force | Out-Null
$source = (Resolve-Path -LiteralPath $Executable).Path
$exe = Join-Path $output 'lyrics-capture-check.exe'
if ($source -ne $exe) { Copy-Item -LiteralPath $source -Destination $exe -Force }
$manifestTool = 'C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\mt.exe'
& $manifestTool -nologo '-manifest' (Join-Path $root 'outputs\obs-lyrics-tests.manifest') "-outputresource:$exe;#1"
if ($LASTEXITCODE -ne 0) { throw 'Unable to set test executable manifest' }
Add-Type -AssemblyName System.Drawing
if (-not ('LyricsWindowPreview' -as [type])) {
    Add-Type -ReferencedAssemblies System.Drawing.Common,System.Drawing.Primitives,System.Private.Windows.GdiPlus,System.Private.Windows.Core -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public static class LyricsWindowPreview {
    private delegate bool EnumWindowProc(IntPtr window, IntPtr parameter);
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowProc callback, IntPtr parameter);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int count);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rect rectangle);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rectangle);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    public static IntPtr Find(uint targetProcessId) {
        IntPtr result = IntPtr.Zero;
        EnumWindows((window, parameter) => {
            uint processId;
            GetWindowThreadProcessId(window, out processId);
            if (processId != targetProcessId) return true;
            var title = new StringBuilder(512);
            GetWindowText(window, title, title.Capacity);
            if (!title.ToString().Contains("请使用游戏捕捉")) return true;
            result = window;
            return false;
        }, IntPtr.Zero);
        return result;
    }
    public static void Raise(IntPtr window) {
        // Only the isolated fixture is raised so its pixels are not occluded.
        if (!SetWindowPos(window, new IntPtr(-1), 20, 20, 0, 0, 0x0011)) throw new Exception("Unable to raise preview fixture");
    }
    public static void Capture(IntPtr window, string path) {
        Rect rectangle;
        var origin = new Point();
        if (!GetClientRect(window, out rectangle) || !ClientToScreen(window, ref origin)) throw new Exception("Unable to locate fixture client area");
        using (var bitmap = new Bitmap(rectangle.right, rectangle.bottom, PixelFormat.Format32bppArgb)) {
            using (var graphics = Graphics.FromImage(bitmap)) graphics.CopyFromScreen(origin.x, origin.y, 0, 0, bitmap.Size, CopyPixelOperation.SourceCopy);
            bitmap.Save(path, ImageFormat.Png);
        }
    }
    public static void ResizeClient(IntPtr window, int width, int height) {
        Rect client, outer;
        if (!GetClientRect(window, out client) || !GetWindowRect(window, out outer)) throw new Exception("Unable to locate fixture dimensions");
        if (!SetWindowPos(window, IntPtr.Zero, 0, 0, width+outer.right-outer.left-client.right, height+outer.bottom-outer.top-client.bottom, 0x0016)) throw new Exception("Unable to resize preview fixture");
    }
    public static int[] Dimensions(string path) {
        using (var bitmap = new Bitmap(path)) return new int[] {bitmap.Width,bitmap.Height};
    }
    public static int[] Sample(string path, int x, int y) {
        using (var bitmap = new Bitmap(path)) {
            var color = bitmap.GetPixel(x,y);
            return new int[] {color.R,color.G,color.B};
        }
    }
}
'@
}
$process = $null
$reportPath = Join-Path $output 'report.json'
try {
    $info = [Diagnostics.ProcessStartInfo]::new($exe)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.ArgumentList.Add('{"width":960,"height":540,"x":20,"y":20}')
    $info.Environment['RUSTMUSIC_CAPTURE_STATIC_FIXTURE'] = '1'
    $process = [Diagnostics.Process]::Start($info)
    $ready = $process.StandardOutput.ReadLineAsync()
    if (-not $ready.Wait(30000) -or -not $ready.Result -or ($ready.Result | ConvertFrom-Json).visible -ne $true) { throw 'Preview fixture did not become ready' }
    $window = [LyricsWindowPreview]::Find($process.Id)
    if ($window -eq [IntPtr]::Zero) { throw 'Fixture window was not found' }
    [LyricsWindowPreview]::Raise($window)
    Start-Sleep -Seconds 2
    $screenshot = Join-Path $output 'preview.png'
    [LyricsWindowPreview]::Capture($window, $screenshot)
    $samples = [ordered]@{
        background = [LyricsWindowPreview]::Sample($screenshot,5,5)
        opaque = [LyricsWindowPreview]::Sample($screenshot,40,40)
        translucent = [LyricsWindowPreview]::Sample($screenshot,100,40)
        glowCenter = [LyricsWindowPreview]::Sample($screenshot,160,40)
        glowEdge = [LyricsWindowPreview]::Sample($screenshot,185,40)
        whiteGlowEdge = [LyricsWindowPreview]::Sample($screenshot,400,320)
        whiteGlowFar = [LyricsWindowPreview]::Sample($screenshot,400,280)
    }
    $failures = @()
    if (@($samples.background | Where-Object { $_ -gt 3 }).Count) { $failures += 'Preview background is not black' }
    if (@($samples.opaque | Where-Object { $_ -lt 250 }).Count) { $failures += 'Opaque preview changed' }
    # A window ignores swap-chain alpha; displaying straight RGB here makes faint glows solid.
    $expected = @(23,99,45)
    for ($channel=0; $channel -lt 3; $channel++) {
        if ([Math]::Abs($samples.translucent[$channel]-$expected[$channel]) -gt 5) { $failures += 'Native preview must composite semi-transparent source over black once'; break }
    }
    if ($samples.glowEdge[0] -ge $samples.glowCenter[0]-10 -or $samples.glowEdge[2] -ge $samples.glowCenter[2]-10) { $failures += 'Glow edge must fade instead of displaying full source RGB' }
    if ($samples.whiteGlowEdge[0] -lt 1 -or $samples.whiteGlowEdge[0] -gt 160 -or $samples.whiteGlowFar[0] -ge $samples.whiteGlowEdge[0]) { $failures += 'Double white drop-shadow must fade without becoming an opaque white region' }
    [LyricsWindowPreview]::ResizeClient($window,1100,620)
    Start-Sleep -Seconds 2
    $resizedScreenshot = Join-Path $output 'preview-resized.png'
    [LyricsWindowPreview]::Capture($window,$resizedScreenshot)
    $dimensions = [LyricsWindowPreview]::Dimensions($resizedScreenshot)
    $resizedProbe = [LyricsWindowPreview]::Sample($resizedScreenshot,1060,580)
    if ($dimensions[0] -ne 1100 -or $dimensions[1] -ne 620) { $failures += 'Preview fixture did not resize to the requested client dimensions' }
    for ($channel=0; $channel -lt 3; $channel++) {
        if ([Math]::Abs($resizedProbe[$channel]-$expected[$channel]) -gt 5) { $failures += 'Resized native preview must composite the newly positioned translucent probe'; break }
    }
    $report = [ordered]@{passed=($failures.Count -eq 0);expectedLegacyFailure=$ExpectLegacyFailure.IsPresent;executableSha256=(Get-FileHash -LiteralPath $exe).Hash;samples=$samples;expectedTranslucent=$expected;resizedDimensions=$dimensions;resizedProbe=$resizedProbe;failures=$failures;screenshot=$screenshot;resizedScreenshot=$resizedScreenshot;scope='Native desktop preview only; transparent game-capture and Spout outputs have separate tests'}
    $report | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $reportPath -Encoding utf8
    if ($ExpectLegacyFailure) {
        if ($failures.Count -eq 0) { throw 'Legacy renderer unexpectedly passed; regression does not reproduce the issue' }
        Write-Output "PASS: reproduced legacy native-preview alpha failure. $reportPath"
    } elseif ($failures.Count) { throw ($failures -join '; ') }
    else { Write-Output "PASS: native preview preserves translucent colors and fading glow. $reportPath" }
} finally {
    if ($process -and -not $process.HasExited) {
        try { $process.StandardInput.WriteLine('{"command":"close"}'); $process.StandardInput.Flush() } catch {}
        if (-not $process.WaitForExit(10000)) { $process.Kill(); $process.WaitForExit() }
    }
}
