$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$out = Join-Path $root 'outputs\studio-one-native-tests'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $installation) { throw 'Visual C++ build tools were not found' }
$environment = Join-Path $installation 'VC\Auxiliary\Build\vcvars64.bat'
$source = Join-Path $root 'src-tauri\native\studioone\verify.cpp'
$include = Join-Path $root 'src-tauri\vendor\vst3'
$executable = Join-Path $out 'studio-one-native-tests.exe'
$object = Join-Path $out 'studio-one-native-tests.obj'
$compile = "call `"$environment`" >nul && cl.exe /nologo /EHsc /std:c++17 /utf-8 /MT /I`"$include`" `"$source`" /Fo`"$object`" /Fe`"$executable`" /link user32.lib kernel32.lib"
& $env:ComSpec /d /c $compile
if ($LASTEXITCODE) { throw 'Studio One native regression test compilation failed' }
& $executable
if ($LASTEXITCODE) { throw 'Studio One native regression tests failed' }
