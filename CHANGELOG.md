# Changelog

All notable changes to ExamPortal are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com); versions
follow [Semantic Versioning](https://semver.org).

### Fixed (Phase A)
- Faculty subject scoping now covers results, reports, certificates,
  seating and kiosk start/stop (assigned teachers only see own subjects).
- Missing UIs wired: item analysis + answer-key regrade, certificate
  templates, audit-chain verification, attendance report, student
  force-logout, seating regenerate/reassign/resume.
- First-run setup wizard on the dashboard.

## [Unreleased]

### Added
- **Pause/Resume exam** (PDF spec): Pause/Resume buttons on Exams and
  Live Monitor for a live exam. Pausing freezes every student's timer
  and locks answers/submit server-side; students see a paused screen.
  Resume extends each in-progress attempt's expiry (and device-session
  expiry) by exactly the paused duration. Idempotent, audit-logged,
  broadcast over Socket.IO with heartbeat fallback.
- **Descriptive questions + manual marking** (PDF spec):
  `question_type` (`mcq`/`descriptive`) with an optional teacher-only
  model answer. Students write a text answer (autosaved, 20k chars).
  Attempts with unmarked descriptive answers are `marking_status =
  'pending'` — provisional score, Publish Results and certificate
  generation blocked until marked. Teachers mark in Results → Mark
  (marks + feedback, faculty-scoped, audit-logged); final
  score/percentage/pass recompute through the shared scoring routine.
  Adaptive exams remain MCQ-only.
- Results: **Item Analysis** tab with per-question facility, option spread,
  difficulty flags and a point-biserial **discrimination index**
  (`GET /api/results/exam/:id/item-analysis` now returns
  `discrimination` and `discrimination_label`).
- Seating: delete a draft seating plan (audited); locked plans are kept
  as exam history and reject deletion with a clear error.
- Sample import templates are served at `/samples/…` so the Settings
  wizard's "Download template" link works.
- **Release-time exam snapshots** (`exam_snapshots` table,
  `utils/examSnapshot.js`). Every exam now freezes its full question
  set (text, options, correct key, marks, difficulty) the moment it is
  published. Attempts store `snapshot_id` and are served and scored
  exclusively from that frozen copy — later edits to the question bank
  or exam config cannot change a running or finished attempt.
  Legacy attempts (no `snapshot_id`) keep their existing live-table
  scoring path byte-for-byte. Regrade and item-analysis also use
  snapshot facts where available.
- Shared `scoreAttempt` util consolidates scoring logic used by both
  finalization and regrade so both always agree.
- **Publish checklist dialog** replaces the prose confirm message for
  the Publish action. Five checks shown with pass/warn/fail icons:
  question pool size, student count, seating mode, approved kiosks,
  and online kiosks. The Publish button is disabled when the pool is
  too small.
- **Kiosk accessibility pass**: skip-to-content link, `role="main"`
  question panel, timer with `role="timer"` and `aria-live`, answer
  options with `aria-pressed` and descriptive `aria-label`, flag
  button with `aria-pressed`, `<fieldset>`/`<legend>` grouping,
  question-navigator `<aside>` with `aria-label`, keyboard arrow-key
  navigation between questions, decorative SVGs marked `aria-hidden`.
- Live Monitoring with projector mode: per-student progress, flags,
  disconnect detection, live event feed.
- Optional TLS (HTTPS) on the LAN with a certificate generation script.
- LAN auto-discovery: student PCs find the exam server without typing an IP.
- Adaptive difficulty exams (easy → medium → hard, weighted scoring).
- Ed25519-signed certificates with signature verification and a published
  public key for offline checks.
- Frigate AI CCTV integration for 2 lab cameras (person / cell phone
  detection into Live Monitoring), with deployment bundle.
- Demo seed script (`scripts/seed-demo.js`), error boundary, 404 page.

### Fixed
- Student login rate limit now keys kiosk (token-only) logins by a token
  digest, so a whole lab behind one IP address is not blocked.
- `scripts/lab-simulation.js` now uses the kiosk-only login flow
  (assignment token, no password). Simulated 120 seats against a local
  HTTPS server: all checks passed, 120/120 submitted, 731 requests,
  p50 123 ms, p95 212 ms, max 2052 ms, 20.6 s total.
- Forced password change blocks all student APIs server-side again
  (regression from the kiosk-only login rework); only change-password,
  logout and profile endpoints stay reachable until it is done.
- Tests: student suites mint temp passwords through the admin
  reset-password endpoint, matching the kiosk-only account flow.
- Admin CSS: invalid `bg-white/8` utility broke the Tailwind build.
- Settings: removed the duplicate quick-add class row (the class wizard
  is the single flow) and moved that wizard onto the shared Modal.
- Toasts announce themselves to screen readers (status/alert roles).
- Student kiosk build no longer silently produces the admin bundle.
- Teacher accounts are no longer effectively admin accounts.
- Backup download path traversal; database restore validation.
- Forced first-login password change is enforced server-side.
- Results default to hidden until the teacher publishes them.
- Kiosk agent no longer exits before registration and relaunches a
  crashed kiosk during an exam.

### Changed
- Node 22+ pinned; full test suite runs in CI on every push.
- UI no longer loads external fonts — it works fully offline.

## [1.0.0]

- Initial offline LAN examination system: admin/teacher/student roles,
  locked Electron student kiosk with device binding and seating plans,
  server-side scoring, offline answer queue, question bank with import
  and generation, results/reports, certificates with QR verification,
  CCTV camera management, kiosk fleet updates and rollback.
