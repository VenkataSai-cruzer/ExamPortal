# Professional Simplification Audit — 2026-12-23

## Principle
One clear next action per screen, honest counts, no silent truncation, no duplicate entry points, BTech labels (Section, Registration number), Proctify branding.

## Fixed in this patch
- **Question generation count:** was silently capped at 20 (51 requested → 20 generated). Now 1–100 honored; OpenAI batches in 20s with de-duplication; cloze attempts increased; API/UI always show generated vs requested with reason if fewer; save reports saved/skipped.
- **Create Exam wizard:** sticky summary bar at top (title/subject/section/duration/selected/marks), sticky footer actions, question search, internal scrolling lists (available + selected) instead of whole-page scroll, 1000-question fetch with explicit cap warning, new-question subject defaults to exam subject, duplicate Cancel removed.
- **Questions:** server pagination 50/page with total/showing, search/filter resets page.
- **Students:** 50/page pagination with showing count.
- **Results:** search by registration number/name.
- **Sidebar simplified:** Dashboard, Students, Questions, Exams, Live Monitor, Results, Certificates + Laboratory, Seating Plans, Settings. Reports/CCTV/Updates/Retention routes kept (command palette/direct URL) but removed from daily sidebar clutter; Dashboard duplicate Reports link removed.
- **Labels:** Question Bank→Questions, Live Monitoring→Live Monitor, Class→Section, Admission→Registration number, ExamPortal→Proctify in login/role/setup/sidebar fallback.

## Audited, already correct
Dashboard next-action checklist, Exams one-primary-button-per-state, automatic Normal/Toast seating, spare-system fallback, Live Monitor controls, Certificates auto-generation, student lobby/exam, empty/loading states on main tables.

## Remaining (prioritized)
1. Two installers + first GitHub Release (Teacher auto-start, Student Kiosk shared installer).
2. Settings page is long — split into tabs (Profile, Faculty & Subjects, Sections, Backup, Audit) in a dedicated pass.
3. Student Import is a long wizard — keep, it is a rare admin task; verify with real college file.
4. Pause/Resume exam, descriptive/manual evaluation (PDF spec).
5. Real lab validation: Electron lockdown, cameras/Frigate, seat-count load, accessibility, security audit.
6. Reports/CCTV/Updates/Retention: fold into Settings tabs or keep as advanced routes after installer phase.
