# Central Server Setup (Milestone 15)

## Overview
The CBT server runs on one dedicated Windows computer and serves the staff portal, student kiosk frontend, API, Socket.IO, and SQLite database to all LAN clients.

## Prerequisites
- Windows 10/11 (64-bit).
- Node.js 18+ installed.
- Project copied to a stable path, e.g. `C:\cbt-system`.
- A strong `CBT_ADMIN_PASSWORD` (8+ chars) and `JWT_SECRET` (32+ chars) in `backend/.env`.

## Persistent data directory (important)
Production data must live **outside** the application release directory so updates never overwrite it.

Set in `backend/.env`:
```
CBT_DATA_DIR=C:\cbt-data
PORT=3000
JWT_SECRET=... (32+ chars)
CBT_ADMIN_PASSWORD=... (8+ chars)
```
`CBT_DATA_DIR` holds `cbt.db`, `kiosk-releases/`, `deployments/`, and backups referenced by the app. Keep this directory in your backup plan.

## Manual start (development / first run)
```
cd C:\cbt-system
npm run start
```
First run creates the database and seeds the admin account.

## Running as a Windows service (recommended)
Use NSSM (https://nssm.cc) to wrap Node:

1. Install NSSM and add to PATH.
2. Open an elevated PowerShell:
   ```
   nssm install CBTServer "C:\Program Files\nodejs\node.exe" "C:\cbt-system\backend\src\server.js"
   nssm set CBTServer AppDirectory "C:\cbt-system\backend"
   nssm set CBTServer AppEnvironmentExtra "CBT_DATA_DIR=C:\cbt-data" "PORT=3000"
   nssm set CBTServer Start SERVICE_AUTO_START
   nssm set CBTServer AppExit Default Restart
   nssm set CBTServer AppRestartDelay 5000
   nssm start CBTServer
   ```
3. Verify: `nssm status CBTServer` and `curl http://127.0.0.1:3000/api/health`.

The service auto-starts after reboot and restarts on failure. No terminal window is required.

### Task Scheduler alternative
If NSSM is unavailable, create a Task Scheduler task running `node C:\cbt-system\backend\src\server.js` at startup under a service account, with "Run whether user is logged on or not" and restart on failure.

## Health monitoring
- `GET /api/health` returns `{ status, localIPs, primaryIP, port }`.
- `GET /api/admin/server-status` (admin) returns uptime, connected clients, IP.
- The staff dashboard polls server status every 8 seconds.

## Firewall
Allow inbound TCP on the configured port (default 3000) for Domain/Private profiles.

## Safe shutdown / backup
- The server handles SIGTERM/SIGINT and finalizes expired attempts before exit.
- Create backups from Staff Portal → Settings → Backup, or `POST /api/admin/backup`.
- Never delete `CBT_DATA_DIR` during updates.

## Migration
Schema migrations run automatically on startup (`db.js`), including new Milestone 15 tables. No manual SQL required.
EOF