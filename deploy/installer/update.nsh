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
;
; 2026-12-18: a user saw the progress bar fill twice and then stand still for about ten minutes, with no text.
; electron-builder hides every status line (SetDetailsPrint none, ShowInstDetails nevershow), and it extracted
; the 7z package to $PLUGINSDIR\7z-out and then copied the 11,000+ files again into the installation folder
; (CopyFiles /SILENT, no progress) - the antivirus scanned every file twice. Now each step writes its own line
; above the progress bar (coworkStatus), and an empty destination is extracted straight into the installation
; folder with a percentage line (coworkExtract7z, called from electron-builder's extractUsing7za through
; scripts/nsis-extract-patch.mjs).

; This file is included before multiUser.nsh, and .onInstFailed below expands the macro right here:
; define the registry keys the same way multiUser.nsh does (it uses /ifndef too).
!define /ifndef INSTALL_REGISTRY_KEY "Software\${APP_GUID}"
!define /ifndef UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"

; The line above the progress bar. textonly writes only that line (the details list stays hidden) and
; lastused puts back electron-builder's mode, so its own steps keep the line quiet until the next one.
!macro coworkStatus TEXT
  SetDetailsPrint textonly
  DetailPrint "${TEXT}"
  SetDetailsPrint lastused
!macroend

; One line in setup.log in the format of stop-desktop.ps1 (same folder: the LOCALAPPDATA environment variable).
; ASCII text only (no paths: user names may not be). Keeps $0-$7 and leaves the error flag clear.
!macro coworkLog STEP TEXT
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  StrCpy $7 "${TEXT}"
  System::Call '*(&i2,&i2,&i2,&i2,&i2,&i2,&i2,&i2)p.r0'
  System::Call 'kernel32::GetLocalTime(pr0)'
  System::Call '*$0(&i2.r1,&i2.r2,&i2,&i2.r3,&i2.r4,&i2.r5,&i2.r6,&i2)'
  System::Free $0
  IntFmt $2 "%02d" $2
  IntFmt $3 "%02d" $3
  IntFmt $4 "%02d" $4
  IntFmt $5 "%02d" $5
  IntFmt $6 "%02d" $6
  ReadEnvStr $0 LOCALAPPDATA
  CreateDirectory "$0\Hwpx Cowork Setup"
  ClearErrors
  FileOpen $0 "$0\Hwpx Cowork Setup\setup.log" a
  IfErrors +4
    FileSeek $0 0 END   ; mode "a" keeps the contents but starts at the beginning
    FileWrite $0 "$1-$2-$3T$4:$5:$6 [${STEP}] $7$\r$\n"
    FileClose $0
  ClearErrors
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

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
    !insertmacro coworkStatus "실행 중인 Hwpx Cowork가 있는지 확인하는 중…"
    nsExec::Exec '$R2 -Action Check'
    Pop $R0
    StrCmp $R0 0 cowork_done
    StrCmp $R0 10 0 cowork_blocked
    IfSilent cowork_close
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "실행 중인 Hwpx Cowork 앱과 이 설치에서 시작한 서버를 먼저 종료합니다.$\r$\n$\r$\n[확인]을 누른 뒤, 편집 중인 문서에 저장 확인이 나타나면 앱에서 마무리해 주세요." IDOK cowork_close IDCANCEL cowork_cancel
  cowork_close:
    !insertmacro coworkStatus "앱과 서버가 저장을 마치고 종료될 때까지 기다리는 중…"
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
    !insertmacro coworkStatus "이전 버전 폴더를 옆으로 옮기는 중…"
    nsExec::Exec '$R2 -Action Park -UninstallKey "${UNINSTALL_REGISTRY_KEY}" -InstallKey "${INSTALL_REGISTRY_KEY}"'
    Pop $R0
    StrCmp $R0 0 cowork_parked
    IfSilent cowork_cancel
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "이전 버전 폴더를 옮기지 못했습니다(코드 $R0). 아무 파일도 바꾸지 않았습니다.$\r$\n$\r$\n다른 프로그램(탐색기 창·백신 검사 등)이 설치 폴더를 쓰고 있으면 닫은 뒤 [다시 시도]를 누르세요.$\r$\n자세한 기록: $LOCALAPPDATA\Hwpx Cowork Setup\setup.log" IDRETRY cowork_check
    Goto cowork_cancel
  cowork_parked:
    ; electron-builder now writes the 7z package (about 250 MB) to the temporary folder: the first bar
    !insertmacro coworkStatus "설치 1/3: 설치 파일을 준비하는 중…"
  !endif
!macroend

