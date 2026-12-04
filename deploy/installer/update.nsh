; Hwpx Cowork installer hooks (electron-builder NSIS, per-user). Helper: stop-desktop.ps1 (same folder).
;
; Installer order (electron-builder installSection.nsh):
;   CHECK_APP_RUNNING (= customCheckAppRunning below) -> uninstallOldVersion -> extract files -> registry
;   -> shortcuts -> customInstall
;
; 2026-12-02: updates no longer run the previous uninstaller. It is not long-path aware and failed on the AI
; debug logs that 0.6.x wrote inside the installation (paths up to 316 characters), showing "cannot be closed"
; again and again. After the app and its servers are closed, the previous installation folder is renamed to
; "<folder>.old-<time>" on the same volume (Park). With the folder gone, uninstallOldVersion finds no
; uninstaller and does nothing, and the shortcuts are created again (keepShortcuts needs the old exe).
; A failed install puts the folder and the registry entries back (.onInstFailed -> Restore); a finished one
; keeps the old logs under %APPDATA%\Hwpx Cowork\logs and removes the old folder (customInstall -> Finish).
; Diagnostics: %LOCALAPPDATA%\Hwpx Cowork Setup\setup.log

; This file is included before multiUser.nsh, and .onInstFailed below expands the macro right here:
; define the registry keys the same way multiUser.nsh does (it uses /ifndef too).
!define /ifndef INSTALL_REGISTRY_KEY "Software\${APP_GUID}"
!define /ifndef UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"

!macro coworkHelperCommand
  InitPluginsDir
  File "/oname=$PLUGINSDIR\stop-desktop.ps1" "${BUILD_RESOURCES_DIR}\stop-desktop.ps1"
  ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ; plain StrCmp: LogicLib is not included yet where .onInstFailed expands this macro
  StrCmp $R1 "" 0 +2
    StrCpy $R1 "$INSTDIR"
  StrCpy $R2 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\stop-desktop.ps1" -Destination "$INSTDIR" -Previous "$R1"'
!macroend

; Runs before uninstallOldVersion and before extracting the replacement files.
; The same check (without Park) also guards the uninstaller shipped with this build.
!macro customCheckAppRunning
  !insertmacro coworkHelperCommand
  cowork_check:
    nsExec::Exec '$R2 -Action Check'
    Pop $R0
    StrCmp $R0 0 cowork_done
    StrCmp $R0 10 0 cowork_blocked
    IfSilent cowork_close
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "실행 중인 Hwpx Cowork 앱과 이 설치에서 시작한 서버를 먼저 종료합니다.$\r$\n$\r$\n[확인]을 누른 뒤, 편집 중인 문서에 저장 확인이 나타나면 앱에서 마무리해 주세요." IDOK cowork_close IDCANCEL cowork_cancel
  cowork_close:
    DetailPrint "앱과 서버가 저장을 마치고 종료될 때까지 기다리는 중…"
    nsExec::Exec '$R2 -Action Close'
    Pop $R0
    StrCmp $R0 0 cowork_done
  cowork_blocked:
    IfSilent cowork_cancel
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "앱과 서버의 종료를 확인할 수 없습니다. 편집 중인 내용을 저장하고 실행 중인 Hwpx Cowork를 닫은 뒤 [다시 시도]를 누르세요.$\r$\n$\r$\n자세한 기록: $LOCALAPPDATA\Hwpx Cowork Setup\setup.log" IDRETRY cowork_check
  cowork_cancel:
    SetErrorLevel 1602
    Quit
  cowork_done:
  !ifndef BUILD_UNINSTALLER
    DetailPrint "이전 버전 폴더를 옆으로 옮기는 중…"
    nsExec::Exec '$R2 -Action Park -UninstallKey "${UNINSTALL_REGISTRY_KEY}" -InstallKey "${INSTALL_REGISTRY_KEY}"'
    Pop $R0
    StrCmp $R0 0 cowork_parked
    IfSilent cowork_cancel
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "이전 버전 폴더를 옮기지 못했습니다(코드 $R0). 아무 파일도 바꾸지 않았습니다.$\r$\n$\r$\n다른 프로그램(탐색기 창·백신 검사 등)이 설치 폴더를 쓰고 있으면 닫은 뒤 [다시 시도]를 누르세요.$\r$\n자세한 기록: $LOCALAPPDATA\Hwpx Cowork Setup\setup.log" IDRETRY cowork_check
    Goto cowork_cancel
  cowork_parked:
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
; Extraction or another step failed after Park: put the previous installation back.
Function .onInstFailed
  !insertmacro coworkHelperCommand
  DetailPrint "설치하지 못해 이전 버전을 되돌리는 중…"
  nsExec::Exec '$R2 -Action Restore'
  Pop $R0
  StrCmp $R0 0 +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "이전 버전을 자동으로 되돌리지 못했습니다. 이전 폴더는 지우지 않고 남아 있습니다.$\r$\n자세한 기록: $LOCALAPPDATA\Hwpx Cowork Setup\setup.log" /SD IDOK
FunctionEnd

!macro customInstall
  ; Both shortcuts, also when an earlier install, test or uninstall removed them
  ${IfNot} ${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${EndIf}
  ${IfNot} ${isNoDesktopShortcut}
  ${AndIfNot} ${FileExists} "$newDesktopLink"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
  ${EndIf}
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  !insertmacro coworkHelperCommand
  DetailPrint "이전 버전 폴더를 정리하는 중…"
  nsExec::Exec '$R2 -Action Finish'
  Pop $R0
  ; 2026-12-03: read every installed file once so the antivirus (Windows Security etc.) scans it now and
  ; remembers it; otherwise the first start waits for those scans. Reads only, changes no security setting,
  ; stops after 120 seconds and never fails the installation (warm-files.mjs, same folder).
  ${If} ${FileExists} "$INSTDIR\resources\runtime\node.exe"
    File "/oname=$PLUGINSDIR\warm-files.mjs" "${BUILD_RESOURCES_DIR}\warm-files.mjs"
    DetailPrint "처음 실행 준비 중: 백신이 프로그램 파일을 미리 검사하도록 한 번씩 읽는 중… (1분 안팎)"
    nsExec::Exec '"$INSTDIR\resources\runtime\node.exe" "$PLUGINSDIR\warm-files.mjs" "$INSTDIR" --seconds 120'
    Pop $R0
  ${EndIf}
!macroend
!endif

!ifdef BUILD_UNINSTALLER
; Settings > Apps > Uninstall: remove the files with a long-path safe call that does not follow junctions
; (the default RMDir /r stops at paths longer than 260 characters).
!macro customRemoveFiles
  ${if} ${isUpdated}
    ; Called by an older installer that still runs the previous uninstaller: keep electron-builder's behaviour
    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0
    ${if} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFiles
      Pop $R0
      Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
    ${endif}
  ${endif}
  SetOutPath $TEMP
  ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
    nsExec::Exec '"$SYSDIR\cmd.exe" /d /c rd /s /q "\\?\$INSTDIR"'
    Pop $R0
  ${EndIf}
  RMDir /r $INSTDIR
!macroend
!endif
