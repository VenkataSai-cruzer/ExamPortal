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
Labs are homogeneous — Windows teacher + Windows students, or Linux
teacher + Linux students. Same flow and same exam package in either.
Windows Lab installs the two `.exe` files; Linux Lab installs the two
`.deb` files (double-click, no terminal; AppImage is Advanced only).
1. One-time: install Teacher + Student Kiosk, approve PCs in
   Laboratory (PC-001, row/seat, spares), pair with 6-digit code in
   **Receive Exam**. Optional CCTV: save camera → Start detection
   (first start sets up automatically).
2. **Receive Exam** → Receive exam & do seating → check preview.
   (Local exam instead: Exams → Create exam.)
3. **Start Kiosk** → seating prepared automatically in the same
   click (Normal roll order, or locked Toast plan; no separate
   Publish Seating step) → students verify identity in lobby.
4. **Start Exam** → offline, locked, autosave. Live Monitor for
   pause / warn / +time / reassign to spare / CCTV alerts.
5. **End Exam** → Results PDF/Excel, Certificates →
   **Send results to faculty**.

## Every feature, one simple flow
| Feature | Simple flow | Advanced (kept) |
|---|---|---|
| Website | Download → Setup 3 steps → Faculty Login | Legal, verify-download checksums |
| Faculty prepare | Classes/Subjects → Import students/questions (preview → save) or Add one | Generate questions, templates |
| Faculty exam | Create → Publish to lab (one click) | Exam file for no-internet lab |
| Lab pairing | 6-digit code once | Re-pair, revoke |
| Lab receive | Receive → preview → Start Kiosk → Start Exam → End → Send results | Exam-file import, all checks |
| Seating | Automatic Normal on Start Kiosk | Toast plan + faculty PDF, regenerate, spares |
| Kiosk/student | Assigned PC → verify identity → write → submit | — |
| Live | Monitor; Pause/Resume, Warn, +Time, Force submit, reassign spare | Projector, Lab Companion, CCTV alerts |
| CCTV | Save camera → Start detection (setup automatic) → Stop | Frigate/Docker, mock alerts, zones |
| Results | PDF / Excel, Certificates, Send to faculty | Question analysis, regrade/fix key, reports, retention |
| Import | File → editable preview → Save | Add/update modes, templates |
| Laboratory | Approve PC → assign PC-001 row/seat (once) | Kiosk updates/history, Wake-on-LAN, health |
| Install/update | Install once; Windows/AppImage updates automatic when idle, Linux .deb updates by installing the new .deb (data kept) | Check now, update history |
| Settings | Profile, Faculty, Classes & Subjects, Backup | 2FA, restore, activity log integrity |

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
- Updates are automatic/idle-safe on Windows/AppImage; Linux .deb
  updates by installing the new .deb (no broken updater loop); index.html is never cached and
  /api/health reports the exact frontend build, so a stale UI after
  an update cannot silently keep old code (exports root cause).
- Developer scripts (final-batch etc.) are for development only,
  never a faculty step.

Lab day: [LAB-HANDOVER.md](LAB-HANDOVER.md) — install, hand over, test, fix loop, database rules.
