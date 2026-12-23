# Proctify lab flow audit (NPTEL-style) — 2026-12-23

## The one flow
1. **Admin setup (once):** college/sections/subjects, faculty logins, approve student PCs (Student PCs page).
2. **Faculty:** Students + Questions ready → Exams → Create Exam (draft).
3. **Publish & open kiosks** — single go-live button. Auto-assigns section students to approved online PCs in order (or uses locked fixed seating). Result dialog lists every PC: sent / offline / not approved / unseated, with reason.
4. **Student:** assigned PC opens locked kiosk automatically → login (registration + password) → write → submit. Browser direct entry shows waiting screen, retries every 5s.
5. **Faculty:** Live Monitor during exam → End & close kiosks → Results → publish results/certificates.

## Root causes found in Windows test
- Old agent token from previous DB: server silently ignored unknown device; heartbeat 401 ignored. PC never appeared.
- Agent launched only installed `C:\Program Files\CBT Student Kiosk\...exe`; dev checkout has no exe, launch failed invisibly.
- Publish toast said "opened" when command merely sent; no per-PC reasons; students beyond PC count silently unseated.
- Seating page listed only published exams, but seating must be set before Publish; manual mode default; no select-all.
- Student page dead-ended "Cannot Start Exam" with no retry/instructions.
- Duplicate actions: Publish + Start Exam/Release (Publish already releases), Resume Plan, Published/Hidden/Released labels.

## Fixed in this patch
- Server emits `device:identify-failed`; agent clears stale token, re-registers (new identity if needed), heartbeat 401/403 same recovery. Teacher approves PC once.
- Agent dev fallback: installed exe → `electron-student` Electron binary → npm dev (CBT_KIOSK_DEV=1); clear log + failed ack if none. Server URL passed to kiosk (CBT_SERVER_URL).
- Publish result dialog with per-student/PC status + reasons + unseated; auto-assign in admission/hostname order, active students only.
- Seating: draft+published exams, Step 1–5 labels, automatic default, Select all/online, optional-flow subtitle.
- Student waiting screen auto-retry + teacher steps; stale token cleared.
- Exams: removed Start Exam/Released duplicate; Draft/Live; Publish & open kiosks / End & close kiosks; Live Monitor button when live. Sidebar: Student PCs, Seating (optional). Removed Resume Plan button.

## Remaining honest gaps (priority)
1. Windows real test: agent dev launch + Electron lockdown (Alt+Tab/Win key OS limits) — needs user's laptop.
2. Kiosk "sent" vs actually opened: agent ack exists in DB; faculty UI does not yet live-refresh ack state in publish dialog.
3. One-exam-at-a-time hard guard on Publish — not yet enforced.
4. Installers/auto-update release — website downloads empty until first GitHub Release.
5. Lab cameras/Frigate + real seat-count load — unvalidated in lab.
