# Kiosk Auto-Start Guide (Milestone 15)

## What is automated
The Electron kiosk supports:
- Single-instance protection (already enforced).
- Full-screen kiosk mode with shortcut blocking.
- Launch on demand only: the kiosk does NOT auto-start with Windows; it is started by the Background Kiosk Agent when a teacher starts an examination.
- Automatic reconnection: the kiosk retries loading the student app and shows a friendly "Connecting…" screen when the server is unreachable.
- Crash recovery: renderer crashes trigger automatic reload.

## Installer configuration
The NSIS installer creates desktop and Start Menu shortcuts only. Do not configure the kiosk to auto-start with Windows; launch remains on demand via the Background Kiosk Agent.

If a previous build enabled auto-start, remove the Run entry:
```
reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v "CBT Student Kiosk" /f
```

## Windows Assigned Access / Group Policy (recommended for strong lockdown)
Electron alone cannot fully lock down Windows. For exam halls, combine the kiosk with:
- Windows Assigned Access (single-app kiosk) launching the CBT kiosk executable, or
- Shell replacement via Group Policy for a dedicated exam user account, or
- Disable Task Manager, Win keys, and USB via GPO.

See `electron-student/WINDOWS_KIOSK_RESTRICTIONS.md` for the full list of in-app restrictions and their limits.

## Server-unavailable behavior
If the server cannot be reached, the kiosk displays `unavailable.html` ("Connecting to examination server…") and retries every 3 seconds. No student action is required.

## Device identity
Each installation generates a unique device ID stored in the user data folder (`device-id.txt`). IP address is never used as the identifier.
EOF