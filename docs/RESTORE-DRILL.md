# Restore drill (not yet performed)

Status: documented only. No restore has been performed or verified by
this document. Run this drill on a spare machine, never first on the
live exam server, and record the date, operator, backup used and result.

1. Take a fresh backup from Settings and copy the whole data directory,
   including the certificate signing key, to offline media.
2. On the spare machine, install the same release, stop the server, and
   restore the backup/data directory to the documented location.
3. Start the server on the LAN (use TLS where configured; see README
   HTTPS section) and confirm the admin can sign in.
4. Verify counts against the live system: students, questions, exams,
   attempts/results and certificates. Investigate any mismatch before
   trusting the restore.
5. Open one ended exam result and verify one signed certificate.
6. Record how long the drill took and any missing files or secrets.
7. Repeat at least once per term and after any data-format change.
