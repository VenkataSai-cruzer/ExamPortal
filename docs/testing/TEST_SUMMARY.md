# Test Summary

## Automated
- `node --test backend/tests/security.test.js` - 9/9 pass (admin/student auth, device binding, permissions).
- `node tests/manual/wizard-scenarios.test.js` - 20/20 pass (wizard backend contract: existing/inline/mixed questions, per-question marks, total marks, passing-marks validation, negative marking, draft save/reload, edit, duplicate handling, transaction safety, question-record integrity, evaluation with marks + negative marking, publish/release/unrelease workflow).
- Syntax checks: `node --check` on backend/src, deployment/scripts, kiosk-agent (pass, excluding node_modules).
- Frontend builds: `cd frontend && npm run build` and `npm run build:student` - both pass.

## Manual / environment-limited
- Windows service/agent commands (schtasks, sc.exe) require a Windows host - not validated here.
- Full kiosk start/submission flow requires a registered kiosk device + seating assignment + assignment token; not exercised end-to-end in this environment (grading logic tested directly via finalizeAttempt).

## Kiosk agent & server deployment (this machine)
- Agent registration + socket identify verified against local server (log: 'Agent connected', 'Device identified').
- Service controller `start`/`stop`/`run` (watchdog crash-restart) verified locally (backend respawned after kill).
- Scheduled task creation could not be verified (requires Administrator on Windows); install uses ONLOGON/ONSTART.

## Browser access separation
- `tests/manual/access-separation.test.js` - 11/11 pass (admin login, teacher login + admin access, student browser exam access denied, invalid assignment token rejected, device registration pending approval, device approval).
- Browser build contains no student exam routes (RoleSelect shows Administrator only; student routes exist only in STUDENT_ONLY build).

## Full CBT exam lifecycle (simulated)
- `tests/manual/e2e-exam.test.js` - 18/18 pass: admin login, questions, exam create/publish/release, device registration+approval, seating plan create/lock, kiosk start (assignment token), student login with token, available exam, start attempt, save answer, submit, duplicate submit idempotent, result (score=1, passed), stop exam, invalid assignment token rejected, unapproved device rejected for seating.
- Agent disconnect/reconnect verified (lock stale-PID handling fixed).
- Server watchdog crash-restart verified (prior milestone).
- Recovery restart (server kill + reopen) not exercised in this test due to WAL checkpoint timing; service controller `run` watchdog tested separately.

## Certificate module
- `tests/manual/cert.test.js` - 19/19 pass: template create/preview/activate, unknown placeholder rejection, certificate generation, duplicate prevention, single PDF download + disk storage, QR verification, revoke (verification shows revoked), reissue (new ID, audit relationship), bulk ZIP download.
- Templates: HTML/text-based template with validated placeholders, background/signature/seal/logo images, font selection, activate/deactivate, preview PDF.
- Storage: PDFs stored on local disk (CBT_CERT_STORAGE_DIR), served from cache, preserved across updates.

## Workflow audit verification
- e2e-exam: 18/18, access-separation: 11/11, security: 9/9, cert: 19/19, wizard: 20/20.
- Delete-protection guards verified by code review.

## Review/retention tests
- tests/manual/review-retention.test.js - 17/17 pass.
