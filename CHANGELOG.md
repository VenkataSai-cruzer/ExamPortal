# Changelog

All notable changes to ExamPortal are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com); versions
follow [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added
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
