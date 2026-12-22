# Exam-day flow audit (vs real exam systems)

Benchmarked against TCS iON lab delivery, Respondus LockDown Browser,
ExamSoft/Examplify and Mercer|Mettl. Principle: one teacher action per
phase, the system does the rest, and every failure mode has a recovery
that does not need the teacher to walk to a PC.

| Phase | Real systems | ExamPortal now |
|---|---|---|
| Before start | Seat preflight: every PC online/assigned before go-live | Publish dialog runs preflight: students, PCs online, question pool, seating mode, warnings |
| Go live | One start action opens the locked exam on every seat | Publish = publish + release + kiosk opens full-screen on all systems |
| Late / rebooted PC | Seat rejoins automatically with its assignment | Agent reconnect re-mints the assignment token and re-opens kiosk if exam still published and student not submitted |
| Student login | Seat-bound identity, minimal typing | Assignment token binds PC+student+exam; forced password change on first login |
| During | Invigilator grid, alerts, warn/extend/force-submit with reasons | Live Monitoring + projector (admission numbers only), CCTV phone alerts, all actions reasoned + audit-logged |
| Finish | Submitted screen stays locked; invigilator ends session | Submitted screen locked; when all submitted, Live Monitoring offers "End exam & close all kiosks" |
| Cancel | Withdrawing an exam closes seats; cannot withdraw mid-writing | Unpublish closes kiosks everywhere; blocked with 409 while anyone is writing |
| Results | Hidden until published; item analysis; regrade with audit | Manual publish default, facility analysis, audited regrade |
| Certificates | Verifiable, tamper-evident | Ed25519-signed, QR verification, revocation |

Remaining real-world gaps (need lab/hardware, not code): Windows
Assigned Access for OS-level lockdown, signed installer, camera tuning,
accessibility audit with assistive tech.
