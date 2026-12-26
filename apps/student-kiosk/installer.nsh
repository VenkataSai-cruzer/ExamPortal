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
  ; Per-user installer must NEVER elevate: asInvoker means Windows
  ; shows no UAC prompt even when a legacy all-users copy exists
  ; (beta.12 update still prompted). Legacy copy stays for one-time
  ; manual uninstall, warned in customInstall.
  RequestExecutionLevel user
!macroend

!macro customInit
  ; Force per-user install even when a legacy all-users copy exists:
  ; otherwise NSIS detects the per-machine install and elevates to
  ; remove it, so every silent auto-update shows a UAC prompt nobody
  ; in the lab can approve. The legacy copy is left for a one-time
  ; manual uninstall (warned about in customInstall).
  StrCpy $isForceCurrentInstall "1"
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