; [hwpx-cowork] Inserted at the top of electron-builder's extractUsing7za (scripts/nsis-extract-patch.mjs).
; $OUTDIR is the installation folder. When it holds nothing but uninstallerIcon.ico - a new installation, or an
; update after Park moved the previous folder aside - the package is extracted straight into it with a percentage
; line, checked, and electron-builder's temporary copy (7z-out + CopyFiles) is skipped. Anything else in the
; folder keeps electron-builder's way (extract to 7z-out, then copy). Missing files after the extraction
; (antivirus quarantine, full disk) ask to try again; [Cancel] or a silent install fails the section, so
; .onInstFailed puts the previous version back. Plain StrCmp/IfFileExists: no LogicLib needed.
!macro coworkExtract7z FILE
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $R6 "empty"
  ClearErrors
  FindFirst $R7 $R8 "$OUTDIR\*"
  cowork_x_scan:
    StrCmp $R8 "" cowork_x_scanned
    StrCmp $R8 "." cowork_x_next
    StrCmp $R8 ".." cowork_x_next
    StrCmp $R8 "uninstallerIcon.ico" cowork_x_next
    StrCpy $R6 "used"
    Goto cowork_x_scanned
  cowork_x_next:
    FindNext $R7 $R8
    Goto cowork_x_scan
  cowork_x_scanned:
  FindClose $R7
  ClearErrors
  StrCmp $R6 "empty" cowork_x_direct
    !insertmacro coworkLog "install" "extract via temporary folder (destination not empty)"
    !insertmacro coworkStatus "설치 2/3: 프로그램 파일을 푸는 중… (몇 분 걸릴 수 있습니다)"
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $R6
    Goto cowork_x_end
  cowork_x_direct:
    !insertmacro coworkLog "install" "extract direct start"
    System::Call 'kernel32::GetTickCount()i.R9'
  cowork_x_extract:
    Nsis7z::ExtractWithDetails "${FILE}" "설치 2/3: 프로그램 파일 설치 중 %s · 백신 검사로 잠시 멈출 수 있음"
    IfFileExists "$OUTDIR\${APP_EXECUTABLE_FILENAME}" 0 cowork_x_missing
    IfFileExists "$OUTDIR\resources\app\main.mjs" 0 cowork_x_missing
    IfFileExists "$OUTDIR\resources\runtime\node.exe" 0 cowork_x_missing
    IfFileExists "$OUTDIR\resources\payload\app\server\index.js" 0 cowork_x_missing
    System::Call 'kernel32::GetTickCount()i.R8'
    IntOp $R8 $R8 - $R9
    IntOp $R8 $R8 / 1000
    !insertmacro coworkLog "install" "extract direct done in $R8 s"
    Delete "${FILE}"
    ClearErrors
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $R6
    Goto DoneExtract7za
  cowork_x_missing:
    !insertmacro coworkLog "install" "extract direct: program files missing after extraction"
    IfSilent cowork_x_fail
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "프로그램 파일 일부가 설치 폴더에 없습니다. 백신 프로그램이 파일을 격리했거나 디스크 공간이 모자랄 수 있습니다.$\r$\n$\r$\n[다시 시도]를 누르면 다시 풉니다. [취소]를 누르면 설치를 멈춥니다(이전 버전이 있으면 설치 창의 [취소]로 되돌립니다).$\r$\n자세한 기록: $LOCALAPPDATA\Hwpx Cowork Setup\setup.log" IDRETRY cowork_x_extract
  cowork_x_fail:
    Pop $R9
    Pop $R8
    Pop $R7
    Pop $R6
    !insertmacro coworkLog "install" "extract direct: installation stopped"
    ; NSIS calls .onInstFailed (Restore) when [Cancel] is pressed on the failed page: say so on the status line
    ; (Abort shows its text there only when details printing is on; electron-builder turned it off)
    SetDetailsPrint textonly
    Abort "설치하지 못했습니다. [취소]를 누르면 설치를 마칩니다(이전 버전이 있으면 되돌립니다)."
  cowork_x_end:
!macroend

; [hwpx-cowork] 2026-12-22 "Open with" registration (double-click a document in Explorer). Per user (HKCU) only.
; It never takes over a default: the ".ext" default value and UserChoice stay as they are, the app only joins the
; candidates (OpenWithProgids, Default apps). The user picks the default in Windows. The browser extension
; (integrations/browser-open) finds the app through the native messaging host key of Chrome, which Brave reads too.
; Harness: artifacts/pc-file-open-20261222/harness (HKCU is redirected to a private hive file there).
!define COWORK_CLASSES "Software\Classes"
!define COWORK_CAPABILITIES "Software\Hwpx Cowork\Capabilities"
!define COWORK_REGISTERED "Software\RegisteredApplications"
!define COWORK_NATIVE_HOST "Software\Google\Chrome\NativeMessagingHosts\kr.hwpx.cowork.open"

!macro coworkEachDocument DO
  !insertmacro ${DO} "hwpx" "한글 문서(HWPX)"
  !insertmacro ${DO} "hwp" "한글 문서(HWP)"
  !insertmacro ${DO} "docx" "Word 문서"
  !insertmacro ${DO} "pptx" "PowerPoint 프레젠테이션"
  !insertmacro ${DO} "xlsx" "Excel 통합 문서"
  !insertmacro ${DO} "pdf" "PDF 문서"
  !insertmacro ${DO} "md" "Markdown 문서"
!macroend

