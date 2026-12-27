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
