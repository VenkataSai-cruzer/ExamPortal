# Hybrid Sync — prepare anywhere, execute in lab

Model: **no online student mode**. Faculty prepare online/anywhere, a signed exam package syncs to the lab server before the allocated lab slot, students write only on lab kiosk PCs (offline-safe), and a signed results package syncs back after End Exam.

## Flow
1. Faculty creates exam, imports students/questions, generates seating before lab time.
2. Hybrid Sync → Export exam package (`.sync.json`).
3. Lab server (or future cloud pull) → Hybrid Sync → Import exam package.
4. Readiness must show package, questions, students, seating, online PCs/spare. Cameras are warning-level in readiness.
5. Start Kiosk → Start Exam → End Exam in lab. Internet is not required during the exam.
6. Hybrid Sync → Export results package; upload/sync it back to preparation portal when internet returns.

## Security
- Package checksum (SHA-256) + Ed25519 signature; tampering fails import.
- Correct options and descriptive model answers are not plaintext in the package: they are AES-256-GCM encrypted and decrypted only by the lab server.
- Set the same `CBT_SYNC_PACKAGE_KEY` (32 bytes, 64 hex or base64) on preparation and lab systems. Without it, a local key is generated in the data directory — packages then only import on that same server.
- Optionally set `CBT_SYNC_TRUSTED_PUBLIC_KEY` on the lab server to pin the preparation portal signer. Without pinning, signature proves integrity from the embedded key, not organisational identity.
- Student PCs never receive the package or answer key.

## Cloud side (next step)
Reuse the paused Supabase design for faculty preparation storage only: faculty auth, subjects/classes/students/questions/exams/seating, package storage, results-package ingest. No student exam tables/routes are needed. Lab server polls/downloads signed packages before the slot and uploads signed results after; file export/import is the offline fallback.

## Limits
- Seating assignments map by permanent system number (PC-001). Unregistered/unapproved PCs show as unmapped in readiness and must be approved/mapped before Start Kiosk.
- Import is locked while the same exam is in kiosk lobby/live.
- Question images are referenced by path only in this step; image-file bundling is a later package-format revision.
- Results package contains attempts/answers/certificates metadata, not CCTV video. Keep alert snapshots local with short retention.
