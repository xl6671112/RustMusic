param(
    [Parameter(Mandatory)][string]$HelperPath,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ExpectedHelperSha256,
    [Parameter(Mandatory)][string]$SigningKey,
    [Parameter(Mandatory)][string]$SignerTool,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$version = (Get-Content (Join-Path $PSScriptRoot '../package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid player version' }
$helper = (Resolve-Path -LiteralPath $HelperPath).Path
$key = (Resolve-Path -LiteralPath $SigningKey).Path
$signer = (Resolve-Path -LiteralPath $SignerTool).Path
if ((Get-FileHash -LiteralPath $helper).Hash -ne $ExpectedHelperSha256) { throw 'Helper hash differs from the verified build' }
$dependencyTool = (Get-Command dumpbin.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $dependencyTool) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
    if (Test-Path -LiteralPath $vswhere -PathType Leaf) {
        $dependencyTool = & $vswhere -products '*' -find 'VC\Tools\MSVC\*\bin\Hostx64\x64\dumpbin.exe' | Select-Object -First 1
    }
}
if (-not $dependencyTool) { throw 'dumpbin is required to verify the bootstrap helper runtime dependencies' }
$dependencyOutput = & $dependencyTool /NOLOGO /DEPENDENTS $helper 2>&1
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect bootstrap helper dependencies' }
$helperDependencies = @($dependencyOutput | ForEach-Object {
    if ($_ -match '^\s+([A-Za-z0-9_.-]+\.dll)\s*$') { $Matches[1] }
})
if ($helperDependencies.Count -eq 0) { throw 'Bootstrap helper dependency inspection returned no libraries' }
if ($helperDependencies | Where-Object { $_ -match '^(VCRUNTIME|MSVCP|MSVCR|CONCRT)\d|^ucrtbase\.dll$|^api-ms-win-crt-' }) {
    throw 'Bootstrap helper requires a separate C/C++ runtime; rebuild it with static CRT before packaging'
}
$info = & $helper info | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $info.version -ne '1.2.14') { throw 'Online helper version is invalid' }
$publicKey = (& $signer pubkey $key).Trim()
if ($LASTEXITCODE -ne 0 -or $publicKey -ne $info.publicKey) { throw 'Helper verification key differs from the release signing key' }
$compiler = Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Inno Setup compiler not found' }
$output = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $output -Force | Out-Null
$installer = Join-Path $output "RustMusic_${version}_online-x64-setup.exe"
if (Test-Path -LiteralPath $installer) { throw 'Refusing to overwrite an existing online installer' }
& $compiler "/DHelperPath=$helper" "/DAppVersion=$version" "/O$output" (Join-Path $PSScriptRoot 'Online.iss')
if ($LASTEXITCODE -ne 0) { throw 'Online installer compilation failed' }
& $signer sign $installer $key
if ($LASTEXITCODE -ne 0) { throw 'Online installer signing failed' }
@{
    version=$version; helperSha256=$ExpectedHelperSha256.ToLowerInvariant(); publicKey=$publicKey
    helperDependencies=$helperDependencies
    installer=$installer; installerBytes=(Get-Item -LiteralPath $installer).Length
    installerSha256=(Get-FileHash -LiteralPath $installer).Hash.ToLowerInvariant()
    source=(Join-Path $PSScriptRoot 'Online.iss'); embeddedPlayerPayload=$false; embeddedModels=$false
    scope='Compiled online installer and detached signature; no installer was launched or installed.'
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'online-installer-build.json') -Encoding utf8
Write-Output "Built signed online installer: $installer"
