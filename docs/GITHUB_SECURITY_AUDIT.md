# GitHub Security Audit

## Current repository state
- No Git repository was found in the project directory.
- No remote, branch, or commit history is available to audit.

## Exposed local secrets found
- `services/backend/.env` contains a live `JWT_SECRET` and an admin password (value redacted).
- Local SQLite databases, WAL/SHM files, backups, logs, and test-result JSON files exist and must not be committed.

## Required actions before publishing
1. Do not commit `services/backend/.env`.
2. Rotate the JWT secret if it has ever been shared or committed elsewhere.
3. Replace weak/default admin passwords before deployment.
4. Initialize Git only after reviewing the file inclusion summary.
5. Create a PRIVATE GitHub repository and add it as remote.
6. Use `.gitignore` to exclude runtime data and credentials.
7. Keep release assets in PRIVATE GitHub Releases, not source commits.

## No force-push
- No history rewrite or force-push should be performed without explicit approval.
EOF