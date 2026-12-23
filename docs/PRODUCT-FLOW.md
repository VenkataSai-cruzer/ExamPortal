# Proctify — Product Flow (final truth)

Adopted 2026-12-23 from `Proctify_Complete_Workflow_and_Architecture.pdf`
(user's own specification). This document is the flow every screen and
button must follow. If code and this document disagree, fix the code.

## Installers (Phase 2)

Two installers only:

1. **Proctify Teacher** — installed on the server/teacher PC. Starts the
   backend automatically; teachers never run Node, edit a database, or
   type server IP addresses.
2. **Proctify Student Kiosk** — one installer shared to all lab systems
   (e.g. from a shared folder / the website download), installed locally
   on each student PC with its background launcher/agent, so the teacher
   can open kiosk mode centrally.

Phase 1 (this branch) implements the software flow below; packaging the
two installers and the first GitHub Release is Phase 2.

## One-time laboratory setup

In **Laboratory**: every lab PC registers over LAN, faculty approve it,
and it gets a permanent system number (`PC-001`, `PC-002`, …) plus its
physical row/seat in the saved lab layout. Discovery order is never
trusted as desk order. Future exams reuse this layout.

## Examination flow (one button per state)

```text
Draft ──Publish Seating──▶ Seating Published ──Start Kiosk──▶ Kiosk Lobby
      ──Start Exam──▶ Live ──End Exam──▶ Ended
```

1. **Draft** — teacher creates the exam, adds questions and students
   (import or manual), saves as draft.
2. **Seating Plans** — teacher selects the exam and one mode:
   - **Normal**: students in roll-number order assigned to PCs in saved
     physical order (row → seat → system number).
   - **Toast**: random allocation. A faculty seating PDF (student name,
     roll number, assigned system) is generated to announce systems.
   Save, then **Lock Seating**. One student per PC, one PC per student,
   eligible students and approved PCs only; changes are audited.
3. **Publish Seating** (Exams page) — seating is published/locked
   (Normal seating is created automatically if no plan exists).
   Kiosks do **not** open yet.
4. **Start Kiosk** — fullscreen kiosk opens on all assigned systems.
   Each kiosk shows only its own assigned student name, roll number,
   assigned system, exam/subject, date/time, instructions and connected
   status: the waiting lobby. Questions are not released.
5. **Start Exam** — teacher activates the exam; students write in
   fullscreen locked mode, answers autosave to the server, faculty
   monitor live (progress, flags as evidence, warn/extra time/submit).
6. **Completion** — submitted students see a Successfully Completed
   page. **End Exam** finalizes answers centrally, kiosks close and
   return to waiting.
7. **Outputs** — faculty get full results with marks as PDF and Excel
   (roll, name, assigned system, correct/wrong/skipped, %, result),
   item analysis, and signed certificates with QR verification.

## Integrity rules

- Answer keys never reach student devices; scoring is server-side.
- A kiosk only ever displays its own assigned student's information.
- Wrong student at a PC is blocked (device assignment binding).
- Crash/reconnect resumes the same attempt with answers and time.
- Legacy `POST /exams/:id/publish` (publish+release+launch in one call)
  remains for backward compatibility/tests; the UI uses the lifecycle
  above only.

## Exact buttons per state (no duplicates, no missing back action)

| State | Primary | Secondary |
|---|---|---|
| Draft | Publish Seating | Seating, Edit, Delete |
| Seating Published | Start Kiosk | Unpublish Seating (→ Draft) |
| Kiosk Lobby | Start Exam | Stop Kiosk (→ Seating Published, kiosks close) |
| Live | End Exam | Live Monitor |
| Ended | Results | Certificates, Publish/Hide Results |

Stop Kiosk is lobby-only: a Live exam is Ended (answers finalized),
never merely stopped. Unpublish Seating is safe only before kiosks
open and before any attempt exists.

## Testing on the same PC as the teacher panel (dev)

Fullscreen kiosk on the teacher's own PC blocks the admin panel.
For same-PC testing only, start the agent windowed:

```powershell
cd E:\Projects\ExamPortal\kiosk-agent
$env:CBT_AGENT_SERVER_URL = "http://localhost:3000"
$env:CBT_KIOSK_WINDOWED = "1"
npm start
```

The kiosk opens as a normal window; Alt+Tab reaches the admin panel
to click Start Exam / Stop Kiosk. Production lab PCs never set
`CBT_KIOSK_WINDOWED` — fullscreen lockdown is unchanged.

If the agent config points at a deleted kiosk exe path, the agent logs
it clearly and falls back to the dev Electron kiosk instead of ENOENT.

## Automatic seating and spare-system fallback

- Seating has **no manual student/system selection** in UI or API.
  Faculty select exam + **Normal** or **Toast** only. Students are the
  active exam class; systems are approved registered lab PCs.
  - Normal: roll-number order → physical row → seat → system number.
  - Toast: random student allocation across the first physical systems;
    faculty PDF announces name/roll/system.
  - Extra approved online systems remain **spares**.
- A seated system is **flagged** in Live Monitor and Laboratory when it
  is offline/no heartbeat, not approved/active, its kiosk failed to
  open, or the student screen has no signal.
- If a system gets stuck in Lobby or Live, the student comes to faculty.
  Faculty use **Live Monitor → Reassign System**, choose a spare approved
  online system and record a reason. The old kiosk is stopped, its
  assignment is cancelled/quarantined for that exam, the spare opens the
  lobby or resumes the **same attempt with answers and expiry preserved**,
  and the move is audit/exam-event logged. If no spare exists, the UI/API
  say so clearly and tell faculty to connect/approve a spare PC.
- One shared lab runs **one exam in Lobby/Live at a time**; Start Kiosk
  for another exam is blocked with the running exam named.

## Professional flow checklist (status)

| Area | Status | Notes / remaining |
|---|---|---|
| Preflight | Implemented | Questions, active students, approved/online/spare PCs, seated count, layout gaps, lab-busy warning. |
| Normal/Toast seating | Implemented | Automatic only; manual mapping rejected by API; faculty PDF. |
| PC offline/stuck | Implemented | Flagged in Live Monitor + Laboratory; spare reassignment in Lobby/Live; old PC quarantined for exam. |
| Student absent/late | Implemented (visibility) | Live Monitor shows waiting/not-started seated students; late PC reconnect relaunches only if seat still matches. Absent marking/report is not a separate workflow yet. |
| Wrong PC / duplicate login | Implemented | Device-assignment binding, locked-seat check, single active student token, old token cancelled on reassignment. |
| Crash resume | Implemented | Same attempt/answers/expiry resume after reconnect or spare move; server autosave. Real Windows power-cut test still needed in lab. |
| Timer expiry / early submit | Implemented | Server expiry/finalization, early submit success page, End Exam finalizes. |
| Warn / extend / force-submit | Implemented | Reason required, audit + exam event, faculty subject scope enforced. |
| One exam at a time | Implemented | Start Kiosk/legacy publish/release blocked while another exam is Lobby/Live. |
| Results publish/hide | Implemented | Manual/immediate visibility, publish/hide after End. |
| PDF / Excel / certificates | Implemented | Results PDF + real XLSX, seating PDF, signed QR certificates. |
| Backup / restore | Implemented, drill remaining | Backup/restore validation exists; faculty must test restore before exam day. |
| Audit | Implemented | Hash-chained activity log + exam events for controls/reassignment. |
| Faculty subject scoping | Implemented | Exams, seating, live snapshot/controls/reassignment, results scoped by assigned subjects. |
| Duplicate buttons/labels | Cleaned in core flow | One primary button per exam state; seating manual options removed; student waiting instructions use Publish Seating → Start Kiosk. |
| Pause/resume exam | Implemented | Teacher Pause (Exams / Live Monitor) freezes every timer and locks answers; student sees a paused screen. Resume extends each in-progress expiry (and device binding) by exactly the paused duration. Audit-logged (`EXAM_PAUSED`/`EXAM_RESUMED`). New attempts cannot start during a pause; teacher End/force-submit still work. |
| Descriptive/manual marking | Implemented | `question_type='descriptive'` with optional teacher-only model answer; students write text (autosaved). Submitted attempts with unmarked descriptive answers are `marking_status='pending'`: scores provisional, Publish Results and certificates blocked with a clear message. Teacher marks in Results → Mark (0–max marks + feedback, faculty-scoped, audit-logged); totals/percentage/pass recompute via shared `scoreAttempt`. Adaptive exams are MCQ-only. |
| Two installers + first Release | Phase 2 | Teacher auto-start server and shared Student Kiosk installer still to package/test on Windows. |
| Lab cameras | Partial | Frigate/CCTV integration exists; real 2-camera RTSP validation pending. |
| Load/accessibility/security audit | Remaining | Real lab seat-count load, assistive-tech pass, independent security review before high-stakes use. |
