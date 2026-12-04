param(
    [Parameter(Mandatory)][string]$BaseDirectory,
    [Parameter(Mandatory)][string]$Destination,
    [string]$ModelCatalogUrl = 'https://music.xn--hlr32k.com/api/models?include=mel-roformer',
    [string]$ModelCatalog = '',
    [string]$ModelArchiveCache = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$base = (Resolve-Path -LiteralPath $BaseDirectory).Path
$output = [IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $output) { throw 'Refusing to overwrite component output' }
$utf8 = [Text.UTF8Encoding]::new($false)
function Write-Json($Value, [string]$Path) { [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 16) + "`n", $utf8) }
function Stream-Hash($Stream) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { [Convert]::ToHexString($hash.ComputeHash($Stream)).ToLowerInvariant() } finally { $hash.Dispose() }
}
function Check-Url([string]$Value) {
    $uri = $null
    if (-not [uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Fragment) { throw 'Model downloads require HTTPS URLs without credentials or fragments' }
}
function Safe-Path([string]$Value) {
    if (-not $Value -or $Value.Length -gt 240 -or $Value.Contains('\') -or $Value.Contains(':')) { return $false }
    foreach ($part in $Value.Split('/')) {
        if (-not $part -or $part -in @('.', '..') -or $part -match '[<>"|?*\x00-\x1f]' -or $part -match '[. ]$' -or $part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') { return $false }
    }
    return $true
}
function Check-Archive($Component, [string]$Directory) {
    if (-not (Safe-Path $Component.archiveName) -or $Component.archiveName.Contains('/')) { throw 'Unsafe component archive name' }
    $path = Join-Path $Directory $Component.archiveName
    if ((Get-Item -LiteralPath $path).Length -ne $Component.size -or (Get-FileHash -LiteralPath $path).Hash -ne $Component.sha256) { throw "Archive checksum differs: $($Component.id)" }
    $zip = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        if ($zip.Entries.Count -ne $Component.files.Count) { throw 'Component archive inventory differs' }
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entry in $zip.Entries) {
            $file = @($Component.files | Where-Object path -CEQ $entry.FullName)
            if (-not (Safe-Path $entry.FullName) -or -not $seen.Add($entry.FullName) -or $file.Count -ne 1 -or $entry.Length -ne $file[0].size) { throw 'Component archive inventory differs' }
            $stream = $entry.Open()
            try { if ((Stream-Hash $stream) -ne $file[0].sha256) { throw 'Component file checksum differs' } } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
}
$prepared = Get-Content -LiteralPath (Join-Path $base 'archives.json') -Raw -Encoding utf8 | ConvertFrom-Json
$signed = Get-Content -LiteralPath (Join-Path $base 'release-manifest.json') -Raw -Encoding utf8 | ConvertFrom-Json
if ($prepared.platform -ne 'windows-x86_64' -or $signed.version -ne $prepared.version) { throw 'Base release metadata differs' }
if ($ModelCatalog) { $catalog = Get-Content -LiteralPath $ModelCatalog -Raw -Encoding utf8 | ConvertFrom-Json }
else { Check-Url $ModelCatalogUrl; $catalog = Invoke-RestMethod -Uri $ModelCatalogUrl -TimeoutSec 60 }
$models = @($catalog.models | Sort-Object id)
if (-not $models.Count -or $models.Count -gt 100) { throw 'Empty or oversized backend model catalog' }
$ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($model in $models) {
    if ($model.id -notmatch '^[a-z0-9][a-z0-9_-]{0,63}$' -or -not $ids.Add($model.id) -or $model.version -notmatch '^\d+\.\d+\.\d+$' -or -not (Safe-Path $model.modelFile) -or $model.modelFile.Contains('/') -or $model.modelFile -notmatch '\.onnx$' -or $model.sha256 -notmatch '^[a-fA-F0-9]{64}$' -or $model.modelSha256 -notmatch '^[a-fA-F0-9]{64}$' -or $model.size -le 0 -or $model.size -gt 8GB -or $model.installedSize -le 0 -or $model.installedSize -gt 16GB -or $model.architecture -notin @('mdx-hq3','mdx-karaoke','bs-roformer-resurrection','mel-roformer-instrumental','mel-roformer-karaoke') -or -not $model.name -or ($model.name + $model.description) -match '[\x00-\x1f\[\]=]') { throw "Unsupported or invalid backend model: $($model.id)" }
    Check-Url $model.archiveUrl
    if (@($model.mirrors).Count -gt 8) { throw 'Too many model mirrors' }
    foreach ($mirror in $model.mirrors) { Check-Url $mirror }
}
foreach ($component in $prepared.components) { Check-Archive $component $base }
New-Item -ItemType Directory -Path $output | Out-Null
Write-Json $catalog (Join-Path $output 'models-catalog.json')
$components = [Collections.Generic.List[object]]::new()
$routes = [Collections.Generic.List[object]]::new()
$next = 1
foreach ($component in $prepared.components) {
    $route = @($signed.components | Where-Object id -CEQ $component.id)
    if ($route.Count -ne 1 -or $route[0].sha256 -ne $component.sha256) { throw 'Base signed release and archive metadata differ' }
    if (-not $component.required) {
        $model = @($models | Where-Object id -CEQ $component.id)
        if ($model.Count -ne 1) { throw "Existing model is absent from backend: $($component.id)" }
        $weight = @($component.files | Where-Object { $_.path.EndsWith('/' + $model[0].modelFile, [StringComparison]::Ordinal) })
        if ($component.version -ne $model[0].version -or $weight.Count -ne 1 -or $weight[0].sha256 -ne $model[0].modelSha256 -or $weight[0].path -notmatch '^ai([1-9][0-9]*)/') { throw 'Existing model changed; prepare a new component release instead of overwriting it' }
        $next = [Math]::Max($next, [int]$Matches[1] + 1)
        $zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $base $component.archiveName))
        try {
            $reader = [IO.StreamReader]::new($zip.GetEntry(($weight[0].path.Substring(0, $weight[0].path.IndexOf('/'))) + '/model.json').Open())
            try { $marker = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
            if ($marker.package_id -ne $model[0].id -or $marker.version -ne $model[0].version -or $marker.model -ne $model[0].modelFile -or $marker.model_sha256 -ne $model[0].modelSha256 -or $marker.architecture -ne $model[0].architecture) { throw 'Existing model metadata differs from backend' }
        } finally { $zip.Dispose() }
        $component.name = $model[0].name; $component.description = $model[0].description
    }
    Copy-Item -LiteralPath (Join-Path $base $component.archiveName) -Destination (Join-Path $output $component.archiveName)
    $components.Add($component)
    $routes.Add([ordered]@{id=$component.id;archiveUrl=$route[0].archiveUrl;mirrors=@($route[0].mirrors)})
}
foreach ($model in $models) {
    if ($model.id -in $components.id) { continue }
    $source = Join-Path $output ("source-$($model.id).zip")
    $cached = if ($ModelArchiveCache) { Join-Path $ModelArchiveCache "$($model.id)-$($model.version).zip" } else { '' }
    if ($cached -and (Test-Path -LiteralPath $cached)) { Copy-Item -LiteralPath $cached -Destination $source }
    else {
        $downloaded = $false; $lastError = ''
        foreach ($url in @($model.archiveUrl) + @($model.mirrors)) {
            try {
                Invoke-WebRequest -Uri $url -OutFile $source -TimeoutSec 600
                if ((Get-Item -LiteralPath $source).Length -ne $model.size -or (Get-FileHash -LiteralPath $source).Hash -ne $model.sha256) { throw 'Downloaded model archive size or checksum mismatch' }
                $downloaded = $true; break
            } catch { $lastError = $_.Exception.Message }
        }
        if (-not $downloaded) { throw "All model routes failed: $($model.id): $lastError" }
    }
    if ((Get-Item -LiteralPath $source).Length -ne $model.size -or (Get-FileHash -LiteralPath $source).Hash -ne $model.sha256) { throw 'Cached model archive size or checksum mismatch' }
    $input = [IO.Compression.ZipFile]::OpenRead($source)
    try {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        if ($input.Entries.Count -gt 100 -or ($input.Entries | Measure-Object Length -Sum).Sum -ne $model.installedSize) { throw 'Source model inventory or installed size differs' }
        foreach ($entry in $input.Entries) {
            $name = $entry.FullName
            if (-not (Safe-Path $name) -or -not $seen.Add($name) -or (($entry.ExternalAttributes -shr 16) -band 0xf000) -eq 0xa000 -or ($name -cne $model.modelFile -and $name -cne 'model.json' -and $name -notmatch '(^|/)(LICENSE|LICENCE|COPYING|NOTICE)([._-][a-zA-Z0-9_-]+)*(\.txt|\.md)?$')) { throw "Unsafe or unexpected model entry: $name" }
            if ($name -cne $model.modelFile -and $entry.Length -gt 1MB) { throw 'Oversized model metadata or license' }
        }
        $weight = $input.GetEntry($model.modelFile); $metadata = $input.GetEntry('model.json')
        if (-not $weight) { throw 'Model weight missing' }
        $stream = $weight.Open()
        try { if ((Stream-Hash $stream) -ne $model.modelSha256) { throw 'Uncompressed model checksum differs' } } finally { $stream.Dispose() }
        if ($metadata) {
            $reader = [IO.StreamReader]::new($metadata.Open())
            try { $marker = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
            foreach ($pair in @(@('package_id','id'),@('version','version'),@('model','modelFile'),@('model_sha256','modelSha256'),@('architecture','architecture'),@('name','name'),@('description','description'))) {
                if ($marker.($pair[0]) -cne $model.($pair[1])) { throw "Model metadata differs from backend: $($model.id) / $($pair[0])" }
            }
        }
        $markerBytes = $utf8.GetBytes(([ordered]@{package_id=$model.id;name=$model.name;description=$model.description;version=$model.version;model=$model.modelFile;model_sha256=$model.modelSha256;architecture=$model.architecture} | ConvertTo-Json) + "`n")
        $folder = 'ai' + $next; $next++
        $archiveName = "$($model.id)-$($model.version).zip"
        $archivePath = Join-Path $output $archiveName
        $zip = [IO.Compression.ZipFile]::Open($archivePath, [IO.Compression.ZipArchiveMode]::Create)
        $files = [Collections.Generic.List[object]]::new()
        try {
            foreach ($original in @($input.Entries | Sort-Object FullName)) {
                if ($original.FullName -ceq 'model.json') { continue }
                $path = "$folder/$($original.FullName)"
                $entry = $zip.CreateEntry($path, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2026,12,3,0,0,0,[TimeSpan]::Zero)
                $read = $original.Open(); $write = $entry.Open()
                try { $read.CopyTo($write) } finally { $write.Dispose(); $read.Dispose() }
                $read = $original.Open()
                try { $files.Add([ordered]@{path=$path;size=$original.Length;sha256=(Stream-Hash $read)}) } finally { $read.Dispose() }
            }
            $notice = $utf8.GetBytes("Model package: $($model.id) $($model.version)`nCatalog: $ModelCatalogUrl`nSource archive SHA256: $($model.sha256)`nAny original license notices are preserved from the verified model package. This source notice does not grant additional rights.`n")
            foreach ($extra in @(@{name='model.json';bytes=$markerBytes},@{name='COMPONENT-SOURCE.txt';bytes=$notice})) {
                $entry = $zip.CreateEntry("$folder/$($extra.name)", [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2026,12,3,0,0,0,[TimeSpan]::Zero)
                $stream = $entry.Open()
                try { $stream.Write($extra.bytes) } finally { $stream.Dispose() }
                $hash = [Security.Cryptography.SHA256]::HashData($extra.bytes)
                $files.Add([ordered]@{path="$folder/$($extra.name)";size=$extra.bytes.Length;sha256=[Convert]::ToHexString($hash).ToLowerInvariant()})
            }
        } finally { $zip.Dispose() }
    } finally { $input.Dispose() }
    $component = [ordered]@{id=$model.id;name=$model.name;description=$model.description;version=$model.version;required=$false;dependencies=@('player-dependencies');archiveName=$archiveName;size=(Get-Item -LiteralPath $archivePath).Length;sha256=(Get-FileHash -LiteralPath $archivePath).Hash.ToLowerInvariant();files=@($files.ToArray())}
    Check-Archive $component $output
    $components.Add($component); $routes.Add([ordered]@{id=$model.id;archiveUrl='';mirrors=@()})
    Write-Output "Prepared $($model.id) in $folder; source size/hash, metadata and weight verified."
}
Write-Json ([ordered]@{schemaVersion=1;platform=$prepared.platform;version=$prepared.version;sourceDirectory=$prepared.sourceDirectory;components=@($components.ToArray())}) (Join-Path $output 'archives.json')
Write-Json @($routes.ToArray()) (Join-Path $output 'download-map.pending.json')
Write-Json ([ordered]@{models=@($models.id);components=$components.Count;existingArchivesUnchanged=$prepared.components.Count;newArchives=$components.Count-$prepared.components.Count;published=$false;signed=$false}) (Join-Path $output 'model-verification.json')
Write-Output 'Verified all backend models. Upload missing routes, then use build-component-release.ps1 Finalize to sign; nothing published.'
