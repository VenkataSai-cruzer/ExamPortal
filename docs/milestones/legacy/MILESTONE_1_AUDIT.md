# Milestone 1 — Source Audit and Implementation Plan

Scope: the College CBT Examination System in this directory (backend Node/Express, SQLite via
better-sqlite3, Socket.IO, React frontend, Electron kiosk student app, kiosk-agent Node client).
This document is the Milestone 1 deliverable: a source audit of the current implementation plus
the planned milestone order. Nothing has been changed yet.

## 1. Source inventory (as found)

```
backend/src/server.js            Express + Socket.IO bootstrap; serves frontend/dist and
                                 frontend/dist-student at /student-app; binds 0.0.0.0; graceful
                                 shutdown; periodic finalize of expired attempts.
backend/src/db/db.js             better-sqlite3; schema exec; migrations (addColumnIfMissing /
                                 dropColumnIfPresent for adaptive columns removal etc.).
backend/src/db/schema.sql       full schema (admin, academic_sessions, classes, subjects,
                                 students, questions, exams, exam_questions, exam_attempts,
                                 attempt_answers, cctv_cameras, certificates, activity_log,
                                 client_sessions, kiosk_devices, kiosk_releases, kiosk_update_results,
                                 deployments, seating_plans, seating_assignments, device_sessions,
                                 device_commands, releases, release_components, release_packages,
                                 server_update_history, device_update_jobs, device_update_reports,
                                 update_approvals).
backend/src/middleware/auth.js   requireAdmin/requireSuperAdmin/requireStudent JWT checks;
                                 single active login per student.
backend/src/middleware/rateLimit.js  express-rate-limit on login routes.
backend/src/routes/*            auth, students, staff, admin, questions, exams, examSession,
                                 results, reports, certificates, verify, generation (cloze/openai/pdf),
                                 cctv, meta, seating, kiosks (device control, kiosk start/stop,
                                 deployments), kioskDevice (device register/heartbeat/updates),
                                 releases (GitHub release management).
backend/src/utils/*            activityLog, sanitize, clientTracker, finalizeAttempt,
                                 network (local IPs), certificatePdf, clozeGenerator, cctvCrypto.
backend/tests/security.test.js   security test suite (node test runner? inspect before running).
electron-student/              Electron main process: kiosk window, setup window, device register/
                                 heartbeat, assignment-token arg, renderer lockout, no auto start.
kiosk-agent/agent.js           Socket.IO client: config, device id persistence, register via REST,
                                 device:identify, kiosk:start/kiosk:stop handlers, heartbeat.
frontend/src/                  Admin React app (RoleSelect, AdminLogin, AdminLayout, admin pages,
                                 student pages kept for the Electron-only student build).
frontend/vite.config.ts        mode "student" -> builds frontend/dist-student with base
                                 /student-app/ and VITE_STUDENT_ONLY=true.
kiosk-agent/package.json, electron-student/package.json, scripts/* (release build/publish/sign/verify,
                                 server-updater), load-test.js, security-test.js, duplicate-submit-test.js.
dist-electron-student/         previous Electron build output (not source).
```

## 2. Audit findings (by work area)

### 2.1 Deployment architecture (Part 1.1)
- server.js already binds `server.listen(PORT, '0.0.0.0')` and uses `process.env.PORT || 3000`;
  there is no configurable-host/IP handling beyond that. No Windows service wrapper exists yet.

### 2.2 Automatic server startup / Admin launcher (1.2–1.3)
- No service installation scripts, no `sc.exe` usage, no service control, no launcher.
- Existing graceful shutdown (SIGTERM/SIGINT) is present; service wrapper must use it.

### 2.4 LAN access (1.4)
- `/api/health` returns localIPs/primaryIP/port. CORS allows localhost and private LAN ranges.
- Firewall/static IP/DHCP docs exist as *.md guides (CENTRAL_SERVER_SETUP.md, LAN_SETUP_GUIDE.md)
  but are not automated; server IP is not configurable in code.

### 2. Kiosk agent audit (Part 2)
Confirmed issues in `kiosk-agent/agent.js`:
- `deviceToken` is `null` when `device:identify` is emitted (register is async; token set later).
  The backend `device:identify` handler hashes the token and looks it up; a null token can never
  identify the socket, so the agent never joins the device room and never receives `kiosk:start`.
- Device token is persisted to `device-token.txt` only after registration; on restart the agent
  never loads it before the first `device:identify` (it emits identify with `token: undefined`).
- `register()` posts to `/api/kiosk/register` (matches backend route) but ignores non-OK
  responses; already-registered devices (409/403) are not handled by loading the stored token.
- Heartbeat uses `Bearer` token (correct) but only after token is known; no reconnect/retry logic.
- `handleStart` spawns the kiosk with `--assignment-token=...`; duplicate start is guarded by
  `kioskProcess` check but the spawn uses `stdio: 'ignore'` and a detached process; stop uses
  `taskkill /IM` (kills any instance by name) and does not terminate the exact pid.
- No autostart of the agent after Windows restart (no scheduled task).

