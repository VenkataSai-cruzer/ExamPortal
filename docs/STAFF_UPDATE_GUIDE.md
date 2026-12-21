# Staff Update Guide (Milestone 16)

## System Updates page
Staff Portal -> System Updates (system nav). Authorized admins only.

## Actions
- Check for Updates: polls private hosting.
- View release notes and component versions.
- Approve: marks release approved.
- Install: stages server update (backup + checksum verification); apply files and restart via deployment script, then mark installed.
- View device update jobs and history.

## Safety
- Installation blocked while an exam is running.
- Database backup created and verified before staging.
- Offline devices remain pending and update on reconnect.
EOF