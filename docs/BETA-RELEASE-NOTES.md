# Proctify 0.1.0-beta.2 — first beta installers

First public beta of Proctify, the offline LAN examination system for
college computer labs. Faculty prepare exams anywhere in the Faculty
Portal and publish them to the lab; students write only in the locked
lab kiosk, fully offline. A fully offline local route (create the
exam directly in the lab Teacher) works too.

## Download for your lab

- **Windows Lab** — Proctify Teacher `.exe` on the teacher PC,
  Student Kiosk `.exe` on every student PC.
- **Linux Lab (Ubuntu/Debian/Mint)** — Teacher `.deb` on the teacher
  PC, Student Kiosk `.deb` on every student PC. Double-click to
  install, no terminal needed. AppImage builds are under Advanced
  for other Linux systems.
- Verify downloads with `SHA256SUMS.txt` (Advanced on the Downloads
  page). Windows may warn about a new installer: More info → Run
  anyway.

## One-time setup, then automatic

Install Teacher once, run the first setup (college, admin account),
approve the student PCs once, save CCTV cameras once. After that,
powering on the lab is enough: the Teacher server auto-starts
hidden, student agents auto-connect, CCTV detection resumes, and
Start Kiosk opens every student screen to the lobby.

## Included

- Faculty Portal preparation with PDF/Excel/CSV import and editable
  preview, publish to a paired lab with a 6-digit code, signed exam
  package, encrypted answer key (never on student PCs).
- Normal and Toast seating generated for the lab's own systems.
- Live Monitor, pause/resume, warnings, extra time, reassign system.
- Native CCTV person/phone detection with teacher-review alerts
  (no Docker, no automatic punishment).
- Results PDF/Excel, certificates, daily automated backup,
  backup/restore.
- Fresh installs start empty — no dummy data. Updates and reinstalls
  keep existing data.

## Beta notes

- This is a beta: please test in one lab first and report issues to
  proctify.support@gmail.com.
- Beta installs auto-update to newer beta releases (Linux `.deb`
  installs update by installing the new `.deb`, data preserved).
- Phone detection at a distance or under a desk may be missed;
  alerts are for teacher review only.
