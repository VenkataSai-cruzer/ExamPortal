; Proctify Student Kiosk: start the hidden agent at every login so the
; teacher can open the kiosk on demand. The agent auto-discovers the
; teacher server on the LAN; no server IP is typed on student PCs.
; Per-user install (perMachine=false, allowElevation=false): no admin
; rights needed to install or to auto-update silently — lab accounts
; are usually standard users, and a per-machine update prompts for
; elevation nobody in the lab can approve, so it never installs.
; Trade-off: autostart is registered for the installing account only,
; so install while logged in as the lab/student account that writes
; exams. The app also re-registers its login item on every launch, so
; any account that opens it once gets the agent at its next login.
; Uninstall removes the task and Run entry but preserves app data
; (device identity), so reinstalling keeps the same approved PC in
; the teacher's Laboratory.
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
  ; Root cause of "Failed to uninstall old application files" (beta.12/13
  ; update on the student laptop): the detached background agent (and a
  ; status/kiosk host started by an earlier launch or the watchdog) keeps
  ; running from the installed exe while NSIS uninstalls the old copy, so
  ; the exe is locked and uninstall fails. The host only kills an agent it
  ; spawned itself. Real updaters close the running app first: disable the
  ; watchdog so it cannot relaunch the agent mid-install (customInstall
  ; re-creates both tasks), then stop every process running this exe.
  ; Best effort: failures here must never block the install itself.
  nsExec::ExecToLog 'schtasks /Change /TN "Proctify Student Kiosk Watchdog" /DISABLE'
  nsExec::ExecToLog 'schtasks /Change /TN "Proctify Student Kiosk Agent" /DISABLE'
  nsExec::ExecToLog 'taskkill /F /IM "Proctify Student Kiosk.exe" /T'
  Sleep 500
!macroend

!macro customInstall
  ; Migration from the old per-machine install: remove the legacy
  ; all-users copy automatically (see ProctifyRemoveLegacy) so only
  ; this per-user version autostarts. No warning dialog.
  StrCpy $ProctifyLegacyApp "Proctify Student Kiosk"
  StrCpy $ProctifyLegacyExe "Proctify Student Kiosk.exe"
  StrCpy $ProctifyLegacyUninstaller "Uninstall Proctify Student Kiosk.exe"
  StrCpy $ProctifyLegacyRunValue "Proctify Student Kiosk Agent"
  StrCpy $ProctifyLegacyDir "$PROGRAMFILES64\Proctify Student Kiosk"
  Call ProctifyRemoveLegacy
  StrCpy $ProctifyLegacyDir "$PROGRAMFILES32\Proctify Student Kiosk"
  Call ProctifyRemoveLegacy
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Proctify Student Kiosk Agent" '"$INSTDIR\Proctify Student Kiosk.exe" --agent'
  nsExec::ExecToLog 'schtasks /Create /F /TN "Proctify Student Kiosk Agent" /SC ONLOGON /RL LIMITED /TR "\"$INSTDIR\Proctify Student Kiosk.exe\" --agent"'
  ; Start it now too, so this PC appears in Laboratory without a reboot.
  ; Run through the scheduled task (logged-on user, LIMITED), NOT Exec
  ; from the installer: an elevated agent writes identity and config
  ; into the admin profile, so the desktop app for the real user finds
  ; nothing and the PC never registers under that user.
  nsExec::ExecToLog 'schtasks /Run /TN "Proctify Student Kiosk Agent"'
  ; Watchdog: if host+agent ever die (crash/update), relaunch hidden
  ; agent within 5 minutes without anyone opening the app. When already
  ; running, the single-instance --agent launch exits immediately.
  nsExec::ExecToLog 'schtasks /Create /F /TN "Proctify Student Kiosk Watchdog" /SC MINUTE /MO 5 /RL LIMITED /TR "\"$INSTDIR\Proctify Student Kiosk.exe\" --agent"'
!macroend

!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Proctify Student Kiosk Agent"
  ; Legacy per-machine installs wrote the all-users entry; removing it
  ; needs elevation and fails silently without it (best effort).
  DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "Proctify Student Kiosk Agent"
  nsExec::ExecToLog 'schtasks /Delete /F /TN "Proctify Student Kiosk Agent"'
  nsExec::ExecToLog 'schtasks /Delete /F /TN "Proctify Student Kiosk Watchdog"'
!macroend
