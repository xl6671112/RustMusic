param(
    [Parameter(Mandatory = $true)]
    [string]$Destination,
    [string]$Source = ""
)

$ErrorActionPreference = "Stop"
if (-not $Source) {
    $programFiles = if ($env:ProgramW6432) { $env:ProgramW6432 } else { "C:\Program Files" }
    $Source = Join-Path $programFiles "VstPlugIns\Acon Digital\Remix.dll"
}
$sourcePath = (Resolve-Path -LiteralPath $Source).Path
if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) { throw "Remix VST2 DLL not found: $sourcePath" }
$destinationRoot = [System.IO.Path]::GetFullPath($Destination)
$pluginsDir = Join-Path $destinationRoot "plugins"
$target = Join-Path $pluginsDir "Remix.dll"
if (Test-Path -LiteralPath $target) { throw "Refusing to overwrite existing plugin: $target" }
New-Item -ItemType Directory -Path $pluginsDir -Force | Out-Null
Copy-Item -LiteralPath $sourcePath -Destination $target
if ((Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
    Remove-Item -LiteralPath $target
    throw "Copied plugin hash did not match source"
}
Write-Output "Copied Remix VST2 DLL only: $target"
Write-Warning "This does not transfer activation or license rights. The recipient must be independently licensed."
