param([string]$Destination = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
if (-not $Destination) { $Destination = Join-Path $root ('outputs/component-models-fixtures-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfff')) }
if (Test-Path -LiteralPath $Destination) { throw 'Fixture destination already exists' }
New-Item -ItemType Directory -Path $Destination | Out-Null
$utf8 = [Text.UTF8Encoding]::new($false)
$base = Join-Path $Destination 'base'; $cache = Join-Path $Destination 'cache'
New-Item -ItemType Directory -Path $base,$cache | Out-Null
function Json($Value, [string]$Path) { [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 15), $utf8) }
function Hash([byte[]]$Bytes) { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant() }
function Zip([string]$Path, $Files) {
    $archive = [IO.Compression.ZipFile]::Open($Path, [IO.Compression.ZipArchiveMode]::Create)
    try { foreach ($file in $Files) { $entry = $archive.CreateEntry($file.path); $stream = $entry.Open(); try { $stream.Write($file.bytes) } finally { $stream.Dispose() } } } finally { $archive.Dispose() }
}
$coreBytes = $utf8.GetBytes('core-fixture')
$corePath = Join-Path $base 'core-1.2.13.zip'
Zip $corePath @(@{path='rustmusic.exe';bytes=$coreBytes})
$core = @{id='core';name='Core';description='Required fixture';version='1.2.13';required=$true;dependencies=@();archiveName='core-1.2.13.zip';size=(Get-Item -LiteralPath $corePath).Length;sha256=(Get-FileHash -LiteralPath $corePath).Hash.ToLowerInvariant();files=@(@{path='rustmusic.exe';size=$coreBytes.Length;sha256=(Hash $coreBytes)})}
Json @{schemaVersion=1;platform='windows-x86_64';version='1.2.13';sourceDirectory=$base;components=@($core)} (Join-Path $base 'archives.json')
Json @{version='1.2.13';components=@(@{id='core';archiveUrl='https://example.test/core.zip';mirrors=@();sha256=$core.sha256})} (Join-Path $base 'release-manifest.json')
$weight = $utf8.GetBytes('model-weight-fixture')
$license = $utf8.GetBytes('Original license fixture')
$model = @{id='fixture-model';name='Fixture model';description='Fixture only';version='1.0.0';archiveUrl='https://example.test/model.zip';mirrors=@();size=1;installedSize=1;sha256=('a'*64);modelFile='fixture.onnx';modelSha256=(Hash $weight);architecture='mdx-karaoke';weight=150}
$catalog = Join-Path $Destination 'catalog.json'
$zipPath = Join-Path $cache 'fixture-model-1.0.0.zip'
function Source-Package($Files) {
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath }
    Zip $zipPath $Files
    $model.size = (Get-Item -LiteralPath $zipPath).Length
    $model.sha256 = (Get-FileHash -LiteralPath $zipPath).Hash.ToLowerInvariant()
    $model.installedSize = ($Files | ForEach-Object { $_.bytes.Length } | Measure-Object -Sum).Sum
}
function Catalog { Json @{models=@($model)} $catalog }
$results = [Collections.Generic.List[object]]::new()
function Check([string]$Name, [scriptblock]$Action, [string]$ExpectedError = '') {
    try {
        & $Action
        if ($ExpectedError) { throw 'Expected a validation failure but build succeeded' }
        $results.Add(@{name=$Name;passed=$true})
    } catch {
        if (-not $ExpectedError -or $_.Exception.Message -notmatch $ExpectedError) { throw }
        $results.Add(@{name=$Name;passed=$true;rejected=$_.Exception.Message})
    }
}
function Build([string]$Name) { & (Join-Path $PSScriptRoot 'build-component-models.ps1') -BaseDirectory $base -Destination (Join-Path $Destination $Name) -ModelCatalog $catalog -ModelArchiveCache $cache | Out-Null }
Source-Package @(@{path='fixture.onnx';bytes=$weight},@{path='LICENSE.txt';bytes=$license})
Catalog
Check 'full_catalog_model_and_original_license_preserved' {
    Build 'valid'
    $built = Get-Content -LiteralPath (Join-Path $Destination 'valid/archives.json') -Raw | ConvertFrom-Json
    $added = @($built.components | Where-Object id -EQ 'fixture-model')
    if ($built.components.Count -ne 2 -or $added.Count -ne 1 -or 'ai1/model.json' -notin $added[0].files.path -or 'ai1/LICENSE.txt' -notin $added[0].files.path -or 'ai1/COMPONENT-SOURCE.txt' -notin $added[0].files.path) { throw 'Backend model/metadata/license inventory missing' }
    if ((Get-FileHash -LiteralPath (Join-Path $Destination 'valid/core-1.2.13.zip')).Hash -ne $core.sha256) { throw 'Existing core archive was rewritten' }
}
Check 'unsupported_architecture_is_not_silently_filtered' {
    $model.architecture='unknown'; Catalog; Build 'unsupported'
} 'Unsupported or invalid backend model'
$model.architecture='mdx-karaoke'
Check 'unsafe_catalog_filename_rejected' {
    $model.modelFile='../outside.onnx'; Catalog; Build 'catalog-traversal'
} 'Unsupported or invalid backend model'
$model.modelFile='fixture.onnx'
Check 'same_size_cached_archive_tampering_rejected' {
    Catalog
    $stream=[IO.File]::Open($zipPath,'Open','ReadWrite','None')
    try { $byte=$stream.ReadByte();$stream.Position=0;$stream.WriteByte($byte -bxor 255) } finally {$stream.Dispose()}
    Build 'bad-cache'
} 'Cached model archive size or checksum mismatch'
Source-Package @(@{path='fixture.onnx';bytes=$weight},@{path='../escape';bytes=$license})
Catalog
Check 'verified_zip_traversal_still_rejected' { Build 'zip-traversal' } 'Unsafe or unexpected model entry'
$wrongMarker = $utf8.GetBytes((@{package_id=$model.id;name=$model.name;description=$model.description;version=$model.version;model=$model.modelFile;model_sha256=$model.modelSha256;architecture='mdx-hq3'} | ConvertTo-Json))
Source-Package @(@{path='fixture.onnx';bytes=$weight},@{path='model.json';bytes=$wrongMarker})
Catalog
Check 'metadata_architecture_mismatch_rejected' { Build 'bad-marker' } 'Model metadata differs from backend'
Json @{passed=$true;tests=@($results.ToArray());scope='Temporary fixtures only; no player or registry touched'} (Join-Path $Destination 'verification.json')
Write-Output "PASS: $($results.Count) model component packaging checks. Report: $(Join-Path $Destination 'verification.json')"
