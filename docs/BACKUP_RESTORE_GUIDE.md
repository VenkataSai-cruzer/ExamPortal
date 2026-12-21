# CBT Examination System — Backup and Restore Guide

## Backup

### Via Admin API / Staff Portal

1. Log in as admin.
2. Call `POST /api/admin/backup` or use the backup action in the admin interface.
3. The backup is created in `backend/backups/` with a timestamped `.db` filename.
4. Download it with `GET /api/admin/backups/:filename/download` if needed.

### Manual Backup

1. Stop the server or ensure no writes are in progress.
2. Copy `backend/data/cbt.db` to a safe location.
3. If WAL files exist (`cbt.db-wal`, `cbt.db-shm`), include them or perform a WAL checkpoint first.

## Restore

1. Log in as admin.
2. Upload the backup file with `POST /api/admin/restore` (multipart field `backup`).
3. The restore is staged as `cbt.db.restore-pending`.
4. Restart the server. The pending restore is applied automatically before the database opens.
5. Verify students, questions, exams, attempts, results, and certificates after restart.

## Safety Rules

- Never overwrite the only production database during testing.
- Test restores on a copy using `CBT_DATA_DIR`.
- Keep at least one known-good backup off the server machine.
- Perform a backup before every restore or upgrade.

## WAL Checkpoint

The system uses SQLite WAL mode. `better-sqlite3` handles checkpointing automatically. For manual file copies, stop the server first or run a checkpoint to ensure all data is in the main database file.