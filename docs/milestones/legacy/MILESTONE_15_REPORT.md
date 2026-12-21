# Milestone 15 — Centralized LAN Deployment & Automatic Kiosk Management

## Summary
Reworked Milestone 15 to on-demand kiosk management per revised spec: kiosk does NOT auto-start with Windows; a Background Agent launches/closes it on teacher command. Added seating plans (normal/random), student-to-device binding, teacher stop with finalization, recovery, and Windows 11 Home guides.

## Changes
### Backend
- `backend/src/db/schema.sql`: added `seating_plans`, `seating_assignments`, `device_sessions`, `device_commands` (plus earlier kiosk tables).
- `backend/src/db/db.js`: migrations for agent/kiosk version columns.
- `backend/src/routes/seating.js` (new): plan create/preview/regenerate/lock/reassign (normal & random, server-side shuffle).
- `backend/src/routes/kiosks.js`: `POST /start` (creates sessions, sends START_KIOSK via Socket.IO), `POST /stop` (finalizes attempts, broadcasts STOP_EXAM), ack endpoint.
- `backend/src/routes/auth.js`: student login accepts optional `assignmentToken` for device binding enforcement.
- `backend/src/server.js`: Socket.IO `device:identify` (device rooms), `device:ack`; registered seating route.

### Frontend
- Existing Kiosks page retained; seating/start/stop to be driven via these APIs.

### Electron
- `electron-student/main.js`: removed Windows auto-start; accepts `--assignment-token` and passes to student app URL.
- `electron-student/unavailable.html`: connection screen.

### Agent
- `kiosk-agent/agent.js` + `package.json`: background agent (register, heartbeat, Socket.IO commands, launch/close kiosk, watchdog).

### Docs
- `WINDOWS_11_HOME_KIOSK_GUIDE.md`, `KIOSK_AGENT_INSTALLATION_GUIDE.md`, `DEVICE_AND_SEATING_GUIDE.md`, plus earlier guides.

## Verification
- Backend syntax checks passed for all changed files.
- Server startup with new schema succeeded (first-run init, health).
- Frontend build previously passed; not re-run after this incremental change (no frontend code changed in this pass).

## Not tested
- Physical Windows 11 Home multi-device tests, agent install, on-demand launch/stop, recovery, seating end-to-end.
- Socket.IO device command flow not exercised with a real agent.

## Windows 11 Home limitations
- No Assigned Access/Shell Launcher on Home; full OS lockdown not guaranteed; in-app restrictions only. See guide.
EOF