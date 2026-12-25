; Proctify Student Kiosk: start the hidden agent at every login so the
; teacher can open the kiosk on demand. The agent auto-discovers the
; teacher server on the LAN; no server IP is typed on student PCs.
; Uninstall removes the task but preserves app data (device identity),
; so reinstalling keeps the same approved PC in the teacher's Laboratory.
!macro customInstall
  nsExec::ExecToLog 'schtasks /Create /F /TN "Proctify Student Kiosk Agent" /SC ONLOGON /RL LIMITED /TR "\"$INSTDIR\Proctify Student Kiosk.exe\" --agent"'
  ; Start it now too, so this PC appears in Laboratory without a reboot.
  ; Run through the scheduled task (logged-on user, LIMITED), NOT Exec
  ; from this elevated installer: an elevated agent writes identity and
  ; config into the admin profile, so the desktop app for the real user
  ; finds nothing and the PC never registers under that user.
  nsExec::ExecToLog 'schtasks /Run /TN "Proctify Student Kiosk Agent"'
!macroend

!macro customUnInstall
  nsExec::ExecToLog 'schtasks /Delete /F /TN "Proctify Student Kiosk Agent"'
!macroend
