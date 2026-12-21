# Centralized Update Guide (Milestone 15)

## Two update channels

### 1. Ordinary backend / frontend updates (no kiosk reinstall)
- Build the frontend (`npm run build:frontend` and `build:frontend:student`).
- Package a release (zip) containing the new backend/frontend files plus a `manifest.json` with version and checksums.
- Use Staff Portal → Kiosks → Deployments → "Record Deployment" (or `POST /api/admin/kiosks/deployments`). The system:
  1. Blocks deployment if any exam attempt is `in_progress`.
  2. Creates a verified database backup.
  3. Records the deployment with backup reference.
- Apply the new application files to the server (manually or via your deployment script), run migrations (automatic on restart), then mark the deployment healthy.
- Kiosks automatically receive the updated student frontend on next load because it is served centrally from `/student-app`.

### 2. Electron shell updates (kiosk reinstall over LAN)
- Build a versioned Windows installer: `npm run kiosk:dist` (output in `dist-electron-student/`).
- Upload it via Staff Portal → Kiosks → Releases → "Upload Release" (or `POST /api/admin/kiosks/releases`).
- Approve the release (sets `is_approved = 1`). Only approved releases are offered to kiosks.
- Kiosks poll `GET /api/kiosk/updates/latest` every 5 minutes and only download when no exam is active (`/api/kiosk/exam-active`).
- The kiosk downloads the installer from the LAN, verifies its SHA-256 checksum, runs it silently, and reports success/failure to `POST /api/kiosk/updates/result`.
- Installed version is reported via heartbeat.

## Safety rules
- Updates are blocked while an examination is running.
- The database is never overwritten by an update; `CBT_DATA_DIR` is preserved.
- Database rollback is never automatic: use the recorded backup reference and the Backup/Restore procedure, then restart.
- Never overwrite the only database backup (each deployment creates a new timestamped backup).
EOF