# CBT Examination System — Deployment Guide

## Requirements

- Windows PC for the server (recommended)
- Node.js 18 or newer
- Network switch/router for the LAN
- Student Windows PCs for the kiosk client

## Server Installation

1. Copy the project folder to the server PC.
2. Install dependencies:

   ```bash
   npm run install:all
   ```

3. Create `backend/.env`:

   ```env
   JWT_SECRET=<at-least-32-character-random-secret>
   CBT_ADMIN_PASSWORD=<at-least-8-character-strong-password>
   CBT_ADMIN_USERNAME=admin
   PORT=3000
   ```

4. Start the server in production mode:

   ```bash
   npm run start
   ```

5. Note the Network IP printed in the console, for example `http://192.168.1.100:3000`.

6. Open `http://localhost:3000/` and log in as admin.

7. Change the admin password from Settings → Profile & Security.

## Student Kiosk Installation

1. Copy `dist-electron-student/CBT Student Kiosk Setup 1.0.0.exe` to each student PC.
2. Run the installer.
3. On first launch, enter the server URL, for example `http://192.168.1.100:3000`.
4. The kiosk opens full-screen at the student login screen.

## Staff Access

- Open a browser on any LAN-connected device.
- Navigate to `http://SERVER-IP:3000/`.
- Log in with admin or teacher credentials.

## Firewall

Allow inbound TCP on the configured port (default 3000) on the server PC. On Windows Defender Firewall, create an inbound rule for Node.js or port 3000.

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `JWT_SECRET` | Yes | Secret used to sign JWT tokens |
| `CBT_ADMIN_PASSWORD` | Yes on first run | Initial admin password, minimum 8 characters |
| `CBT_ADMIN_USERNAME` | No | Initial admin username, defaults to `admin` |
| `PORT` | No | Server port, defaults to 3000 |
| `CBT_DATA_DIR` | No | Override SQLite data directory |
| `OPENAI_API_KEY` | No | Enables online OpenAI question generation |
| `OPENAI_MODEL` | No | OpenAI model name |

## Operational Notes

- The server must be started after every reboot unless configured as a Windows service/Task Scheduler job.
- Keep `backend/data/cbt.db` and `backend/backups` in regular backups.
- Do not expose this system to the public internet.