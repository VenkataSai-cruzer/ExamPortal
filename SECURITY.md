# Security

ExamPortal runs on a trusted lab LAN and protects exam integrity, student
records and results. Security reports are taken seriously.

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Instead,
contact the maintainer privately (for example via a GitHub security
advisory on this repository) with:

- what the issue is and where it is (file/endpoint),
- how to reproduce it,
- what an attacker could do with it.

You should receive an acknowledgement within a few days.

## Deployment notes for institutions

- Run the server on a wired, reserved-IP machine; keep student devices on
  the same lab network segment.
- Set a strong `JWT_SECRET`, `CBT_ADMIN_PASSWORD` and `CBT_CCTV_KEY` in
  `services/backend/.env`; never commit that file.
- Only administrators should have backup/restore, release and CCTV access;
  teacher accounts are for running exams and viewing results.
- Take a database backup before every exam session and test restoring it.
- Keep the kiosk client and server on the same release; freeze updates
  during exam windows.
