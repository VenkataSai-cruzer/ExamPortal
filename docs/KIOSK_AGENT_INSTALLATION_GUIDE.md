# Kiosk Agent Installation Guide (Milestone 15)

## Prerequisites
- Node.js 18+ on student PC.
- CBT Student Kiosk installed (NSIS) at `C:\\Program Files\\CBT Student Kiosk`.
- Server URL from administrator.

## Install agent
1. Copy `kiosk-agent` folder to `C:\\Program Files\\cbt-agent` (admin).
2. Run `npm install` in that folder.
3. Create `%APPDATA%\\cbt-agent\\config.json`:
   ```json
   { "serverUrl": "http://SERVER-IP:3000" }
   ```
4. Register device: run `node agent.js` once (creates device ID and token). Approve device in Staff Portal → Kiosks.
5. Create a Task Scheduler task (Standard User, "Run only when user is logged on") to run `node C:\\Program Files\\cbt-agent\\agent.js` at user logon. Do not run at Windows startup for all users.

## Repair / removal
- Stop task, delete task, remove folder. Device can be deactivated in portal.
- Device identity persists in `%APPDATA%\\cbt-agent\\device-id.txt`; delete to re-register.

## Notes
- Agent runs silently; kiosk launches only on server command.
- Heartbeat every 15s; offline after 45s.
EOF