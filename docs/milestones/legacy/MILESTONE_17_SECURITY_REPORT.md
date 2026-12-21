# Milestone 17 — Critical Security Remediation and Requirements Audit

## Summary
Implemented lab-only examination enforcement centered on approved devices and assignment tokens. Hardened device registration, seating validation, and all exam-session APIs. Added automated security/integration tests.

## Changed files
- backend/src/db/schema.sql
- backend/src/db/db.js
- backend/src/routes/auth.js
- backend/src/routes/examSession.js
- backend/src/routes/kioskDevice.js
- backend/src/routes/kiosks.js
- backend/src/routes/seating.js
- backend/package.json
- backend/tests/security.test.js
- kiosks start response includes assignmentToken (admin-only)

## Fixed vulnerabilities
- Public device registration no longer auto-authorizes; approval required.
- Credential replacement via existing device_id blocked unless current device token presented.
- Seating validates active students and approved/active devices; random shuffle corrected.
- Locked plans cannot be regenerated; reassignment audited and invalidates old bindings.
- Student login binds assignment token to device/exam/session with signature, expiry, DB state checks.
- All exam-session APIs (available, start, answer, heartbeat, submit) recheck device binding and device approval.
- Personal browser login without assignment token cannot access exams.
- Direct/unauthorized answer/submit attempts blocked.
- Revoked/reassigned/expired assignment tokens rejected.

## Automated tests
- backend/tests/security.test.js (9 tests) covering unregistered device, personal browser, wrong student, authorized full exam, direct answer/submit, revoked assignment, reassignment, teacher permissions. All pass.

## Verification
- Backend tests: `cd backend && npm test` -> 9 pass, 0 fail.
- Backend syntax checks passed.
- Frontend build passed.

## Remaining limitations
- Expired-token and replayed-token scenarios are covered indirectly via session status/expiry checks; no dedicated clock manipulation test.
- Physical multi-device Windows validation and Electron installer build not performed in this environment.
- Private release hosting integration not exercised.
EOF