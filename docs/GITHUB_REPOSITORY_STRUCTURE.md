# GitHub Repository Structure

## Include in source repository
- `backend/src/`
- `backend/package.json`, `backend/package-lock.json`
- `backend/.env.example`
- `frontend/src/`, `frontend/package.json`, `frontend/package-lock.json`
- `electron-student/`
- `kiosk-agent/`
- `scripts/`
- `backend/tests/` and other required test files
- SQL schema and migrations
- Documentation and guides
- `.github/workflows/` if added
- `README.md`, license notices

## Exclude from source repository
- `.env`, `.env.*` except `.env.example`
- `node_modules/`
- `backend/data/`, `backend/backups/`
- `dist/`, `dist-student/`, `dist-electron*`
- `release-output/`
- logs, uploads, databases, WAL/SHM
- local test result JSON files
- generated reports containing personal data

## Release assets (private GitHub Releases)
Only changed components:
- server update package
- student frontend package
- Electron installer
- background agent installer
- manifest
- SHA-256 checksums
- digital signature
EOF