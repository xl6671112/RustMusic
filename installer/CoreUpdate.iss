; Legacy updater bridge: replace only the player, then let its component updater repair dependencies.
#ifndef PayloadDir
  #error PayloadDir must point to the player build directory
#endif
#define RawVersion GetFileVersion(PayloadDir + "\rustmusic.exe")
#define PlayerVersion Copy(RawVersion, 1, Len(RawVersion) - 2)

[Setup]
AppId=RustMusicCoreUpdate
AppName=RustMusic
AppVersion={#PlayerVersion}
DefaultDirName={localappdata}\Programs\RustMusic
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
Uninstallable=no
OutputBaseFilename=RustMusic_{#PlayerVersion}_core-setup
Compression=lzma2/fast
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
CloseApplications=no
RestartApplications=no
SetupMutex=RustMusicCoreUpdate
SetupLogging=yes

[Files]
Source: "prepare-core-update.ps1"; Flags: dontcopy
Source: "{#PayloadDir}\rustmusic.exe"; DestDir: "{app}"; Flags: ignoreversion overwritereadonly

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
  Args: String;
begin
  ExtractTemporaryFile('prepare-core-update.ps1');
  Args := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{tmp}\prepare-core-update.ps1') +
    '" -InstallDir "' + ExpandConstant('{app}') + '"';
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    Args, '', SW_HIDE, ewWaitUntilTerminated, ExitCode) or (ExitCode <> 0) then
    Result := 'RustMusic could not update the selected installation. Close other RustMusic windows and retry.';
end;
