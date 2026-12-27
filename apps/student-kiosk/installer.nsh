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
  ; Migration from the old per-machine install: this per-user copy
  ; installs beside it and cannot remove it without admin rights.
  ; Warn interactively (silent auto-update shows nothing); the old
  ; HKLM autostart should be removed by uninstalling the old copy.
  IfFileExists "$PROGRAMFILES64\Proctify Student Kiosk\Proctify Student Kiosk.exe" 0 proctify_no_legacy_student
    MessageBox MB_OK|MB_ICONEXCLAMATION "An older all-users Proctify Student Kiosk is installed on this PC. After this install, uninstall the old copy (Settings > Apps, needs admin) so only this version starts at login. Install this copy while logged in as the lab/student account."
  proctify_no_legacy_student:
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
