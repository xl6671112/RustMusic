param([Parameter(Mandatory)][string]$PackageDirectory)

$ErrorActionPreference = 'Stop'
$package = (Resolve-Path -LiteralPath $PackageDirectory).Path
$manifest = @(Get-Content -LiteralPath (Join-Path $package 'resources\manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json)
$required = @('rustmusic.exe', 'rustmusic-ai-inference.dll', 'resources\rustmusic-studioone-bridge.dll', 'ai\runtime.json', 'docs\Spout2-LICENSE.txt')
if (Test-Path -LiteralPath (Join-Path $package 'resources\component_setup.exe')) { $required += 'resources\component_setup.exe' }
foreach ($name in $required) {
    $path = Join-Path $package $name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing player dependency: $name" }
    $entry = @($manifest | Where-Object { $_.path.Replace('/', '\') -eq $name })
    if ($entry.Count -ne 1 -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $entry[0].sha256) {
        throw "Player dependency is not verified by the package manifest: $name"
    }
}

$allowedExecutables = @('rustmusic.exe', 'resources\component_setup.exe', 'ai\python\python.exe',
    'ai\python\pythonw.exe', 'ai\ffmpeg\ffmpeg.exe', 'modules\autotune\rustmusic-tune-service.exe')
foreach ($file in Get-ChildItem -LiteralPath $package -Recurse -File -Filter '*.exe') {
    $relative = $file.FullName.Substring($package.TrimEnd('\').Length + 1)
    if ($relative -notin $allowedExecutables) { throw "Unexpected executable in player package: $relative" }
}
Write-Output 'PASS: player dependencies and Spout license match the manifest; unexpected executables are excluded.'
