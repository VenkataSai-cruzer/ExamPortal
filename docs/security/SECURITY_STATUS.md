# Security Status

- .gitignore excludes .env, *.pem, release-keys/, backend/data/, *.db, logs, backups.
- backend/.env and backend/config/release-keys/cbt-dev-2026.pem exist locally; do not commit (excluded).
- Admin auth requires JWT_SECRET >= 32 chars (backend/src/middleware/auth.js).
- Student login rate-limited; admin login rate-limited.
- No student browser portal; student app runs in Electron kiosk only.
- Pending: rotate dev release key before production; verify no secrets in git history (no git repo here).
- Kiosk agent device token stored in %APPDATA%/cbt-agent/device-token.txt (file permissions rely on OS user profile).
- Duplicate submission is idempotent (finalizeAttempt guards on in_progress); device binding required for all exam-session APIs; unapproved devices rejected for seating and exam access.
- Certificate templates validated: only allowed placeholders permitted; no server-side code execution. Asset uploads restricted to image/font types (<=5MB). Verification endpoint exposes no passwords or contact details.
- Referential integrity: deletion of questions/exams/students with dependent records is blocked (409) to prevent history loss.
- Health endpoint exposes DB integrity check result.
- Attempt review enforces role-based correct-answer visibility and student ownership on backend.
- Retention preview/plan requires admin auth and blocks during active exams; no permanent deletion.
