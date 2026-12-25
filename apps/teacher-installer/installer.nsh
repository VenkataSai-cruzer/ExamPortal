; Proctify Teacher: the lab server (bundled node.exe, or the app exe itself
; in ELECTRON_RUN_AS_NODE fallback) listens on the LAN for student kiosks
; and UDP discovery. Without a firewall rule Windows prompts on first
; launch — and if that prompt is dismissed, or the faculty account cannot
; approve it, no kiosk can connect and discovery silently fails. The
; per-machine installer is already elevated, so add program rules here
; (program rules cover the configured port and discovery, whatever port
; first-run setup chose). Private/domain profiles only: on a public
; network Windows still asks, so the exam server is never silently
; exposed on cafe/public Wi-Fi by the login autostart.
; Uninstall removes the rules and the login-autostart Run entry the app
; registers (setLoginItemSettings, HKCU) — app data is preserved
; (deleteAppDataOnUninstall=false), so reinstalling keeps exam data.
; On upgrade the old uninstaller runs customUnInstall first and the new
; installer re-adds the rules in customInstall; the app re-registers
; autostart on its next launch.
!macro customInstall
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