!macro coworkAddDocument EXT NAME
  WriteRegStr HKCU "${COWORK_CLASSES}\HwpxCowork.${EXT}" "" "${NAME}"
  WriteRegStr HKCU "${COWORK_CLASSES}\HwpxCowork.${EXT}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "${COWORK_CLASSES}\HwpxCowork.${EXT}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "${COWORK_CLASSES}\.${EXT}\OpenWithProgids" "HwpxCowork.${EXT}" ""
  WriteRegStr HKCU "${COWORK_CLASSES}\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".${EXT}" ""
  WriteRegStr HKCU "${COWORK_CAPABILITIES}\FileAssociations" ".${EXT}" "HwpxCowork.${EXT}"
!macroend

!macro coworkRemoveDocument EXT NAME
  DeleteRegKey HKCU "${COWORK_CLASSES}\HwpxCowork.${EXT}"
  DeleteRegValue HKCU "${COWORK_CLASSES}\.${EXT}\OpenWithProgids" "HwpxCowork.${EXT}"
  ; The ".ext" keys stay: /ifempty looks at subkeys only and would drop another program's default value
!macroend

!macro coworkRegisterDocuments
  !insertmacro coworkEachDocument coworkAddDocument
  WriteRegStr HKCU "${COWORK_CLASSES}\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "Hwpx Cowork"
  WriteRegStr HKCU "${COWORK_CLASSES}\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "${COWORK_CAPABILITIES}" "ApplicationName" "Hwpx Cowork"
  WriteRegStr HKCU "${COWORK_CAPABILITIES}" "ApplicationDescription" "HWPX·HWP·Word·PowerPoint·Excel·PDF 문서를 열고 고칩니다."
  WriteRegStr HKCU "${COWORK_REGISTERED}" "Hwpx Cowork" "${COWORK_CAPABILITIES}"
  WriteRegStr HKCU "${COWORK_NATIVE_HOST}" "" "$INSTDIR\resources\payload\app\integrations\browser-open\native-host.json"
  ClearErrors
!macroend

!macro coworkUnregisterDocuments
  !insertmacro coworkEachDocument coworkRemoveDocument
  DeleteRegKey HKCU "${COWORK_CLASSES}\Applications\${APP_EXECUTABLE_FILENAME}"
  DeleteRegKey HKCU "${COWORK_CAPABILITIES}"
  DeleteRegKey /ifempty HKCU "Software\Hwpx Cowork"
  DeleteRegValue HKCU "${COWORK_REGISTERED}" "Hwpx Cowork"
  DeleteRegKey HKCU "${COWORK_NATIVE_HOST}"
  ClearErrors
!macroend

!ifndef BUILD_UNINSTALLER
; Extraction or another step failed after Park: put the previous installation back.
Function .onInstFailed
  ; SetOutPath $INSTDIR made the installation folder this process's current directory, and nsExec children
  ; inherit it: Windows refuses to rename a folder that is a current directory (Restore failed with win32=32,
  ; found by the 2026-12-18 harness). Step out of it first ($TEMP, not $PLUGINSDIR: NSIS removes that one on exit).
  SetOutPath "$TEMP"
  !insertmacro coworkHelperCommand
  !insertmacro coworkStatus "설치하지 못해 이전 버전을 되돌리는 중…"
  nsExec::Exec '$R2 -Action Restore'
  Pop $R0
  StrCmp $R0 0 +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "이전 버전을 자동으로 되돌리지 못했습니다. 이전 폴더는 지우지 않고 남아 있습니다.$\r$\n자세한 기록: $LOCALAPPDATA\Hwpx Cowork Setup\setup.log" /SD IDOK
FunctionEnd

!macro customInstall
  !insertmacro coworkStatus "설치 3/3: 바로 가기를 만들고 이전 버전 폴더를 정리하는 중…"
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
  !insertmacro coworkRegisterDocuments
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  !insertmacro coworkHelperCommand
  nsExec::Exec '$R2 -Action Finish'
  Pop $R0
  ; 2026-12-03: read every installed file once so the antivirus (Windows Security etc.) scans it now and
  ; remembers it; otherwise the first start waits for those scans. Reads only, changes no security setting,
  ; stops after 120 seconds and never fails the installation (warm-files.mjs, same folder).
  ${If} ${FileExists} "$INSTDIR\resources\runtime\node.exe"
    File "/oname=$PLUGINSDIR\warm-files.mjs" "${BUILD_RESOURCES_DIR}\warm-files.mjs"
    !insertmacro coworkStatus "설치 3/3: 백신 검사를 미리 끝내는 중… (최대 2분)"
    nsExec::Exec '"$INSTDIR\resources\runtime\node.exe" "$PLUGINSDIR\warm-files.mjs" "$INSTDIR" --seconds 120'
    Pop $R0
  ${EndIf}
!macroend
!endif

!ifdef BUILD_UNINSTALLER
; Removed only by a real uninstall: an update writes the same keys again (customInstall)
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro coworkUnregisterDocuments
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${endif}
!macroend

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
  ${AndIf} ${FileExists} "$INSTDIR\resources\app\package.json"
    nsExec::Exec '"$SYSDIR\cmd.exe" /d /c rd /s /q "\\?\$INSTDIR"'
    Pop $R0
  ${EndIf}
  RMDir /r $INSTDIR
!macroend
!endif
