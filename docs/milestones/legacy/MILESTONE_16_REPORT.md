# Milestone 16 — Centralized Release & Update Management

## Summary
Implemented release-management foundation: DB schema, backend APIs, staff System Updates page, developer build/verify/publish scripts, private-hosting check (configurable), staged server update with backup, device update jobs/reporting, and documentation.

## Changes
- Backend: `backend/src/routes/releases.js` (new); `kioskDevice.js` pending/report endpoints; schema tables; server.js registration.
- Frontend: `frontend/src/pages/admin/SystemUpdates.tsx`; App.tsx/AdminLayout.tsx wiring.
- Scripts: `scripts/release-build.js`, `release-verify.js`, `release-publish.js`; root package.json scripts.
- Docs: `RELEASE_PUBLISHING_GUIDE.md`, `STAFF_UPDATE_GUIDE.md`, `RELEASE_SERVER_CONFIGURATION.md`, `UPDATE_RECOVERY_AND_ROLLBACK.md`.

## Verification
- Backend syntax checks passed.
- Server startup with new schema succeeded.
- Frontend build passed.

## Not tested
- Actual private hosting (GitHub Releases) integration, download, signature verification, staged install completion, device update end-to-end, rollback execution. These require credentials/environment not available here.
EOF