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
  ; Warn interactively (silent auto-update shows nothing).
  IfFileExists "$PROGRAMFILES64\Proctify Teacher\Proctify Teacher.exe" 0 proctify_no_legacy_teacher
    MessageBox MB_OK|MB_ICONEXCLAMATION "An older all-users Proctify Teacher is installed on this PC. After this install, uninstall the old copy (Settings > Apps, needs admin) so only this version runs. Exam data in your user folder is kept."
  proctify_no_legacy_teacher:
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
