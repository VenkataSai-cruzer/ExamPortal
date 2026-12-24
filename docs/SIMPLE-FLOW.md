# Proctify — simple flow (source of truth)

Every useful feature stays. Daily screens show one flow; everything
else lives under Advanced or a context link. Faculty never edit env
files, copy keys, run scripts, or install Docker/Python by hand.

## Faculty (anywhere, Faculty Portal)
1. Prepare once: Classes, Subjects, Students, Questions
   (type, or import CSV/Excel/PDF → editable preview → save).
2. Exams → create exam (class, subject, duration, questions,
   seating Normal roll order / Toast random).
3. Publish → **Publish to lab** (one click).
   One-time only: Labs → Create pairing code.

## Lab (Teacher app)
1. One-time: install Teacher + Student Kiosk, approve PCs in
   Laboratory (PC-001, row/seat, spares), pair with 6-digit code in
   **Receive Exam**. Optional CCTV: save camera → Start detection
   (first start sets up automatically).
2. **Receive Exam** → Receive exam & do seating → check preview.
3. **Start Kiosk** → students verify identity in lobby.
4. **Start Exam** → offline, locked, autosave. Live Monitor for
   pause / warn / +time / reassign to spare / CCTV alerts.
5. **End Exam** → Results PDF/Excel, Certificates →
   **Send results to faculty**.

## Student (lab kiosk only)
Sit at assigned PC → verify identity → write → submit.
No online student mode. No phone/QR attendance. No lab slot calendar.

## Where advanced things live (kept, not daily clutter)
- Teacher sidebar: Home, Receive Exam, Exams, Live Monitor, Results,
  Students, Questions, Laboratory, Settings.
- Certificates/Reports from Results; Seating from Exams;
  CCTV/Lab Companion from Laboratory/Live; re-pair + exam-file
  import under Receive Exam → Advanced; Frigate/Docker and mock
  alerts under CCTV → Advanced; Ctrl+K reaches everything.
- Faculty Portal: Home, Classes, Subjects, Students, Questions,
  Exams, Publish, Labs, Results. Exam-file download under
  Publish → Advanced (no-internet lab fallback).

## Automatic setup rules
- Installers bundle everything; first run creates config/secrets.
- Pairing is a 6-digit code; package key is automatic, never shown.
- CCTV detection setup is automatic on first Start.
- Updates are automatic/idle-safe; index.html is never cached and
  /api/health reports the exact frontend build, so a stale UI after
  an update cannot silently keep old code (exports root cause).
- Developer scripts (final-batch etc.) are for development only,
  never a faculty step.
