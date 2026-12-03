#ifndef HelperPath
  #error HelperPath must point to the verified component_setup.exe
#endif
#ifndef AppVersion
  #define AppVersion "1.2.15"
#endif
#ifndef ReleaseURL
  #define ReleaseURL "https://music.xn--hlr32k.com/api/component-release?platform=windows-x86_64"
#endif
#ifndef SetupAppId
  #define SetupAppId "{{B7DA4657-0D10-4718-A6D5-A02863D39352}"
#endif

[Setup]
AppId={#SetupAppId}
AppName=RustMusic
AppVersion={#AppVersion}
AppPublisher=RustMusic
DefaultDirName={autopf}\RustMusic
DisableWelcomePage=no
DisableDirPage=no
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\rustmusic.exe
UninstallFilesDir={app}\resources
OutputBaseFilename=RustMusic_{#AppVersion}_online-x64-setup
SetupIconFile=..\src-tauri\icons\icon.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
CloseApplications=no
RestartApplications=no
ShowLanguageDialog=no

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "startmenuicon"; Description: "创建开始菜单快捷方式"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#HelperPath}"; DestDir: "{app}\resources"; DestName: "component_setup.exe"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\RustMusic"; Filename: "{app}\rustmusic.exe"; Tasks: startmenuicon
Name: "{autodesktop}\RustMusic"; Filename: "{app}\rustmusic.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\rustmusic.exe"; Description: "{cm:LaunchProgram,RustMusic}"; Flags: nowait postinstall skipifsilent unchecked

[UninstallRun]
Filename: "{code:UninstallHelperPath}"; Parameters: "uninstall ""{app}"""; Flags: runhidden; RunOnceId: "RemoveManagedComponents"

[Code]
var
  ComponentPage: TInputOptionWizardPage;
  ProgressPage: TOutputProgressWizardPage;
  SnapshotDir, Helper, LastError, CatalogVersion, UninstallHelper: String;
  ComponentIDs: TArrayOfString;
  CatalogLoaded, CatalogLoading: Boolean;

function PhaseLabel(const Phase: String): String;
begin
  Result := '正在准备';
  if Phase = 'download' then Result := '正在下载组件'
  else if Phase = 'verify' then Result := '正在校验文件'
  else if Phase = 'install' then Result := '正在安装组件';
end;

procedure HelperOutput(const S: String; const Error, FirstLine: Boolean);
var
  Tail, Phase: String;
  P, Percent: Integer;
begin
  Log(S);
  if Error then LastError := S;
  if Pos('PROGRESS ', S) = 1 then begin
    Tail := Copy(S, 10, Length(S));
    P := Pos(' ', Tail);
    if P > 0 then begin
      Phase := Copy(Tail, 1, P - 1);
      Percent := StrToIntDef(Copy(Tail, P + 1, Length(Tail)), 0);
      ProgressPage.SetText(PhaseLabel(Phase), IntToStr(Percent) + '%');
      ProgressPage.SetProgress(Percent, 100);
    end;
  end;
end;

function RunHelper(const Params: String): Boolean;
var
  ExitCode: Integer;
begin
  LastError := '';
  Result := False;
  ProgressPage.SetProgress(0, 0);
  ProgressPage.Show;
  try
    try
      Result := ExecAndLogOutput(Helper, Params, '', SW_HIDE,
        ewWaitUntilTerminated, ExitCode, @HelperOutput);
      Result := Result and (ExitCode = 0);
    except
      LastError := GetExceptionMessage;
    end;
  finally
    ProgressPage.Hide;
  end;
  if not Result and (LastError = '') then
    LastError := '下载或安装未完成，请检查网络与安装目录后重试。';
end;

function LoadCatalog: Boolean;
var
  Ini, Section, Name, Size, Description: String;
  I, Count: Integer;
  Required: Boolean;
begin
  Result := CatalogLoaded;
  if Result or CatalogLoading then exit;
  CatalogLoading := True;
  try
  ProgressPage.SetText('正在获取安装组件', '请稍候');
  if not RunHelper('catalog "{#ReleaseURL}" "' + SnapshotDir + '"') then exit;
  Ini := SnapshotDir + '\components.ini';
  CatalogVersion := GetIniString('release', 'version', '', Ini);
  Count := StrToIntDef(GetIniString('release', 'count', '0', Ini), 0);
  if (CatalogVersion = '') or (Count < 1) or (Count > 1000) then begin
    LastError := '安装组件列表无效，请稍后重试。';
    exit;
  end;
  ComponentPage.CheckListBox.Items.Clear;
  SetArrayLength(ComponentIDs, Count);
  for I := 0 to Count - 1 do begin
    Section := 'component' + IntToStr(I);
    ComponentIDs[I] := GetIniString(Section, 'id', '', Ini);
    Required := GetIniString(Section, 'required', '0', Ini) = '1';
    Name := GetIniString(Section, 'name', ComponentIDs[I], Ini);
    Size := GetIniString(Section, 'size', '0', Ini);
    Description := GetIniString(Section, 'description', '', Ini);
    if Required then Name := Name + '（必选）';
    if Description <> '' then Name := Name + #13#10 + Description;
    Size := '约 ' + IntToStr((StrToInt64Def(Size, 0) + 1048575) div 1048576) + ' MB';
    ComponentPage.CheckListBox.AddCheckBox(Name,
      Size, 0, Required, not Required,
      False, False, nil);
  end;
  ComponentPage.SubCaptionLabel.Caption := '版本 ' + CatalogVersion + ' · AI 模型可稍后在播放器中安装';
  CatalogLoaded := True;
  Result := True;
  finally
    CatalogLoading := False;
  end;
end;

function IsWebView2Installed: Boolean;
var
  Pv: String;
begin
  Result :=
    (RegQueryStringValue(HKLM64, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Pv) and (Pv <> '')) or
    (RegQueryStringValue(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Pv) and (Pv <> '')) or
    (RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Pv) and (Pv <> ''));
end;

procedure OfferWebView2Download;
var
  ExitCode: Integer;
begin
  if not WizardSilent and (MsgBox(
    '系统未检测到 Microsoft Edge WebView2 运行时，缺少它 RustMusic 将无法启动。' + #13#10 + #13#10 +
    '是否打开微软官方下载页面？安装完成后，可返回本向导重试。',
    mbConfirmation, MB_YESNO) = IDYES) then
    ShellExec('open', 'https://go.microsoft.com/fwlink/?linkid=2124701', '', '', SW_SHOWNORMAL, ewNoWait, ExitCode);
end;

function UninstallHelperPath(Param: String): String;
begin
  Result := UninstallHelper;
end;

function InitializeUninstall: Boolean;
var
  ExitCode: Integer;
  InstalledHelper: String;
begin
  ExitCode := -1;
  InstalledHelper := ExpandConstant('{app}\resources\component_setup.exe');
  UninstallHelper := ExpandConstant('{tmp}\component_setup_uninstall.exe');
  Result := FileCopy(InstalledHelper, UninstallHelper, False);
  if Result then
    Result := GetSHA256OfFile(InstalledHelper) = GetSHA256OfFile(UninstallHelper);
  if Result then
    Result := Exec(UninstallHelper,
      'check-uninstall "' + ExpandConstant('{app}') + '"', '', SW_HIDE,
      ewWaitUntilTerminated, ExitCode);
  if Result then Result := ExitCode = 0;
  if not Result then begin
    Log('Component uninstall preflight failed: ' + IntToStr(ExitCode));
    SuppressibleMsgBox('卸载检查未通过，组件信息可能不完整或文件正在使用。' + #13#10 +
      '请先关闭使用这些组件的程序，再重试卸载。当前未删除任何文件。',
      mbError, MB_OK, IDOK);
  end;
end;

procedure InitializeWizard;
begin
  SnapshotDir := ExpandConstant('{tmp}\component-snapshot');
  Helper := ExpandConstant('{tmp}\component_setup.exe');
  ExtractTemporaryFile('component_setup.exe');
  ComponentPage := CreateInputOptionPage(wpSelectDir, '选择安装组件',
    '主程序及必需依赖始终安装，AI 模型按需选择。',
    '正在获取组件列表。' + #13#10 + '模型特点和下载大小将在下方显示。', False, False);
  ProgressPage := CreateOutputProgressPage('在线安装 RustMusic', '');
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = ComponentPage.ID) and not CatalogLoaded and not CatalogLoading then begin
    if not LoadCatalog then
      ComponentPage.SubCaptionLabel.Caption :=
        '无法获取组件列表。' + #13#10 + '请检查网络，点击“下一步”重试。';
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpSelectDir then begin
    if not IsWebView2Installed then begin
      OfferWebView2Download;
      Result := False;
      exit;
    end;
  end;
  if (CurPageID = ComponentPage.ID) and not CatalogLoaded then begin
    LoadCatalog;
    Result := False;
    if not CatalogLoaded and not WizardSilent then MsgBox(LastError, mbError, MB_OK);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  I: Integer;
  Selected, Params: String;
begin
  Result := '';
  if not IsWebView2Installed then begin
    Result := '系统缺少 Microsoft Edge WebView2 运行时，安装已停止。请从微软官方网站安装后重试。';
    exit;
  end;
  if not LoadCatalog then begin Result := LastError; exit; end;
  Selected := '';
  for I := 0 to GetArrayLength(ComponentIDs) - 1 do
    if ComponentPage.Values[I] then begin
      if Selected <> '' then Selected := Selected + ',';
      Selected := Selected + ComponentIDs[I];
    end;
  Params := 'install "' + SnapshotDir + '" "' + ExpandConstant('{app}') +
    '" "' + Selected + '" "' + SnapshotDir + '\progress.ini"';
  ProgressPage.SetText('正在下载并安装所选组件', '');
  if not RunHelper(Params) then Result := LastError;
end;
