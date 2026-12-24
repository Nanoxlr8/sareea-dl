; Extra steps for the Sareea DL per-user installer (electron-builder NSIS include).

; Finish page: two optional checkboxes, launch the app and create a desktop shortcut.
; Silent installs skip this page, so a silent install creates no desktop shortcut and does not launch the app.
!macro customFinishPage
  Function SareeaStartApp
    Exec '"$INSTDIR\Sareea DL.exe"'
  FunctionEnd
  Function SareeaDesktopShortcut
    CreateShortCut "$DESKTOP\Sareea DL.lnk" "$INSTDIR\Sareea DL.exe" "" "$INSTDIR\Sareea DL.exe" 0
  FunctionEnd
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Launch Sareea DL"
  !define MUI_FINISHPAGE_RUN_FUNCTION SareeaStartApp
  !define MUI_FINISHPAGE_SHOWREADME ""
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Create a desktop shortcut"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION SareeaDesktopShortcut
  !insertmacro MUI_PAGE_FINISH
!macroend

; Runs before the files are replaced or removed. The scheduled task goes first, or it could start the app again in the
; middle; the app makes it again when it starts. Then the running copy, wherever it was started from, is asked to save and
; end (--quit waits for it), and whatever is still there after that is ended. runs.log tells that this is a version that
; knows --quit; an older one would start instead.
!macro customCheckAppRunning
  nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /TN "Sareea DL keep alive" /F'
  Pop $0
  !ifndef BUILD_UNINSTALLER
    Var /GLOBAL SareeaKeptAlive ; "0" when there was a task
    StrCpy $SareeaKeptAlive $0
  !endif
  DetailPrint "Closing Sareea DL"
  ${If} ${FileExists} "$INSTDIR\Sareea DL.exe"
  ${AndIf} ${FileExists} "$APPDATA\Sareea DL\logs\runs.log"
    nsExec::Exec /TIMEOUT=20000 '"$INSTDIR\Sareea DL.exe" --quit'
    Pop $0
  ${EndIf}
  ReadEnvStr $R0 USERNAME
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "Sareea DL.exe" /FI "USERNAME eq $R0"'
  Pop $0
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "sareea-dl-host.exe" /FI "USERNAME eq $R0"'
  Pop $0
  Sleep 500
!macroend

; A silent update has no finish page to start the app from. If Windows kept it running before, it is started again hidden,
; which also makes the task again; after a Quit it leaves at once.
!macro customInstall
  ${If} ${Silent}
  ${AndIf} $SareeaKeptAlive == "0"
    Exec '"$INSTDIR\Sareea DL.exe" --keep-alive'
  ${EndIf}
!macroend

; Uninstall: remove the browser integration registry keys (HKCU only). User downloads and settings are
; never touched. An update runs this too (--updated) and must leave everything as it is.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.sareea.dl"
    DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.sareea.dl"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.sareea.dl"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.sareea.dl"
    Delete "$DESKTOP\Sareea DL.lnk"
  ${EndIf}
!macroend
