# Installation Guide

This guide is for a clean Windows 11 computer acting as the central CBT server or a student lab PC. No Visual Studio Code, Kiro, or open terminal is required after installation.

## 1. Prerequisites

- Windows 10/11 (64-bit).
- Node.js 18+ installed and added to PATH (`node --version`).
- A stable project path, for example `C:\cbt-system`.
- A strong `CBT_ADMIN_PASSWORD` (8+ characters) and `JWT_SECRET` (32+ characters).
- For student PCs: CBT Student Kiosk installer and Node.js 18+.

## 2. Server installation (central lab computer)

1. Copy the project to `C:\cbt-system`.
2. Open an elevated terminal once:
   ```bat
   cd C:\cbt-system\backend
   copy .env.example .env
   ```
3. Edit `backend\.env`:
   ```env
   JWT_SECRET=<strong-random-secret-at-least-32-chars>
   CBT_ADMIN_USERNAME=admin
   CBT_ADMIN_PASSWORD=<strong-admin-password>
   PORT=3000
   CBT_DATA_DIR=C:\cbt-data
   ```
4. Install dependencies:
   ```bat
   cd C:\cbt-system
   npm run install:all
   ```
5. Build frontends:
   ```bat
   npm run build:frontend
   npm run build:frontend:student
   ```
6. First run (creates the database and seeds the admin account):
   ```bat
   cd C:\cbt-system\backend
   node src\server.js
   ```
   Note the printed Network IP, then stop the server (`Ctrl+C`).
7. Install the server as a startup service:
   ```bat
   cd C:\cbt-system
   node deployment\scripts\cbt-server-service.js install
   ```
   This creates the `CBT Server` scheduled task (`ONSTART`, highest privileges) with watchdog crash recovery.
8. Start the service:
   ```bat
   node deployment\scripts\cbt-server-service.js start
   ```
9. Verify:
   ```bat
   node deployment\scripts\cbt-server-service.js status
   curl http://127.0.0.1:3000/api/health
   ```
10. Windows Firewall: allow inbound TCP on the configured port (default 3000) for Domain/Private profiles.

## 3. Server IP discovery

- Run `node deployment\scripts\cbt-admin-launcher.js` (or open the Staff Portal).
- The health endpoint `GET /api/health` returns `localIPs` and `primaryIP`.
- Share `http://SERVER-IP:3000` with staff and configure it in the kiosk agent.

## 4. Staff Portal access

- Open `http://SERVER-IP:3000/` in a browser on the server or any LAN client.
- Log in with the admin credentials from `.env`.
- Change the default password after first login if required by your policy.

## 5. Device registration and approval

1. Install the CBT Student Kiosk on each student PC.
2. Install and configure the Kiosk Agent (section 6).
3. The agent registers itself; the device appears in Staff Portal → Kiosks as pending approval.
4. Approve and activate the device before use.
5. Assign students to devices via seating plans and lock the plan.

## 6. Kiosk Agent installation (student PCs)

1. Ensure Node.js 18+ is installed.
2. Copy the project (or at least `kiosk-agent/`) to the student PC.
3. Open an elevated terminal:
   ```bat
   cd C:\cbt-system
   npm --prefix kiosk-agent install
   node deployment\scripts\kiosk-agent-install.js --server-url http://SERVER-IP:3000 --kiosk-exe "C:\Program Files\CBT Student Kiosk\CBT Student Kiosk.exe"
   ```
4. The script creates `%APPDATA%\cbt-agent\config.json`, a device ID, registers the device, stores the device token, and creates the `CBT Kiosk Agent` logon scheduled task.
5. The agent starts automatically at user logon. It does **not** launch the student kiosk until a teacher starts an examination.

## 7. Starting and stopping examinations

- Staff Portal → Exams: create, publish, and release an exam.
- Create and lock a seating plan assigning students to approved devices.
- Start the examination: the server sends `kiosk:start` to each device agent, which launches the kiosk with an assignment token.
- Stop the examination: finalizes attempts, stops kiosks, marks sessions stopped.
- Updates are blocked while an examination is in progress.

## 8. Backup and restore

- Backup: Staff Portal → Backup or `POST /api/admin/backup`. Files are stored in `CBT_DATA_DIR\backups`.
- Download: `GET /api/admin/backups/:filename/download`.
- Restore: `POST /api/admin/restore` (stages `cbt.db.restore-pending`), then restart the server.
- Manual backup: stop the server, copy `CBT_DATA_DIR\cbt.db` (and WAL files if present).
- Keep at least one known-good backup off the server machine.

## 9. Troubleshooting

- Server not reachable: check `node deployment\scripts\cbt-server-service.js status`, firewall, and `CBT_DATA_DIR`.
- Database errors: run `GET /api/health` and inspect integrity status.
- Device offline: verify agent log `%APPDATA%\cbt-agent\agent.log`, server URL, and approval status.
- Kiosk will not launch: verify `kioskExe` path in config and that the executable exists.
- Restore not applied: ensure the server was restarted after restore.
- Duplicate agent instances: the agent uses a lock file; remove a stale `%APPDATA%\cbt-agent\agent.lock` only if no agent process is running.

## Notes

- The student kiosk must not be configured to auto-start with Windows; launch is on-demand via the agent.
- Never delete `CBT_DATA_DIR`, backups, certificates, uploads, or `.env` during updates.