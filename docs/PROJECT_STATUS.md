# College CBT Examination System - Project Status

Last updated: 2026-12-29 (v2.0.0-beta.10; lab proof and Supabase items remain open)

## Summary
Centralized, LAN-based Computer-Based Testing system. Admin web portal + Electron kiosk student app + Node/Express backend + SQLite. Milestones 1-17 in progress.

## Completed / Partial
- Backend APIs (auth, exams, questions, students, results, kiosk device control, seating, sessions) - working.
- Exam schema extended: exams.description, exams.negative_marking, exam_questions.marks.
- Integrated exam creation wizard (frontend/src/pages/admin/ExamCreationWizard.tsx) - 4 steps; saves draft via POST /exams with question_ids + question_marks.
- Browser Student Portal removed; student experience exists only in Electron kiosk. Backend exam-session APIs require device binding + approval; assignment-token validation enforced.
- Kiosk agent (kiosk-agent/agent.js) repaired: registration, identify with token, heartbeat Bearer, offline command recovery.
- Central server service controller (deployment/scripts/cbt-server-service.js) with foreground `run` mode + watchdog crash restart; Admin Launcher (deployment/scripts/cbt-admin-launcher.js).
- Kiosk agent installer (deployment/scripts/kiosk-agent-install.js) (ONLOGON autostart).
- Device command ack status mapping + pending command re-delivery on re-identify (backend/src/server.js).

## Pending
- Windows host validation of service/agent commands (needs a real Windows machine).
- Manual end-to-end exam flow check in the lab (Milestone 6).
- Rotate dev release key before production; confirm no secrets in git history before publishing.
- Product-audit open items: signed installers (Authenticode + pinned update key), independent security audit/pen test, Windows Assigned Access deployment, backup-restore drill, structured logging/status page, setup wizard, extra-time accommodations in kiosk, WCAG audit, screenshots/video in README, i18n.
- Frontend production builds re-run and pass (`npm run build`, `npm run build:student`, student bundle check).
- Load test: `STUDENTS=120 node scripts/lab-simulation.js` passed against a local HTTPS server (20.6 s, p50 123 ms, p95 212 ms). Re-run on lab hardware.
- Item analysis now includes a discrimination index and a Results page tab.

## Known limitations
- No adaptive questioning, no real-time violation alerts, no projector mode, no AI webcam surveillance (by design).
- Backend/.env and release private key (backend/config/release-keys/cbt-dev-2026.pem) must be excluded from version control.

- Full exam lifecycle verified end-to-end in simulation (18/18): creation, publish, release, seating, assignment token, device binding, attempt, answer persistence, submit, scoring, duplicate submit safety, stop.

- Certificate module enhanced: template engine (validated placeholders), local PDF storage, asset support (logo/signature/seal/background/font), template CRUD/preview/activate, verify/revoke/reissue audit relationships, bulk ZIP download.

## Workflow audit (Milestone: Complete College Examination Workflow)
- Delete protections added: questions used in exams, exams with attempts, students with attempts now return 409 instead of cascading delete.
- Health endpoint now reports DB integrity status and uptime.
- Verified workflows: academic management, question management, exam management, exam-day admin, evaluation/results, certificates, system administration.

## Exam review and data governance
- Admin/teacher read-only attempt review endpoint: /api/results/attempt/:id/review (role-gated correct answers, marks, negative marking, audit log).
- Student detailed result review endpoint: /api/exam-session/attempt/:id/review (ownership + publication enforced).
- Retention: preview endpoint, policy config, dry-run purge plan, active-exam protection. No permanent purge.

## Frontend integration (review & retention)
- Admin Results page: per-attempt Review modal (role-gated correct answers, marks, negative marking).
- Admin Retention page: policy config, preview, dry-run plan.
- Student dashboard/kiosk: View Detailed Review action + ResultReview page.
- Kiosk uses authenticated exam-session review API.
