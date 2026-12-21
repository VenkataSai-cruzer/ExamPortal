# CBT Examination System — Final Project Inventory

## Project Overview
- **Name:** CBT Examination System
- **Version:** 1.0.0
- **Architecture:** One Express backend + one SQLite database, browser-based staff portal, Electron student kiosk
- **Deployment:** Offline college LAN (no internet required)
- **Git Commit:** N/A (no git repository initialized)
- **Freeze Date:** December 6, 2026

## Project Folder Structure

```
Exam Portal/
├── backend/                    # Node.js + Express + SQLite backend
│   ├── .env                    # Environment variables (JWT_SECRET, CBT_ADMIN_PASSWORD) - NOT in backup
│   ├── package.json            # Backend dependencies
│   ├── package-lock.json       # Backend lockfile
│   ├── src/
│   │   ├── db/
│   │   │   ├── db.js           # Database initialization, migrations, seeding
│   │   │   └── schema.sql      # Database schema (idempotent)
│   │   ├── middleware/
│   │   │   ├── auth.js         # JWT auth (requireAdmin, requireSuperAdmin, requireStudent)
│   │   │   └── rateLimit.js    # Login rate limiting
│   │   ├── routes/
│   │   │   ├── admin.js        # Admin operations, backup/restore, activity log
│   │   │   ├── auth.js         # Login, password change (admin + student)
│   │   │   ├── cctv.js         # CCTV camera management (staff-only)
│   │   │   ├── examSession.js  # Exam taking, autosave, heartbeat, submit
│   │   │   ├── exams.js        # Exam CRUD, publish, questions
│   │   │   ├── meta.js         # Metadata (classes, subjects, sessions)
│   │   │   ├── questions.js    # Question bank CRUD, import
│   │   │   ├── reports.js      # Performance reports
│   │   │   ├── results.js      # Results viewing, export
│   │   │   ├── staff.js        # Staff account management (admin-only)
│   │   │   └── students.js     # Student CRUD, import, activate/deactivate
│   │   ├── server.js           # Express + Socket.io entry point
│   │   └── utils/
│   │       ├── activityLog.js  # Audit logging
│   │       ├── cctvCrypto.js   # AES-256-GCM credential encryption
│   │       ├── clientTracker.js # Live client monitoring
│   │       ├── finalizeAttempt.js # Exam scoring/submission logic
│   │       ├── network.js      # LAN IP detection
│   │       └── sanitize.js     # Input sanitization
│   ├── data/                   # SQLite database (gitignored)
│   │   └── cbt.db              # Main database file
│   └── backups/                # Database backups (gitignored)
├── frontend/                   # React + TypeScript + Vite frontend
│   ├── package.json            # Frontend dependencies
│   ├── package-lock.json       # Frontend lockfile
│   ├── tsconfig.json           # TypeScript config
│   ├── vite.config.ts          # Vite build config
│   ├── index.html              # Entry HTML
│   ├── src/
│   │   ├── api/                # Axios client
│   │   ├── components/         # Reusable components, ProtectedRoutes
│   │   ├── context/            # Auth contexts (admin, student), Toast
│   │   ├── pages/
│   │   │   ├── admin/          # Dashboard, Students, Questions, Exams, Results, Reports, Settings, CCTV
│   │   │   └── student/        # StudentLogin, StudentDashboard, ExamTaking, ChangePassword
│   │   ├── types/              # TypeScript interfaces
│   │   └── App.tsx             # Route definitions
│   ├── dist/                   # Built staff portal (gitignored)
│   └── dist-student/           # Built student frontend (gitignored)
├── electron-student/           # Electron student kiosk
│   ├── package.json            # Electron dependencies
│   ├── main.js                 # Main process (kiosk restrictions, server config)
│   ├── preload.js              # Preload script
│   ├── setup.html              # First-launch server URL setup
│   └── WINDOWS_KIOSK_RESTRICTIONS.md
├── dist-electron-student/      # Built installer (gitignored)
│   ├── CBT Student Kiosk Setup 1.0.0.exe
│   └── CBT Student Kiosk Setup 1.0.0.exe.blockmap
├── samples/                    # CSV import templates
│   ├── students_template.csv
│   └── questions_template.csv
├── .gitignore
├── package.json                # Root convenience scripts
├── README.md                   # Project documentation
├── MILESTONE_5B_FINAL_REPORT.md
├── MILESTONE_6_FINAL_REPORT.md
├── MILESTONE_7_FINAL_REPORT.md
├── FINAL_PROJECT_INVENTORY.md  # This file
├── load-test.js                # Load test script (Milestone 5)
├── load-test-results.json      # Load test results
└── load-test-data.json         # Test data (should be cleaned up)
```

## Technology Stack

### Backend
- **Runtime:** Node.js 18+
- **Framework:** Express.js
- **Database:** SQLite (better-sqlite3) with WAL mode
- **Auth:** JWT (jsonwebtoken) + bcryptjs
- **File Upload:** multer
- **Excel/CSV:** ExcelJS
- **Real-time:** Socket.io
- **Security:** AES-256-GCM (cctvCrypto), rate limiting, input sanitization

### Frontend
- **Framework:** React 18 + TypeScript
- **Build:** Vite 5
- **Styling:** Tailwind CSS
- **Routing:** React Router v6
- **HTTP:** Axios

### Student Kiosk
- **Framework:** Electron 31
- **Builder:** electron-builder (NSIS)
- **Target:** Windows x64

