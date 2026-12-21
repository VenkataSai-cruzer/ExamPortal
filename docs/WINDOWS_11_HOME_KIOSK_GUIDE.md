# Windows 11 Home Kiosk Guide (Milestone 15)

## On-demand behavior (mandatory)
- The Student Kiosk does NOT launch when Windows starts.
- Normal mode: Windows starts normally, Standard User desktop available, kiosk closed.
- Exam mode: teacher activates selected PCs via Staff Portal; agent launches kiosk.
- Exam end: teacher stops; server finalizes; kiosk closes; desktop returns.

## Windows 11 Home limitations
- Assigned Access / Shell Launcher are not available on Home editions. Full OS-level lockdown cannot be guaranteed by Electron alone.
- Secure attention sequence (Ctrl+Alt+Del), Task Manager and Win keys cannot be reliably blocked by ordinary Electron code.
- The Background Agent must run under the Standard User account; it cannot escalate privileges.

## Safe restrictions implemented in-app
- Kiosk window: fullscreen, frameless, kiosk mode, shortcut blocking (F5, F11, F12, reload, devtools, new window).
- Navigation locked to configured server origin and `/student-app`.
- DevTools disabled in production.
- Agent and its config stored under `%APPDATA%\\cbt-agent`, not writable by other users but Standard User can modify own; protect via NTFS permissions in deployment.

## Standard User protection
- Install agent and kiosk under `C:\\Program Files` (admin-only write).
- Set NTFS permissions so Standard Users cannot modify binaries/config.
- Do not grant Administrator privileges to students.

## If full lockdown is required
Use Windows 11 Pro/Enterprise with Assigned Access, or a third-party shell replacement, plus GPO. Document any registry/system changes with approval and rollback.
EOF