Electron kiosk (`electron-student/main.js`) already: does not auto-start with Windows
(comment says launch is on-demand), loads config from userData, registers device, heartbeats,
accepts `--assignment-token=`, restricts navigation to the server origin and `/student-app`.

### 2.5 Exam creation workflow (Part 3)
- Backend `exams.js` supports create (auto pool from subject/class, or explicit `question_ids`),
  edit, publish (validates pool size >= num_questions), release, unpublish, results publish.
- Frontend `frontend/src/pages/admin/Exams.tsx` has a simple modal form: title, subject, class,
  date/time, duration, num_questions, pass percent, shuffles, instructions, results visibility.
  It does NOT provide: integrated wizard (basic details / config / questions / review / draft /
  publish), description, negative marking, per-question marks, total-marks display, question
  count/marks validation while building.

### 2.6 Student Portal removal (Part 4)
- `frontend/src/App.tsx` browser branch still registers `/student/login`, `/student/change-password`
  and `RequireStudent` routes (`/student/dashboard`, `/student/exam/:examId`).
- `RoleSelect.tsx` shows an "Student" entry card linking to `/student/login`.
- `frontend/src/api/client.ts` redirects 401s on student routes to `/student/login` even in the
  browser build.
- Electron-only student experience is served from `frontend/dist-student` at `/student-app`
  (built with `VITE_STUDENT_ONLY=true`) and must be preserved.

### 2.7 Exam lifecycle / centralized ops (Part 5/6/7)
Present: exam publish/release/unrelease, attempt start/resume/submit/heartbeat/answer autosave,
server-side expiry finalization (`finalizeExpiredAttempts`), seat plans (draft/lock/reassign/
regenerate), device sessions + assignment tokens (JWT), device commands (kiosk:start/kiosk:stop
with ack), device approval (`kiosk_devices.approved`), duplicate submission prevention via
UNIQUE(exam_id, student_id) and status checks, rate limiting on login, password hashing
(bcryptjs), backup/restore endpoints, release management (check/approve/install/rollback),
certificate generate/reissue/revoke/verify.
Missing/incorrect: no Windows service, no admin launcher, kiosk-agent race fixes (above),
no integrated exam creation wizard, browser student portal not removed.

### 2.8 Security (Part 7)
- JWT_SECRET required >= 32 chars; admin seeded only on new DB with CBT_ADMIN_PASSWORD required.
- Device tokens stored hashed (sha256) in `kiosk_devices.device_token`.
- Assignment tokens stored hashed in `device_sessions.assignment_token`.
- Existing: rate limiters on admin/student login; sanitize util on text inputs; activity log.

## 3. Implementation plan (milestone order)

1. **M1 (this)** — audit + plan (done).
2. **M2 — kiosk agent**: rewrite `kiosk-agent/agent.js` connection sequence
   (load persisted token -> register if needed -> identify with token -> heartbeat with auth),
   fix kiosk:start/stop handling (assignment token forwarding, duplicate prevention, exact
   process kill, ack), add install script (`scripts/kiosk-agent-install.js`) that writes
   config, generates device id, registers device, and installs a Windows scheduled task for
   autostart (agent runs in background; kiosk is NOT auto-launched).
3. **M3 — Windows service**: add `scripts/cbt-server-service.js` (sc.exe-based install/uninstall/
   restart/status/restart-on-crash via service recovery options; runs
   `node backend/src/server.js` from the project dir, waits for DB/config readiness) and
   `scripts/cbt-admin-launcher.js` (desktop/CLI launcher talking to the service and the
   health API: status, start/stop/restart, open Staff Portal, server IP/port, DB health,
   device count, active exam, recent logs; no secrets). Document firewall rules, private LAN,
   static IP/DHCP reservation, diagnostics in `CENTRAL_SERVER_SETUP.md`/`LAN_SETUP_GUIDE.md`.
4. **M4 — integrated exam creation wizard**: extend exam form in `frontend/src/pages/admin/Exams.tsx`
   into a multi-step wizard: basic details (title, subject, class, session, description),
   configuration (duration, total marks, passing marks, negative marking, instructions,
   scheduling), questions (select from reusable question bank, create new inline, add/remove,
   per-question marks, count/marks validation, total marks display), review, then save draft /
   publish. Add minimal schema support (exams.description, exams.negative_marking,
   exam_questions.marks) via db.js migrations only if needed by the wizard.
5. **M5 — remove browser Student Portal**: remove Student card from `RoleSelect.tsx`; remove
   student routes from the browser branch of `App.tsx`; restrict the student 401 redirect in
   `frontend/src/api/client.ts` to the Electron-only `/student-app` context.
6. **M6–M8 — workflow audit and corrections** (as found, prioritized by Part 5–7 requirements).
7. **M9/M10 — GitHub prep**: .gitignore review, remove .env/secrets, keep .env.example,
   deployment docs.

## 4. Verification approach

- Node syntax checks (`node --check`) on all edited JS files.
- Backend/frontend builds: `cd frontend && npm run build` (and `npm run build:student`).
- Backend test: `node backend/tests/security.test.js` (inspect runner first).
- Source-level assertions for kiosk agent registration order and service scripts (no Windows
  host available for `sc.exe`; Windows-specific commands are documented and structured for
  manual verification).