## Important Files

| File | Purpose |
|------|---------|
| `backend/src/server.js` | Express + Socket.io entry point, binds to 0.0.0.0:3000 |
| `backend/src/db/db.js` | Database init, migrations, seeding |
| `backend/src/db/schema.sql` | Complete database schema |
| `backend/.env` | Environment variables (JWT_SECRET, CBT_ADMIN_PASSWORD) |
| `frontend/src/App.tsx` | Route definitions (staff + student) |
| `electron-student/main.js` | Kiosk main process, server URL config, restrictions |
| `README.md` | Full project documentation |

## Build Commands

```bash
# Install all dependencies
npm run install:all

# Build staff portal
npm run build:frontend

# Build student frontend
npm run build:frontend:student

# Build both frontends + start backend
npm run start

# Build student kiosk installer
npm run kiosk:dist

# Build everything (frontends + kiosk)
npm run kiosk:dist  # includes frontend builds
```

## Server Startup Commands

```bash
# Development mode (backend only)
npm run dev:backend

# Production mode (builds frontend + starts backend)
npm run start

# Direct start
cd backend && node src/server.js

# With custom port
PORT=3001 node src/server.js
```

## Database Location
- **Path:** `backend/data/cbt.db`
- **Mode:** WAL (Write-Ahead Logging)
- **Backup:** `backend/backups/` (timestamped .db files)
- **Restore:** Stage via admin API, applied on next server restart

## Installer Location
- **Path:** `dist-electron-student/CBT Student Kiosk Setup 1.0.0.exe`
- **Size:** ~75 MB
- **Type:** NSIS installer (Windows x64)
- **Backup copy:** `/e/CBT-Backup/CBT Student Kiosk Setup 1.0.0.exe`

## Backup Locations

| Backup | Location | Size |
|--------|----------|------|
| Source code (tar.gz) | `/e/CBT-Backup/cbt-source-backup.tar.gz` | ~172 KB |
| SQLite database | `/e/CBT-Backup/cbt-database-backup.db` | ~496 KB |
| Student kiosk installer | `/e/CBT-Backup/CBT Student Kiosk Setup 1.0.0.exe` | ~75 MB |

## Deployment Instructions

### Server Setup
1. Install Node.js 18+ on the server PC
2. Copy project files to server PC (or extract from backup)
3. Run `npm run install:all`
4. Create `backend/.env` with:
   ```
   JWT_SECRET=<strong-secret-min-32-chars>
   CBT_ADMIN_PASSWORD=<strong-password-min-8-chars>
   ```
5. Run `npm run start`
6. Note the Network IP printed in console (e.g., http://192.168.1.100:3000)
7. Open http://localhost:3000/ in browser, log in as admin
8. Change admin password from Settings → Profile & Security

### Student Kiosk Setup
1. Copy `CBT Student Kiosk Setup 1.0.0.exe` to each student PC
2. Run installer on each student PC
3. On first launch, enter server URL (e.g., http://192.168.1.100:3000)
4. Kiosk opens full-screen at student login screen

### Staff Access
- Open browser on any LAN-connected device
- Navigate to http://SERVER-IP:3000/
- Log in with admin or teacher credentials

### Network Requirements
- All devices on same LAN (Wi-Fi or Ethernet)
- No internet required
- Server firewall must allow inbound on port 3000
- Router does not need internet, just local network

## Known Limitations

1. **Multi-PC LAN testing not performed** — All load tests run on single development machine. Architecture verified but actual multi-device behavior should be validated on-site.

2. **CCTV physical cameras not tested** — No IP camera hardware available. API, encryption, and access control verified, but stream capture needs physical testing.

3. **Rate limiter affects rapid re-login** — Login rate limiter (10 attempts/15min per IP+admission) prevents brute force but also limits rapid testing. In production, students log in once per exam.

4. **No Windows service auto-start** — Server must be started manually after Windows restart. Can configure via Task Scheduler if needed.

5. **No frontend staff management UI** — Staff accounts managed via API. Backend complete, frontend UI not yet added.

6. **Student activation/deactivation UI** — Backend routes exist, frontend buttons not yet added to Students page.

7. **Cross-OS building** — Windows .exe builder works best on Windows. Built successfully on Windows.

8. **No git repository** — Project has no version control. Consider initializing git for future development.

## Verification Results

| Check | Status |
|-------|--------|
| Backend starts successfully | ✅ PASS |
| Frontend build (npm run build) | ✅ PASS |
| Student frontend build (npm run build:student) | ✅ PASS |
| Electron installer exists (75 MB) | ✅ PASS |
| Database backup verified | ✅ PASS |
| Source backup excludes node_modules, .env, temp files | ✅ PASS |
| No passwords/secrets in backup | ✅ PASS |

## Milestone Summary

| Milestone | Status | Key Deliverable |
|-----------|--------|-----------------|
| M1 | ✅ Complete | Project foundation |
| M2 | ✅ Complete | Core exam functionality |
| M3 | ✅ Complete | Advanced features |
| M4 | ✅ Complete | Security hardening |
| M5 | ✅ Complete | Load testing (100 students) |
| M5B | ✅ Complete | Realistic exam load test |
| M6 | ✅ Complete | Local account management |
| M7 | ✅ Complete | Deployment readiness |
| M8 | ✅ Complete | Project freeze and backup |

---
*Final Project Freeze — December 6, 2026*
EOF
echo "Inventory created"