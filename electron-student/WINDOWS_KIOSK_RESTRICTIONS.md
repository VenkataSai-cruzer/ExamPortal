# Windows Kiosk Restrictions (CBT Student Kiosk)

Electron alone cannot block every Windows escape route. The kiosk window
disables in-app navigation, menus, DevTools, new windows and common
shortcuts, but the operating system must also be hardened on each student
machine.

## Restrictions to configure on Windows

1. **Dedicated student account**
   - Create a standard (non-administrator) local Windows user for exams.
   - Do not give students administrator privileges.

2. **Shell / desktop lockdown**
   - Use Group Policy (`gpedit.msc`) or MDM to restrict the student account:
     - Disable Task Manager (`Ctrl+Shift+Esc`).
     - Disable Registry Editor.
     - Disable Command Prompt and PowerShell.
     - Hide desktop icons and disable right-click on the desktop.
     - Prevent access to Control Panel and Settings.
   - Optionally set the kiosk app as the shell replacement for the account
     (Assigned Access / Kiosk mode) so Windows starts directly into the app.

3. **Keyboard shortcuts Electron cannot block**
   - `Ctrl+Alt+Delete` (Secure Attention Sequence) is handled by Windows and
     cannot be intercepted by Electron. Restrict the resulting options via
     Group Policy (Task Manager, Lock, Sign out, Change password).
   - `Windows` key, `Alt+Tab`, `Alt+F4` and `Ctrl+Esc` should be disabled
     through Group Policy / keyboard filter drivers where possible.
   - `Alt+F4` is also blocked inside the app, but OS-level handling may still
     apply.

4. **Browser / other apps**
   - Remove or hide shortcuts to browsers and other applications for the
     student account.
   - Disable USB storage and optical media if required by school policy.

5. **Network**
   - Ensure student machines can reach only the examination server on the
     configured LAN IP/port. Firewall rules may restrict other outbound
     traffic during exams.

## Notes

- The CBT Student Kiosk is a client only. It contains no admin credentials or
  server secrets.
- If the kiosk process exits, students can only relaunch the configured
  application; they cannot reach the admin dashboard because navigation to
  `/admin` routes is blocked inside the app.
- For the strongest lockdown, combine this Electron kiosk with Windows
  Assigned Access (single-app kiosk) or a third-party shell replacement.