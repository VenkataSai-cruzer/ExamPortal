; Proctify Teacher: the lab server (bundled node.exe, or the app exe itself
; in ELECTRON_RUN_AS_NODE fallback) listens on the LAN for student kiosks
; and UDP discovery. Without a firewall rule Windows prompts on first
; launch — and if that prompt is dismissed, no kiosk can connect and
; discovery silently fails.
; Per-user install (perMachine=false, allowElevation=false): no admin
; rights needed to install or to auto-update silently — faculty lab
; accounts are usually standard users, and a per-machine update prompts
; for elevation nobody can approve mid-lab, so it never installs.
; netsh advfirewall needs elevation, so the rules below are best effort:
; they apply when the installer happens to run elevated, and fail
; harmlessly (ExecToLog) otherwise, leaving the normal Windows
; first-launch prompt on the private/domain network. Program rules
; cover the configured port and discovery, whatever port first-run
; setup chose. Private/domain profiles only: on a public network
; Windows still asks, so the exam server is never silently exposed on
; cafe/public Wi-Fi by the login autostart.
; Uninstall removes the rules and the login-autostart Run entry the app
; registers (setLoginItemSettings, HKCU) — app data is preserved
; (deleteAppDataOnUninstall=false), so reinstalling keeps exam data.
; On upgrade the old uninstaller runs customUnInstall first and the new
; installer re-adds the rules in customInstall; the app re-registers
; autostart on its next launch.
!macro customHeader
  RequestExecutionLevel user

; Auto-remove the legacy all-users (per-machine) copy instead of warning
; about it on every install/update (the old warning dialog told the user to
; uninstall it by hand; it came back on every update
; until they did). Removing a Program Files install needs admin rights,
; which this per-user installer deliberately does not have, so:
;   1. try the legacy uninstaller silently (succeeds when this installer
;      already runs elevated, fails fast without a prompt otherwise);
;   2. if it is still there, ask once via the runas verb (one UAC prompt,
;      Yes removes the old copy for good);
;   3. if that prompt is declined, remember it in HKCU and never prompt
;      or warn again — install continues, and the agent still reports
;      legacy_copy so Teacher > Laboratory flags the PC.
; No path here shows a dialog or blocks the install.
; electron-builder compiles this script twice: once with
; BUILD_UNINSTALLER defined to produce the uninstaller, where
; customInstall (the only caller of ProctifyRemoveLegacy) is excluded.
; Unguarded, the function is unreferenced in that pass and makensis
; warning 6010 fails the build (warnings are errors). Guard the
; variables and function so they exist only in the installer pass.
!ifndef BUILD_UNINSTALLER
Var ProctifyLegacyDir
Var ProctifyLegacyApp
Var ProctifyLegacyExe
Var ProctifyLegacyUninstaller
Var ProctifyLegacyRunValue
Var ProctifyLegacyResult
Var ProctifyLegacyWait
Function ProctifyRemoveLegacy
  ; SELF-DELETE GUARD (beta.3: Teacher vanished right after updating and
  ; clicking Yes on the UAC prompt). customInstall runs after the new
  ; files are written, so if THIS install itself landed in the all-users
  ; folder (inherited from the old per-machine install, or picked on the
  ; directory page), the "legacy" exe/uninstaller below are the copy
  ; that was just installed -- running that uninstaller deletes the new
  ; app. Never remove anything when the legacy dir is, or contains,
  ; $INSTDIR, and never when $INSTDIR is under Program Files at all
  ; (then this install IS the all-users copy; a later per-user install
  ; will migrate it). Skipping is always safe; deleting is not.
  StrCmp $ProctifyLegacyDir $INSTDIR proctify_legacy_done
  StrLen $ProctifyLegacyWait $ProctifyLegacyDir
  StrCpy $ProctifyLegacyResult $INSTDIR $ProctifyLegacyWait
  StrCmp $ProctifyLegacyResult $ProctifyLegacyDir proctify_legacy_done
  StrLen $ProctifyLegacyWait $PROGRAMFILES64
  StrCpy $ProctifyLegacyResult $INSTDIR $ProctifyLegacyWait
  StrCmp $ProctifyLegacyResult $PROGRAMFILES64 proctify_legacy_done
  StrLen $ProctifyLegacyWait $PROGRAMFILES32
  StrCpy $ProctifyLegacyResult $INSTDIR $ProctifyLegacyWait
  StrCmp $ProctifyLegacyResult $PROGRAMFILES32 proctify_legacy_done
  IfFileExists "$ProctifyLegacyDir\$ProctifyLegacyExe" 0 proctify_legacy_done
  IfFileExists "$ProctifyLegacyDir\$ProctifyLegacyUninstaller" 0 proctify_legacy_pending
  DetailPrint "Removing older all-users $ProctifyLegacyApp..."
  ClearErrors
  ExecWait '"$ProctifyLegacyDir\$ProctifyLegacyUninstaller" /S _?=$ProctifyLegacyDir' $ProctifyLegacyResult
  IfFileExists "$ProctifyLegacyDir\$ProctifyLegacyExe" 0 proctify_legacy_gone
  ReadRegStr $ProctifyLegacyResult HKCU "Software\$ProctifyLegacyApp" "LegacyRemovalDeclined"
  StrCmp $ProctifyLegacyResult "1" proctify_legacy_pending
  ClearErrors
  ExecShell "runas" "$ProctifyLegacyDir\$ProctifyLegacyUninstaller" "/S _?=$ProctifyLegacyDir" SW_HIDE
  IfErrors proctify_legacy_declined
  StrCpy $ProctifyLegacyWait "0"
  proctify_legacy_wait:
    Sleep 1000
    IntOp $ProctifyLegacyWait $ProctifyLegacyWait + 1
    IfFileExists "$ProctifyLegacyDir\$ProctifyLegacyExe" 0 proctify_legacy_gone
    IntCmp $ProctifyLegacyWait 90 proctify_legacy_pending proctify_legacy_wait proctify_legacy_wait
  proctify_legacy_declined:
    WriteRegStr HKCU "Software\$ProctifyLegacyApp" "LegacyRemovalDeclined" "1"
  proctify_legacy_pending:
    DetailPrint "Older all-users $ProctifyLegacyApp could not be removed automatically; continuing with this version."
    Goto proctify_legacy_done
  proctify_legacy_gone:
    DeleteRegValue HKCU "Software\$ProctifyLegacyApp" "LegacyRemovalDeclined"
    DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "$ProctifyLegacyRunValue"
    ; The legacy uninstaller also deletes the desktop/Start-menu
    ; shortcuts, which share this install's names -- recreate them
    ; pointing at $INSTDIR so the app does not appear to vanish.
    CreateShortCut "$DESKTOP\$ProctifyLegacyApp.lnk" "$INSTDIR\$ProctifyLegacyExe"
    CreateShortCut "$SMPROGRAMS\$ProctifyLegacyApp.lnk" "$INSTDIR\$ProctifyLegacyExe"
    DetailPrint "Older all-users $ProctifyLegacyApp removed."
  proctify_legacy_done:
