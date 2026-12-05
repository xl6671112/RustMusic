param([string]$OutputRoot = 'D:\Codex-release-builds\RustMusic-1.2.20\mp4-test')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
[void][IO.Directory]::CreateDirectory($OutputRoot)
$deps = Join-Path $root 'src-tauri\target\release\deps'
$serde = Get-ChildItem -LiteralPath $deps -Filter 'libserde_json-*.rlib' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $serde) { throw 'Existing native JSON dependency was not found' }
$executable = Join-Path $OutputRoot 'lyrics-video-codecs.exe'
& rustc --edition=2021 --test --crate-name lyrics_video_codecs (Join-Path $PSScriptRoot 'fixtures\lyrics-video-codecs.rs') -o $executable -C opt-level=1 -C lto=fat -C codegen-units=1 -L "dependency=$deps" --extern "serde_json=$($serde.FullName)"
if ($LASTEXITCODE) { throw 'Video codec test fixture compilation failed' }
$env:RUSTMUSIC_VIDEO_TEST_ROOT = $OutputRoot
$env:RUSTMUSIC_VIDEO_TEST_FFMPEG = Join-Path $root '_tools\ai-slim-runtime\ffmpeg\ffmpeg.exe'
try {
    $result = & $executable --test-threads=1 --nocapture 2>&1
    $code = $LASTEXITCODE
    $result | Set-Content -LiteralPath (Join-Path $OutputRoot 'codec-tests.txt')
    $result | Write-Output
    if ($code) { throw 'Video codec regression tests failed' }
} finally {
    Remove-Item Env:RUSTMUSIC_VIDEO_TEST_ROOT -ErrorAction SilentlyContinue
    Remove-Item Env:RUSTMUSIC_VIDEO_TEST_FFMPEG -ErrorAction SilentlyContinue
}
