# Update Recovery and Rollback (Milestone 16)

## Server rollback
- Use recorded backup reference from `server_update_history`.
- Restore application files to previous version directory.
- Restart previous version.
- Database rollback only via verified backup/restore procedure; never automatic.

## Device rollback
- Reinstall previous approved package; report version.
- Device identity and credentials preserved.

## Failed install
- History marked failed with error_message.
- Retry via Install action after resolving issue.
EOF