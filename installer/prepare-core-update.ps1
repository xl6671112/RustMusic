param([Parameter(Mandatory)][string]$InstallDir)

$ErrorActionPreference = 'Stop'
$player = Join-Path (Resolve-Path -LiteralPath $InstallDir).Path 'rustmusic.exe'
if (-not (Test-Path -LiteralPath $player -PathType Leaf)) {
    throw 'Select the existing RustMusic installation.'
}

foreach ($instance in Get-Process -Name rustmusic -ErrorAction SilentlyContinue) {
    if ($instance.Path -eq $player) {
        Stop-Process -InputObject $instance -Force
        if (-not $instance.WaitForExit(5000)) {
            throw 'The running RustMusic instance did not exit.'
        }
    }
}
