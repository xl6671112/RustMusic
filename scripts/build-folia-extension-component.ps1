param(
    [Parameter(Mandatory)][ValidateSet('Prepare','Finalize')][string]$Action,
    [Parameter(Mandatory)][string]$Destination,
    [string]$SourceDirectory = '',
    [string]$BaseManifest = '',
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
$publicKey = '18a4f79c46c309b68d1b4c59b1b0e7676ebbb33cccf14e947f071320b0bfa2ea'
function Write-Json($Value, [string]$Path) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 16) + "`n", $utf8)
}
function Hash-Stream($Stream) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { [Convert]::ToHexString($hash.ComputeHash($Stream)).ToLowerInvariant() } finally { $hash.Dispose() }
}
function Verify-Archive($Component) {
    $archivePath = Join-Path $output $Component.archiveName
    if ((Get-Item -LiteralPath $archivePath).Length -ne $Component.size -or (Get-FileHash -LiteralPath $archivePath).Hash -ne $Component.sha256) { throw 'Host archive checksum differs' }
    $archive = [IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        if ($archive.Entries.Count -ne $Component.files.Count) { throw 'Host archive inventory count differs' }
        $expected = @{}
        foreach ($file in $Component.files) { $expected.Add($file.path, $file) }
        foreach ($entry in $archive.Entries) {
            $file = $expected[$entry.FullName]
            if (-not $file -or $entry.Length -ne $file.size) { throw 'Host archive inventory differs' }
            $expected.Remove($entry.FullName)
            $stream = $entry.Open()
            try { if ((Hash-Stream $stream) -ne $file.sha256) { throw "Host payload differs: $($entry.FullName)" } } finally { $stream.Dispose() }
        }
    } finally { $archive.Dispose() }
}
function Check-Url([string]$Value) {
    $uri = $null
    if (-not [uri]::TryCreate($Value,[UriKind]::Absolute,[ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Fragment -or $uri.Host -match '(^|\.)(example\.(com|org|net|invalid)|invalid|localhost)$') { throw 'A real HTTPS download route is required' }
}
if ($Action -eq 'Prepare') {
    if (-not $SourceDirectory) { $SourceDirectory = Join-Path $root 'folia-extension-host/dist' }
    $source = (Resolve-Path -LiteralPath $SourceDirectory).Path
    if (Test-Path -LiteralPath $output) { throw 'Refusing to overwrite component output' }
    foreach ($required in @('runtime/electron.exe','runtime/LICENSE','app/main.cjs','app/package.json','app/protocol.cjs','app/assets.cjs','app/vendor/folia/LICENSE')) {
        if (-not (Test-Path -LiteralPath (Join-Path $source $required) -PathType Leaf)) { throw "Host build is incomplete: $required" }
    }
    $package = Get-Content -LiteralPath (Join-Path $source 'app/package.json') -Raw -Encoding utf8 | ConvertFrom-Json
    if ($package.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid host component version' }
    $all = @(foreach ($folder in @('app','runtime')) {
        Get-ChildItem -LiteralPath (Join-Path $source $folder) -Recurse -Force | ForEach-Object {
            if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Host payload cannot contain a reparse point' }
            if (-not $_.PSIsContainer) { $_ }
        }
    }) | Sort-Object FullName
    $files = @($all | ForEach-Object {
        $relative = 'folia-extension-host/' + [IO.Path]::GetRelativePath($source,$_.FullName).Replace('\','/')
        if ($relative.Length -gt 240) { throw "Host payload path is too long: $relative" }
        [ordered]@{path=$relative;size=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName).Hash.ToLowerInvariant()}
    })
    New-Item -ItemType Directory -Path $output | Out-Null
    $archiveName = "folia-extension-host-$($package.version)-windows-x64.zip"
    $archivePath = Join-Path $output $archiveName
    $archive = [IO.Compression.ZipFile]::Open($archivePath,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in $files) {
            $entry = $archive.CreateEntry($file.path,[IO.Compression.CompressionLevel]::Optimal)
            $entry.LastWriteTime = [DateTimeOffset]::new(2026,12,5,0,0,0,[TimeSpan]::Zero)
            $input = [IO.File]::OpenRead((Join-Path $source $file.path.Substring('folia-extension-host/'.Length)))
            $stream = $entry.Open()
            try { $input.CopyTo($stream) } finally { $stream.Dispose();$input.Dispose() }
        }
    } finally { $archive.Dispose() }
    $component = [ordered]@{id='folia-extension-host';name='Folia 社区扩展运行组件';description='可选安装，用于需要原生能力的社区模组，复用 Folia 原版扩展宿主和 Electron；不包含播放器主程序或 AI 模型';version=$package.version;required=$false;dependencies=@();archiveName=$archiveName;size=(Get-Item -LiteralPath $archivePath).Length;sha256=(Get-FileHash -LiteralPath $archivePath).Hash.ToLowerInvariant();files=$files}
    Verify-Archive $component
    Write-Json $component (Join-Path $output 'host-archive.json')
    Write-Output "Prepared one optional host archive: $archiveName ($($component.size) bytes)"
    exit
}
foreach ($required in @($BaseManifest,"$BaseManifest.sig",$DownloadMap,$SignerExecutable,$SigningKey,$VerificationPython)) {
    if (-not $required -or -not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'Finalize requires the original signed base manifest, real download routes, signer, key file and verification Python' }
}
foreach ($name in @('release-manifest.json','release-manifest.json.sig','manifest-verification.json')) {
    if (Test-Path -LiteralPath (Join-Path $output $name)) { throw 'Refusing to overwrite a signed host release' }
}
$verification = 'import pathlib,sys; from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey; p=pathlib.Path(sys.argv[2]); Ed25519PublicKey.from_public_bytes(bytes.fromhex(sys.argv[1])).verify(bytes.fromhex(pathlib.Path(str(p)+".sig").read_text().strip()),p.read_bytes()); print("PASS: Ed25519 manifest signature")'
& $VerificationPython -B -c $verification $publicKey $BaseManifest
if ($LASTEXITCODE -ne 0) { throw 'Base manifest signature verification failed' }
$base = Get-Content -LiteralPath $BaseManifest -Raw -Encoding utf8 | ConvertFrom-Json
if ($base.schemaVersion -ne 1 -or $base.platform -ne 'windows-x86_64' -or $base.version -ne '1.2.18' -or -not @($base.components | Where-Object { $_.id -eq 'core' -and $_.required }).Count -or @($base.components | Where-Object id -eq 'folia-extension-host').Count) { throw 'Expected the real 1.2.18 player manifest without an existing host component' }
$component = Get-Content -LiteralPath (Join-Path $output 'host-archive.json') -Raw -Encoding utf8 | ConvertFrom-Json
Verify-Archive $component
$route = @(Get-Content -LiteralPath $DownloadMap -Raw -Encoding utf8 | ConvertFrom-Json)
if ($route.Count -ne 1 -or $route[0].id -cne 'folia-extension-host' -or @($route[0].mirrors).Count -gt 8) { throw 'Download map must contain only the optional Folia host' }
Check-Url $route[0].archiveUrl
foreach ($mirror in @($route[0].mirrors)) { Check-Url $mirror }
$actualKey = (& $SignerExecutable pubkey $SigningKey).Trim()
if ($LASTEXITCODE -ne 0 -or $actualKey -cne $publicKey) { throw 'Signer key does not match the player trust key' }
$addition = [ordered]@{id=$component.id;name=$component.name;description=$component.description;version=$component.version;required=$false;dependencies=@();archiveUrl=$route[0].archiveUrl;mirrors=@($route[0].mirrors);size=$component.size;sha256=$component.sha256;files=@($component.files)}
$manifest = [ordered]@{schemaVersion=$base.schemaVersion;platform=$base.platform;version=$base.version;components=@($base.components)+@($addition)}
$manifestPath = Join-Path $output 'release-manifest.json'
Write-Json $manifest $manifestPath
& $SignerExecutable sign $manifestPath $SigningKey
if ($LASTEXITCODE -ne 0) { throw 'Host manifest signing failed' }
& $VerificationPython -B -c $verification $publicKey $manifestPath
if ($LASTEXITCODE -ne 0) { throw 'Host manifest independent signature verification failed' }
Write-Json ([ordered]@{baseVersion=$base.version;hostVersion=$component.version;archiveContentsVerified=$true;signatureVerified=$true;manifestSha256=(Get-FileHash -LiteralPath $manifestPath).Hash.ToLowerInvariant();uploaded=$false;playerUpdatePointerChanged=$false}) (Join-Path $output 'manifest-verification.json')
Write-Output 'Signed the independent optional host manifest. No core or model archive copied or uploaded.'
