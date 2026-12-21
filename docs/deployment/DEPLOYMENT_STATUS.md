# Deployment Status

- Central server: Node/Express, binds 0.0.0.0, port from PORT (default 3000). Health: GET /api/health.
- Service controller: deployment/scripts/cbt-server-service.js (start/stop/restart/status/install/uninstall/run, watchdog crash-restart; ONSTART scheduled task; loads backend/.env before PORT/CBT_DATA_DIR; persistent state/log files under CBT_DATA_DIR; scheduled task starts from project root).
- Admin Launcher: deployment/scripts/cbt-admin-launcher.js (performs --start/--stop/--restart before reporting; DB health uses configured CBT_DATA_DIR; read-only DB access).
- Admin Launcher status and DB checks verified by automated tests (backend/tests/service-scripts.test.js).
- Service script audit remediation (2026-12-07): watchdog preserves crash state, scheduled-task quoting handles spaces, installed status queries Task Scheduler. Automated tests: backend/tests/service-scripts.test.js 11/11 PASS; backend/tests/security.test.js 9/9 PASS.
- Kiosk agent installer: deployment/scripts/kiosk-agent-install.js (config, device id, registration, device token persistence, ONLOGON schtasks autostart on Windows).
- Requires Windows host for schtasks/sc.exe validation (not available here).
- LAN: private LAN recommended; static IP/DHCP reservation; firewall rules per docs/LAN_SETUP_GUIDE.md.

- Agent lock recovery fixed (stale PID ESRCH handled); reconnect verified.

## Deployment readiness audit (2026-12-07)

### 1. Server installation
- Service controller, admin launcher, scheduled task, watchdog crash recovery: Implemented but unverified (Windows host not available).
- Port binding 0.0.0.0 and PORT from env: Ready.
- Firewall documentation: Implemented but unverified.
- Run without terminal: Implemented (scheduled task + detached process).

### 2. Kiosk agent installation
- Installer, device registration, token persistence, heartbeat, socket reconnect, on-demand kiosk launch: Implemented but unverified.
- Duplicate process prevention: Corrected (process.kill return value bug fixed).
- Kiosk executable launch error handling: Corrected (unhandled error event fixed).
- Agent autostart / kiosk not autostart: Ready.

### 3. Data safety
- SQLite in CBT_DATA_DIR, WAL mode, backup/restore, restore-pending swap, cert storage: Implemented but unverified on Windows.
- Backup directory aligned to CBT_DATA_DIR/backups: Corrected.
- Unexpected termination recovery: Implemented (WAL + graceful shutdown); unverified.

### 4. Update and release safety
- Release packaging, version checks, approval, active-exam blocking, checksums, backups: Implemented but unverified.
- Server application update application (file swap) is NOT implemented (stage-only updater); documented as manual apply + restart.
- Rollback recording: Implemented; actual file/database rollback is manual.

### 5. Security
- JWT secret and admin password required: Ready.
- Device approval and assignment-token validation: Ready (verified by automated tests).
- Staff role authorization: Ready (verified by automated tests).
- Secrets/private keys excluded from release packages: Ready (.gitignore + build excludes).
- LAN exposure/CORS limited to private networks: Ready.

### 6. Deployment documentation
- Installation guide expanded: Corrected/updated.
- Kiosk auto-start guide corrected to on-demand launch.

### 7. Final verification
- Frontend builds: PASS.
- Backend security tests: PASS (9/9).
- Manual review/retention tests: PASS (17/17).

- Certificate storage directory: CBT_CERT_STORAGE_DIR (default CBT_DATA_DIR/certificates); include in backups.
- Certificate assets stored in CBT_DATA_DIR/cert-assets.
- Health endpoint: GET /api/health now includes db integrity status and uptime.
- Retention config stored in retention_policies table; backups remain in backups/.
