param(
    [string]$Destination = "",
    [string]$AiRuntime = "",
    [string]$ModelDirectory = "",
    [string]$BuildDirectory = "",
    [string]$AutoTuneModuleDirectory = "",
    [string]$VcRuntimeDirectory = "",
    [switch]$IncludeRemix,
    [switch]$SkipModels,
    [switch]$SkipVcRuntime
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $AiRuntime) { $AiRuntime = Join-Path $root "_tools\ai-slim-runtime" }
if (-not $Destination) { $Destination = Join-Path $root "_release\RustMusic-1.0.0-windows-x64" }
$destinationPath = [System.IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $destinationPath) { throw "Destination already exists; choose a new directory: $destinationPath" }
$releaseDirectory = if ($BuildDirectory) {
    (Resolve-Path -LiteralPath $BuildDirectory).Path
} else {
    Join-Path $root "src-tauri\target\release"
}
$exe = Join-Path $releaseDirectory "rustmusic.exe"
$runtime = Get-Content -LiteralPath (Join-Path $AiRuntime "runtime.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$modelSources = @()
if ($SkipModels) {
    if ($ModelDirectory) { throw "SkipModels cannot be combined with ModelDirectory" }
} elseif ($ModelDirectory) {
    $modelSources = @([PSCustomObject]@{ Path = (Resolve-Path -LiteralPath $ModelDirectory).Path; OutputName = "ai1" })
} else {
    $modelSources = @(Get-ChildItem -LiteralPath $releaseDirectory -Directory |
        Where-Object Name -Match '^ai[1-9][0-9]*$' |
        Sort-Object { [int]$_.Name.Substring(2) } |
        ForEach-Object { [PSCustomObject]@{ Path = $_.FullName; OutputName = $_.Name } })
    if ($modelSources.Count -eq 0) {
        $modelSources = @([PSCustomObject]@{ Path = (Join-Path $AiRuntime "models"); OutputName = "ai1" })
    }
}
$models = foreach ($source in $modelSources) {
    $marker = Join-Path $source.Path "model.json"
    $model = if (Test-Path -LiteralPath $marker) { Get-Content -LiteralPath $marker -Raw -Encoding UTF8 | ConvertFrom-Json } else { $runtime }
    $modelName = [string]$model.model
    if (-not $modelName -or [IO.Path]::GetFileName($modelName) -ne $modelName -or [IO.Path]::GetExtension($modelName) -ne ".onnx") { throw "AI model marker must name an ONNX file in the model directory: $($source.OutputName)" }
    $modelPath = Join-Path $source.Path $modelName
    if (-not (Test-Path -LiteralPath $modelPath -PathType Leaf) -or (Get-FileHash -LiteralPath $modelPath -Algorithm SHA256).Hash -ne $model.model_sha256) { throw "AI model checksum mismatch: $($source.OutputName)" }
    $architecture = [string]$model.architecture
    if (-not $architecture) { $architecture = @{ lite = "mdx-hq3"; pro = "bs-roformer-resurrection" }[$model.edition] }
    if ($architecture -notin @("mdx-hq3", "bs-roformer-resurrection")) { throw "Unsupported AI model architecture: $($source.OutputName)" }
    $modelId = [string]$model.package_id
    if (-not $modelId) { $modelId = @{ "mdx-hq3" = "uvr-mdx-inst-hq3"; "bs-roformer-resurrection" = "bs-roformer-resurrection-instrumental" }[$architecture] }
    $modelTitle = [string]$model.name
    if (-not $modelTitle) { $modelTitle = @{ "mdx-hq3" = "UVR MDX Inst HQ3"; "bs-roformer-resurrection" = "BS-RoFormer Resurrection Instrumental" }[$architecture] }
    $description = [string]$model.description
    if (-not $description) { $description = if ($architecture -eq "mdx-hq3") { "轻量伴奏与人声分离，适合日常提取。" } else { "注重伴奏细节和自然度的分离模型，适合追求更高音质。" } }
    $modelVersion = [string]$model.version
    if (-not $modelVersion) { $modelVersion = "1.0.0" }
    [PSCustomObject]@{
        SourcePath = $modelPath
        OutputName = $source.OutputName
        ModelName = $modelName
        Marker = [ordered]@{
            package_id = $modelId; name = $modelTitle; description = $description; version = $modelVersion
            model = $modelName; model_sha256 = ([string]$model.model_sha256).ToLowerInvariant(); architecture = $architecture
        }
    }
}
if (-not $SkipModels -and $models.Count -eq 0) { throw "No AI models found for the installer" }
$studioOneBridge = Join-Path $releaseDirectory "rustmusic-studioone-bridge.dll"
$aiInference = Join-Path $releaseDirectory "rustmusic-ai-inference.dll"
$required = @($exe, $studioOneBridge, $aiInference, (Join-Path $AiRuntime "python\python.exe")) + @($models | ForEach-Object SourcePath)
foreach ($file in $required) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing required file: $file" }
}
foreach ($folder in @("_internal", "ffmpeg", "python")) {
    if (-not (Test-Path -LiteralPath (Join-Path $AiRuntime $folder) -PathType Container)) { throw "Missing AI runtime directory: $folder" }
}
$vcRuntimeFiles = @()
if (-not $SkipVcRuntime) {
    if (-not $VcRuntimeDirectory) {
        $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
        if (Test-Path -LiteralPath $vswhere) {
            $crt = & $vswhere -products '*' -find 'VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT\msvcp140.dll' | Select-Object -First 1
            if ($crt) { $VcRuntimeDirectory = Split-Path -Parent $crt }
        }
    }
    if (-not $VcRuntimeDirectory) { throw "Specify VcRuntimeDirectory using the Visual Studio x64 CRT redist directory" }
    foreach ($name in @("msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll")) {
        if (-not (Test-Path -LiteralPath (Join-Path $VcRuntimeDirectory $name) -PathType Leaf)) { throw "Missing redistributable runtime: $name" }
    }
    $vcRuntimeFiles = @(Get-ChildItem -LiteralPath $VcRuntimeDirectory -File -Filter '*.dll')
}
New-Item -ItemType Directory -Path $destinationPath | Out-Null
Copy-Item -LiteralPath $exe -Destination $destinationPath
Copy-Item -LiteralPath $aiInference -Destination $destinationPath
New-Item -ItemType Directory -Path (Join-Path $destinationPath "resources") | Out-Null
Copy-Item -LiteralPath $studioOneBridge -Destination (Join-Path $destinationPath "resources")
Copy-Item -LiteralPath (Join-Path $root "LICENSE") -Destination (Join-Path $destinationPath "resources")
if ($IncludeRemix) { & (Join-Path $root "installer\copy-remix.ps1") -Destination $destinationPath }
$ai = Join-Path $destinationPath "ai"
New-Item -ItemType Directory -Path $ai | Out-Null
@{ format = $runtime.format; packages = @($runtime.packages) } | ConvertTo-Json -Depth 4 |
    Set-Content -LiteralPath (Join-Path $ai "runtime.json") -Encoding utf8
