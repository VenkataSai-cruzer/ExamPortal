# CBT Examination System — Windows Kiosk Setup

## Electron-Level Restrictions Already Implemented

- Full-screen kiosk mode.
- Navigation locked to the configured server origin and `/student-app/`.
- New windows/popups denied.
- DevTools disabled.
- Common shortcuts blocked (F5, F11, F12, Ctrl+R, Ctrl+Shift+I/J/C, Ctrl+U/W/N/T, Alt+F4, Escape).
- Permission requests denied.
- Single-instance lock.
- Renderer crash/reload recovery.

## Operating-System-Level Setup Required

Electron alone cannot block every Windows escape route. Configure the following on each student machine.

1. Create a standard (non-administrator) local Windows user for exams.
2. Use Group Policy (`gpedit.msc`) to restrict the student account:
   - Disable Task Manager.
   - Disable Registry Editor.
   - Disable Command Prompt and PowerShell.
   - Hide desktop icons and disable desktop right-click.
   - Prevent access to Control Panel and Settings.
3. Disable or restrict `Ctrl+Alt+Delete` options via Group Policy.
4. Disable Windows key, Alt+Tab, Alt+F4, and Ctrl+Esc where possible.
5. Remove shortcuts to browsers and other applications for the student account.
6. Disable USB storage and optical media if required by policy.
7. Optionally use Windows Assigned Access / single-app kiosk mode to launch the CBT kiosk automatically.
8. Configure application auto-start for the student account.
9. Restrict outbound network traffic to the examination server if required.

## Administrator Exit Procedure

- The kiosk is closed by the application flow or by an administrator with appropriate Windows access.
- Students must not have administrator privileges.
- If the kiosk exits, students cannot reach admin pages because in-app navigation is blocked.

## Distinction

- Electron restrictions are application-level and are implemented in `electron-student/main.js`.
- OS-level restrictions are deployment-level and must be configured by the administrator on each Windows machine.