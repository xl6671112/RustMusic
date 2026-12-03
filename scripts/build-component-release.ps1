param(
    [Parameter(Mandatory)][ValidateSet('Prepare','Finalize')][string]$Action,
    [Parameter(Mandatory)][string]$Destination,
    [string]$SourceDirectory = '',
    [string]$Version = '1.2.14',
    [string]$DownloadMap = '',
    [string]$SignerExecutable = '',
    [string]$SigningKey = '',
    [string]$VerificationPython = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$output = [IO.Path]::GetFullPath($Destination)
$utf8 = [Text.UTF8Encoding]::new($false)
function Write-Json($Value, [string]$Path) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 12) + "`n", $utf8)
}
function Hash-Stream($Stream) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { [Convert]::ToHexString($hash.ComputeHash($Stream)).ToLowerInvariant() } finally { $hash.Dispose() }
}
function Check-Archive($Component) {
    $path = Join-Path $output $Component.archiveName
    if ((Get-Item -LiteralPath $path).Length -ne $Component.size -or (Get-FileHash -LiteralPath $path).Hash -ne $Component.sha256) { throw "Archive changed: $($Component.id)" }
    $archive = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        if ($archive.Entries.Count -ne $Component.files.Count) { throw 'Archive inventory count differs' }
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($entry in $archive.Entries) {
            $file = @($Component.files | Where-Object path -CEQ $entry.FullName)
            if (-not $seen.Add($entry.FullName) -or $file.Count -ne 1 -or $entry.Length -ne $file[0].size) { throw 'Archive inventory differs' }
            $stream = $entry.Open()
            try { if ((Hash-Stream $stream) -ne $file[0].sha256) { throw "Archive file checksum differs: $($entry.FullName)" } } finally { $stream.Dispose() }
        }
    } finally { $archive.Dispose() }
}
function Check-Url([string]$Value) {
    $uri = $null
    if (-not [uri]::TryCreate($Value, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Fragment -or $uri.Host -match '(^|\.)(example\.(com|org|net|invalid)|invalid|localhost)$') { throw 'Download map requires real HTTPS URLs without credentials or fragments' }
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Version must be x.y.z' }
if ($Action -eq 'Prepare') {
    if (-not $SourceDirectory) { $SourceDirectory = Join-Path $root '_release/Release-1.2.14/full' }
    $source = (Resolve-Path -LiteralPath $SourceDirectory).Path
    if (Test-Path -LiteralPath $output) { throw 'Refusing to overwrite component output' }
    $exe = Join-Path $source 'rustmusic.exe'
    if ((Get-Item -LiteralPath $exe).VersionInfo.FileVersion -notin @($Version, "$Version.0")) { throw 'Source executable version differs' }
    $inventory = Get-Content -LiteralPath (Join-Path $source 'resources/manifest.json') -Raw -Encoding utf8 | ConvertFrom-Json
    foreach ($file in $inventory) {
        if ((Get-FileHash -LiteralPath (Join-Path $source $file.path)).Hash -ne $file.sha256) { throw "Source release inventory differs: $($file.path)" }
    }
    $definitions = @(
        @{id='player-dependencies';name='播放器必需依赖';description='音频播放、歌词、电音及伴奏所需组件';version=$Version;required=$true;dependencies=@()},
        @{id='core';name='RustMusic 主程序';description='播放器主程序（必选）';version=$Version;required=$true;dependencies=@('player-dependencies')}
    )
    $models = @(Get-ChildItem -LiteralPath $source -Directory | Where-Object Name -Match '^ai[1-9][0-9]*$' | Sort-Object Name)
    foreach ($directory in $models) {
        $marker = Get-Content -LiteralPath (Join-Path $directory.FullName 'model.json') -Raw -Encoding utf8 | ConvertFrom-Json
        if ($marker.package_id -notmatch '^[a-z0-9][a-z0-9_-]{0,63}$' -or $marker.version -notmatch '^\d+\.\d+\.\d+$' -or [IO.Path]::GetFileName($marker.model) -ne $marker.model) { throw 'Invalid model marker' }
        if ((Get-FileHash -LiteralPath (Join-Path $directory.FullName $marker.model)).Hash -ne $marker.model_sha256) { throw 'Model checksum differs' }
        $definitions += @{id=$marker.package_id;name=$marker.name;description=$marker.description;version=$marker.version;required=$false;dependencies=@('player-dependencies');folder=$directory.Name}
    }
    $all = @(Get-ChildItem -LiteralPath $source -Recurse -File | Sort-Object FullName)
    New-Item -ItemType Directory -Path $output | Out-Null
    $components = foreach ($definition in $definitions) {
        $files = @($all | ForEach-Object {
            if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point is not allowed in release payload' }
            $relative = [IO.Path]::GetRelativePath($source, $_.FullName).Replace('\','/')
            $isModel = $relative -match '^ai[1-9][0-9]*/'
            $include = if ($definition.folder) { $relative.StartsWith($definition.folder + '/', [StringComparison]::Ordinal) } elseif ($definition.id -eq 'core') { $relative -eq 'rustmusic.exe' } else {
                -not $isModel -and $relative -ne 'rustmusic.exe' -and $relative -ne 'resources/manifest.json' -and $relative -notmatch '(^|/)(unins[^/]*|component-installation\.json|installed-components\.json)$'
            }
            if ($include) { [ordered]@{path=$relative;size=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant()} }
        })
        if (-not $files.Count) { throw "Empty component: $($definition.id)" }
        $archiveName = "$($definition.id)-$($definition.version).zip"
        $archivePath = Join-Path $output $archiveName
        $archive = [IO.Compression.ZipFile]::Open($archivePath, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($file in $files) {
                $entry = $archive.CreateEntry($file.path, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2026,12,3,0,0,0,[TimeSpan]::Zero)
                $input = [IO.File]::OpenRead((Join-Path $source $file.path))
                $stream = $entry.Open()
                try { $input.CopyTo($stream) } finally { $stream.Dispose(); $input.Dispose() }
            }
        } finally { $archive.Dispose() }
        $component = [ordered]@{id=$definition.id;name=$definition.name;description=$definition.description;version=$definition.version;required=$definition.required;dependencies=@($definition.dependencies);archiveName=$archiveName;size=(Get-Item -LiteralPath $archivePath).Length;sha256=(Get-FileHash -LiteralPath $archivePath).Hash.ToLowerInvariant();files=$files}
        Check-Archive $component
        $component
    }
    Write-Json ([ordered]@{schemaVersion=1;platform='windows-x86_64';version=$Version;sourceDirectory=$source;components=@($components)}) (Join-Path $output 'archives.json')
    Write-Output "Prepared and verified $($components.Count) component archives; no manifest signed or published."
    exit
}
$prepared = Get-Content -LiteralPath (Join-Path $output 'archives.json') -Raw -Encoding utf8 | ConvertFrom-Json
if ($prepared.version -ne $Version -or $prepared.platform -ne 'windows-x86_64') { throw 'Prepared component release differs' }
foreach ($name in @('release-manifest.json','release-manifest.json.sig','manifest-verification.json')) {
    if (Test-Path -LiteralPath (Join-Path $output $name)) { throw 'Refusing to overwrite finalized manifest' }
}
foreach ($required in @($DownloadMap,$SignerExecutable,$SigningKey,$VerificationPython)) {
    if (-not $required -or -not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'Finalize requires real DownloadMap, SignerExecutable, SigningKey and VerificationPython files' }
}
$mapping = @(Get-Content -LiteralPath $DownloadMap -Raw -Encoding utf8 | ConvertFrom-Json)
if ($mapping.Count -ne $prepared.components.Count) { throw 'Download map must contain exactly all prepared components' }
$components = foreach ($component in $prepared.components) {
    Check-Archive $component
    $route = @($mapping | Where-Object id -CEQ $component.id)
    if ($route.Count -ne 1 -or @($route[0].mirrors).Count -gt 8) { throw 'Download map component is missing, duplicated or has too many mirrors' }
    Check-Url $route[0].archiveUrl
    foreach ($mirror in @($route[0].mirrors)) { Check-Url $mirror }
    $display = switch ($component.id) {
        'core' { @('RustMusic 主程序','播放器主程序（必选）') }
        'player-dependencies' { @('播放器必需依赖','音频播放、歌词、电音及伴奏所需组件') }
        default { @($component.name,$component.description) }
    }
    [ordered]@{id=$component.id;name=$display[0];description=$display[1];version=$component.version;required=$component.required;dependencies=@($component.dependencies);archiveUrl=$route[0].archiveUrl;mirrors=@($route[0].mirrors);size=$component.size;sha256=$component.sha256;files=@($component.files)}
}
$manifestPath = Join-Path $output 'release-manifest.json'
Write-Json ([ordered]@{schemaVersion=1;platform='windows-x86_64';version=$Version;components=@($components)}) $manifestPath
& $SignerExecutable sign $manifestPath $SigningKey
if ($LASTEXITCODE -ne 0) { throw 'Manifest signing failed' }
$publicKey = (& $SignerExecutable pubkey $SigningKey).Trim()
if ($LASTEXITCODE -ne 0 -or $publicKey -notmatch '^[a-f0-9]{64}$') { throw 'Signing public key unavailable' }
$verification = 'import pathlib,sys; from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey; p=pathlib.Path(sys.argv[2]); Ed25519PublicKey.from_public_bytes(bytes.fromhex(sys.argv[1])).verify(bytes.fromhex(pathlib.Path(str(p)+".sig").read_text().strip()),p.read_bytes()); print("PASS: raw manifest Ed25519 signature independently verified")'
& $VerificationPython -B -c $verification $publicKey $manifestPath
if ($LASTEXITCODE -ne 0) { throw 'Independent manifest signature verification failed' }
Write-Json ([ordered]@{version=$Version;archiveContentsVerified=$true;signaturesVerified=$true;manifestSha256=(Get-FileHash -LiteralPath $manifestPath).Hash.ToLowerInvariant();publicKey=$publicKey;components=$components.Count;published=$false}) (Join-Path $output 'manifest-verification.json')
Write-Output 'Finalized signed component manifest; no upload or publication performed.'