foreach ($folder in @("_internal", "ffmpeg", "python")) {
    if ($folder -eq "python") {
        New-Item -ItemType Directory -Path (Join-Path $ai "python") | Out-Null
        Get-ChildItem -LiteralPath (Join-Path $AiRuntime $folder) | Where-Object {
            $_.Name -ne "python-3.12.10-embed-amd64.zip" -and
            (-not $SkipVcRuntime -or $_.Name -notmatch '^(msvcp140.*|vcruntime140.*|concrt140|vccorlib140)\.dll$')
        } |
            Copy-Item -Destination (Join-Path $ai "python") -Recurse
    } else {
        Copy-Item -LiteralPath (Join-Path $AiRuntime $folder) -Destination $ai -Recurse
    }
}
$sampleModels = Join-Path $ai "_internal\onnxruntime\datasets"
if ($SkipModels -and (Test-Path -LiteralPath $sampleModels)) {
    Get-ChildItem -LiteralPath $sampleModels -File -Filter '*.onnx' | Remove-Item
}
foreach ($model in $models) {
    $modelOutput = Join-Path $destinationPath $model.OutputName
    New-Item -ItemType Directory -Path $modelOutput | Out-Null
    Copy-Item -LiteralPath $model.SourcePath -Destination $modelOutput
    $model.Marker | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $modelOutput "model.json") -Encoding utf8
}
New-Item -ItemType Directory -Path (Join-Path $destinationPath "docs") | Out-Null
foreach ($notice in @("Open-Source-LICENSE.txt", "Folia-AGPL-3.0-LICENSE.txt", "JIZURA-LICENSE.txt", "RMVPE-LICENSE.txt", "RustMusic-Upstream-Apache-2.0-LICENSE.txt", "使用说明.txt")) {
    Copy-Item -LiteralPath (Join-Path $root "docs\$notice") -Destination (Join-Path $destinationPath "docs")
}
Copy-Item -LiteralPath (Join-Path $root "src-tauri\vendor\signalsmith-stretch\LICENSE.txt") -Destination (Join-Path $destinationPath "docs\Signalsmith-Stretch-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $root "src-tauri\vendor\vst3\pluginterfaces\LICENSE.txt") -Destination (Join-Path $destinationPath "docs\VST3-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $root "src-tauri\vendor\minhook\LICENSE.txt") -Destination (Join-Path $destinationPath "docs\MinHook-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $root "src-tauri\vendor\signalsmith-stretch\signalsmith-linear\LICENSE.txt") -Destination (Join-Path $destinationPath "docs\Signalsmith-Linear-LICENSE.txt")
Copy-Item -LiteralPath (Join-Path $root "src-tauri\vendor\spout2\LICENSE") -Destination (Join-Path $destinationPath "docs\Spout2-LICENSE.txt")
foreach ($notice in @(
    @("pv-overlay\upstream\LICENSE", "PV-Tool-AGPL-3.0-LICENSE.txt"),
    @("pv-overlay\upstream\NOTICE", "PV-Tool-NOTICE.txt"),
    @("pv-overlay\LICENSE.PixiJS", "PixiJS-LICENSE.txt"),
    @("pv-overlay\LICENSE.jieba-wasm", "jieba-wasm-LICENSE.txt"),
    @("pv-overlay\provenance.json", "PV-Tool-provenance.json")
)) {
    Copy-Item -LiteralPath (Join-Path $root $notice[0]) -Destination (Join-Path $destinationPath ("docs\" + $notice[1]))
}
$manifestFiles = @("rustmusic.exe", "rustmusic-ai-inference.dll", "resources\rustmusic-studioone-bridge.dll", "ai\runtime.json", "docs\Spout2-LICENSE.txt")
if ($IncludeRemix) { $manifestFiles += "plugins\Remix.dll" }
foreach ($model in $models) {
    $manifestFiles += "$($model.OutputName)\model.json"
    $manifestFiles += "$($model.OutputName)\$($model.ModelName)"
}
if ($AutoTuneModuleDirectory) {
    $module = Join-Path $destinationPath "modules\autotune"
    $moduleFiles = @("rustmusic-tune-service.exe", "rustmusic_autotune.dll", "rustmusic-autotune-bridge.dll")
    foreach ($name in $moduleFiles) {
        if (!(Test-Path -LiteralPath (Join-Path $AutoTuneModuleDirectory $name) -PathType Leaf)) { throw "Missing AutoTune module file: $name" }
    }
    New-Item -ItemType Directory -Path $module | Out-Null
    foreach ($name in $moduleFiles) {
        Copy-Item -LiteralPath (Join-Path $AutoTuneModuleDirectory $name) -Destination $module
        $manifestFiles += "modules\autotune\$name"
    }
}
# Each executable needs app-local CRT libraries, including the Python subprocess.
$vcTargets = @(".", "ai\python", "ai\ffmpeg")
if ($AutoTuneModuleDirectory) { $vcTargets += "modules\autotune" }
foreach ($target in $vcTargets) {
    foreach ($file in $vcRuntimeFiles) {
        $relative = if ($target -eq ".") { $file.Name } else { "$target\$($file.Name)" }
        Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $destinationPath $relative) -Force
        $manifestFiles += $relative
    }
}
$manifest = foreach ($file in $manifestFiles) {
    $hash = Get-FileHash -LiteralPath (Join-Path $destinationPath $file) -Algorithm SHA256
    [PSCustomObject]@{ path = $file; sha256 = $hash.Hash.ToLowerInvariant() }
}
$manifest | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $destinationPath "resources\manifest.json") -Encoding utf8
Write-Output "Package assembled: $destinationPath"
Write-Warning "Assembly is not a runtime test. Build and test the executable first; verify AI model/device in this directory. Plugin activation and redistribution rights are not transferred."