FunctionEnd
!endif
!macroend

!macro customInit
  StrCpy $isForceCurrentInstall "1"
  ; Same locked-exe root cause as the student installer: a running Teacher
  ; host or its bundled backend (resources\node-bin\node.exe) locks the old
  ; files and NSIS reports "Failed to uninstall old application files".
  ; Close the app and any process running from the per-user install folder
  ; before the old copy is uninstalled. Best effort only.
  nsExec::ExecToLog 'taskkill /F /IM "Proctify Teacher.exe" /T'
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -like ''*\Programs\Proctify Teacher\*'' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"'
  Sleep 500
!macroend

!macro customInstall
  ; Migration from the old per-machine install: remove the legacy
  ; all-users copy automatically (see ProctifyRemoveLegacy) so only
  ; this per-user version runs. Exam data in the user folder is kept.
  ; No warning dialog.
  StrCpy $ProctifyLegacyApp "Proctify Teacher"
  StrCpy $ProctifyLegacyExe "Proctify Teacher.exe"
  StrCpy $ProctifyLegacyUninstaller "Uninstall Proctify Teacher.exe"
  StrCpy $ProctifyLegacyRunValue "Proctify Teacher"
  StrCpy $ProctifyLegacyDir "$PROGRAMFILES64\Proctify Teacher"
  Call ProctifyRemoveLegacy
  StrCpy $ProctifyLegacyDir "$PROGRAMFILES32\Proctify Teacher"
  Call ProctifyRemoveLegacy
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Proctify Teacher (lab server)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Proctify Teacher (lab server)" dir=in action=allow program="$INSTDIR\resources\node-bin\node.exe" enable=yes profile=private,domain'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Proctify Teacher (app)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Proctify Teacher (app)" dir=in action=allow program="$INSTDIR\Proctify Teacher.exe" enable=yes profile=private,domain'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Proctify Teacher (lab server)"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Proctify Teacher (app)"'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Proctify Teacher"
!macroend
