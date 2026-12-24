# Hybrid Sync — prepare anywhere, execute in any lab

Model: **no online student mode**. Faculty prepare online/anywhere, a signed
exam package syncs to a lab server before the allocated slot, students write
only on lab kiosk PCs (offline-safe), and a signed results package syncs back
after End Exam.

## One-time setup in every lab

Each lab server keeps its own local setup:

- Classes and student details for those classes.
- Every student system registered/approved in Laboratory, with its permanent
  system number (for example `PC-001`) and physical row/seat.
- Spare approved systems for fallback/reassignment.
- Cameras, if used.

This setup is not copied from the preparation room and does not need to match
another lab's PC names, device IDs, rows, or seats.

## Whole process

1. Teacher creates the exam in the hybrid/preparation portal: subject, class,
   questions, settings. Review everything and keep it as draft.
2. Teacher chooses seating in the package:
   - **Normal** — roll-number order by the importing lab's physical PC order
     (row → seat → system number).
   - **Toast** — random allocation generated in the importing lab.
3. Hybrid Sync → Export exam package. By default the package is
   **lab-agnostic**: it carries exam/questions/class roster and the seating
   mode, but no fixed student-to-PC assignments.
4. Share/sync the package to the lab that will run the exam. If that lab is
   occupied by another class, import the same package in another lab instead;
   no re-creation or re-seating by hand is needed.
5. Lab server → Hybrid Sync → Import exam package. Proctify:
   - verifies signature/checksum and decrypts the answer key only on the lab
     server;
   - tallies the package class against this lab's class setup and reports
     matched students, package students missing in the lab (added from the
     package), and extra students already in the lab class (warning only —
     never deleted or seated for this exam, and they do not block READY /
     Start Kiosk when every package student is present and seated; a
     package student missing from the lab class does block);
   - auto-generates and locks seating from this lab's approved systems:
     Normal in physical order, Toast as a random allocation stable for
     re-import into the same lab;
   - leaves remaining approved systems as spares;
   - shows readiness: package, questions, class tally, seating, online PCs,
     spare systems, cameras, exam state.
6. If the lab has too few approved systems, import seats only who fits,
   names the unseated students, keeps the exam in Draft, and readiness stays
   NOT READY. Approve more systems, then re-import or regenerate seating.
7. Teacher controls are unchanged after import:
   - Exams: Start Kiosk (lobby) → Start Exam → End Exam; Stop Kiosk returns
     from lobby to Seating Published.
   - Live Monitor: Pause/Resume, warn/+time/force-submit, and assign another
     (spare) system if a PC is stuck.
   - After End Exam: results PDF/Excel and certificates.
8. Hybrid Sync → Export results package; upload/sync it back to the
   preparation portal when internet returns. Internet is not required during
   the exam.

## Exact assignments (optional, single lab only)

Export has an explicit "Keep exact PC assignments from this room" option.
Only use it when the exam must run in that one room with those system
numbers. The default lab-agnostic package is the correct choice when another
lab may be used.

## Security

- Package checksum (SHA-256) + Ed25519 signature; tampering fails import.
- Correct options and descriptive model answers are not plaintext in the
  package: they are AES-256-GCM encrypted and decrypted only by the lab
  server.
- Paired labs need no package-key setup: Faculty Portal generates the key
  with the pairing, Publish uses the selected lab's key, and the lab
  retrieves it automatically with its pairing token. `CBT_SYNC_PACKAGE_KEY`
  remains only a legacy/service-key/file-package fallback.
- Optionally set `CBT_SYNC_TRUSTED_PUBLIC_KEY` on the lab server to pin the
  preparation portal signer. Without pinning, signature proves integrity
  from the embedded key, not organisational identity.
- Student PCs never receive the package or answer key.
- Import is locked while the same exam is in kiosk lobby/live/ended, or once
  students have attempts.

## Cloud side (next step)

Reuse the paused Supabase design for faculty preparation storage only: faculty
auth, subjects/classes/students/questions/exams, seating-mode choice, package
storage, results-package ingest. No student exam tables/routes are needed.
Lab servers poll/download signed packages before the slot and upload signed
results after; file export/import is the offline fallback. Because packages
are lab-agnostic, the cloud does not need to know which lab will finally run
the exam.

## Limits

- Extra students in the importing lab's class block READY until reviewed:
  they may be a genuine new student, a wrong class, or a stale lab roster.
- Question images are referenced by path only in this step; image-file
  bundling is a later package-format revision.
- Results package contains attempts/answers/certificates metadata, not CCTV
  video. Keep alert snapshots local with short retention.
