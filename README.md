# CBT Examination System

A complete **offline, LAN-based Computer-Based Testing system** for schools. Built with Node.js/Express, SQLite, React/TypeScript, and Electron. Everything runs on a local computer or local network — no internet or cloud services required. (One optional feature, AI question generation via OpenAI, is online and only activates if an API key is configured.)

---

## How it works

- **One computer is the Server** (the administrator's PC). It runs the backend and holds the SQLite database.
- **Student lab computers run the locked Electron kiosk client**, which connects to the server over the LAN and keeps students in a single full-screen exam window. Staff/admin use a normal web browser.
- The server automatically detects and displays its LAN IP address on the Admin Dashboard, so you always know what to share with students.
- Nothing requires internet access, at any point, ever.

```
┌─────────────────────────┐         Wi-Fi / Ethernet (LAN)         ┌──────────────────────┐
│   Administrator PC       │ ◄─────────────────────────────────► │   Student Laptop/PC   │
│  (runs the CBT server)   │                                       │  (just a browser)     │
│  - Express + SQLite       │ ◄─────────────────────────────────► │   Student Laptop/PC   │
│  - React admin dashboard  │                                       │  (just a browser)     │
└─────────────────────────┘                                       └──────────────────────┘
```

---

## Project structure

```
ExamPortal/
├── apps/
│   ├── teacher/             React + TypeScript + Tailwind (Vite) — admin & student web UI
│   │   └── src/
│   │       ├── pages/admin/ Dashboard, Students, Questions, Exams, Results,
│   │       │                Reports, Settings, CCTV, LiveMonitoring, LabReadiness
│   │       ├── pages/student/  StudentDashboard, ExamTaking
│   │       ├── components/  AdminLayout, shared UI
│   │       ├── context/     Auth (admin/student), Toast notifications
│   │       └── api/         Axios client with token handling
│   ├── student-kiosk/       Windows student kiosk (Electron, full-screen lockdown)
│   ├── teacher-installer/   Windows teacher server app (Electron tray wrapper + auto-update)
│   ├── website/             Proctify public website — marketing, downloads, setup,
│   │                        support, legal; Faculty Login links to the portal
│   ├── faculty-portal/      Separate Faculty Portal — Gmail login, prepare exams
│   │                        anywhere, publish package, view results
│   └── apps-script/         Google Apps Script — faculty Drive publish, lab pull,
│                            results push (hybrid offline/cloud sync)
├── services/
│   ├── backend/             Node.js + Express + SQLite API server
│   │   ├── src/
│   │   │   ├── db/          schema.sql, db.js (auto-creates DB on first run)
│   │   │   ├── routes/      auth, students, questions, exams, exam-session,
│   │   │   │                results, reports, meta, admin, cctv, sync
│   │   │   ├── middleware/  JWT auth (admin + student, single-login enforcement)
│   │   │   ├── services/    spreadsheetImport, studentImportExtract
│   │   │   └── utils/       LAN IP, activity log, live tracker, cctvEvents,
│   │   │                    frigatePoller, nativeDetector
│   │   └── tests/           Jest unit + integration tests (npm test)
│   ├── kiosk-agent/         Background agent on student PCs (health, WoL, recovery)
│   └── detector/            Native Python CCTV detector (YOLOX-Tiny + OpenCV),
│                            no Docker required; models downloaded at setup time
├── deployment/
│   └── cctv/                Frigate Docker config for 2-camera lab CCTV
├── docs/                    Architecture, installation guide, project status,
│                            CCTV setup guides, HOME-CAMERA-TEST, NATIVE-CCTV
├── samples/                 CSV/Excel import templates (students, questions)
├── scripts/                 Dev/ops helpers: seed-demo, seed-test-exam,
│                            generate-lan-cert, check-student-bundle,
│                            setup-native-detection (.sh/.ps1)
├── tests/
│   └── manual/              End-to-end and load test scripts (run against live server)
├── .github/workflows/       CI: backend tests + frontend builds on every push/PR
├── package.json             Workspace scripts (install:all, start, dev:*, kiosk:dist)
└── README.md                This file
```

---

## Website

`apps/website/` is the public Proctify website: product, LAN installer
downloads, hybrid guide, lab setup, support, legal and contact. Its Faculty
Login links to the separate `apps/faculty-portal/` app (Gmail login via
Supabase, prepare anywhere, publish a signed package the lab pulls over the
internet, results sync back). No online student mode — students write only
in the lab kiosk, offline. See docs/FACULTY-PORTAL.md.

Deploy on Cloudflare Pages from this repo: root directory `apps/website`,
build command `npm run build`, output directory `dist`.
See [apps/website/README.md](apps/website/README.md).

---

## Quick start (development)

You need [Node.js](https://nodejs.org) 22+ installed on the server computer (see `.nvmrc`).

```bash
# 1. Configure the backend (required secrets)
cp services/backend/.env.example services/backend/.env
#    then edit services/backend/.env: set JWT_SECRET and CBT_ADMIN_PASSWORD

# 2. Install dependencies for every part of the project
npm run install:all

# 3. Start the backend (Terminal 1)
npm run dev:backend
# → Server running at http://localhost:3000
#   First run auto-creates the database and the admin account from backend/.env.

# 4. Start the frontend dev server (Terminal 2)
npm run dev:frontend
# → Open http://localhost:5173 in your browser
```

**Administrator login:** The first run requires a secure `CBT_ADMIN_PASSWORD` (at least 8 characters) configured in `backend/.env`. There are no default credentials; keep this password secure and change it from **Settings → Profile & Security** after your first login.

---

## Running it for real exam day (production / LAN mode)

This is the mode you'll actually use in school — one server, everyone else connects over Wi-Fi.

```bash
npm run start
```

This builds the React frontend into static files and starts the backend, which serves **both** the API and the web app from a single process on port `3000`, bound to `0.0.0.0` (all network interfaces). The console will print something like:

```
================================================================
  CBT Server is running
  Local:    http://localhost:3000
  Network:  http://192.168.1.100:3000  <-- share this with students
================================================================
```

1. On the **administrator's computer**, open `http://localhost:3000` and log in as admin.
2. Connect all student computers to the **same Wi-Fi router or switch** (router does not need internet — just a working local network).
3. On each **student computer**, the installed kiosk client finds the server automatically on the LAN (UDP auto-discovery) — no IP address to type. Manual address entry remains as a fallback in the kiosk setup screen.
4. Students log in with their **Admission Number** and **Surname** (their password).

The Admin Dashboard shows the live count of connected devices in real time.

---

## Staff access and student kiosk

Staff/admin use a normal browser. Start the server with `npm run start`, then open `http://localhost:3000/` (or `http://SERVER-IP:3000/` from another authorized PC) and log in as admin.

Students use the dedicated Windows kiosk client:

```bash
npm run kiosk:dist
```

This produces an installer in `dist-electron-student/` (built with `electron-builder`, using NSIS for Windows). Install it on each student machine; on first launch it asks for the server LAN IP and port, then opens full-screen at the student login screen.

> **Note:** Cross-compiling a Windows `.exe` works best when run *on* Windows. If you're building from another OS, copy the project to a Windows machine, run `npm run install:all`, then `npm run kiosk:dist`.

---

## Core features

**Administrator**
- Single admin account (secure login, change password anytime)
- Manage students (add/edit/delete, bulk import from Excel/CSV, password reset, force logout)
- Manage question bank (add/edit/delete, bulk import, search/filter by subject/class/difficulty)
- Create & schedule exams — set duration, question count, pass mark, shuffle rules
- Publish/unpublish exams instantly — no unpublished exam is ever visible to students
- View results with stats (average/highest/lowest/pass-fail), export to Excel & PDF, print
- Subject & class performance reports, top/bottom performer leaderboard, attendance report
- Database backup & restore, full activity log, live LAN connection monitor, school branding (logo/name)

**Student**
- Simple login: Admission Number + Surname
- Dashboard shows only published exams relevant to their class
- Full exam interface: question palette (answered/unanswered/flagged/current), timer, flag-for-review, previous/next/skip
- Answers auto-save as you go — safe to survive an accidental refresh (resume support)
- Auto-submit when time expires
- Copy/paste disabled, tab-switching detected and logged, fullscreen exam mode
- Results are hidden by default until the teacher publishes them (so early finishers cannot share answers); score, percentage, pass/fail and correct/wrong breakdown are then available

**Networking**
- Server auto-detects and displays its LAN IP address
- Listens on `0.0.0.0` so any device on the network can connect — not just `localhost`
- Live connected-device count via Socket.io, admin sees who's online and what exam they're taking
- Single-session enforcement — a student can't be logged in from two devices at once

---

## Importing data

Sample CSV templates are in `/samples`:

- **`students_template.csv`** — columns: `admission_number, surname, first_name, other_name, class`
- **`questions_template.csv`** — columns: `subject, class, question_text, option_a, option_b, option_c, option_d, correct_answer, difficulty`

Both Excel (`.xlsx`) and CSV files are accepted from the Import buttons in the Students and Questions pages. Unknown subjects/classes are created automatically.

---

## Security notes

- Passwords are hashed with bcrypt (never stored in plain text)
- All API routes use parameterized SQL queries (via `better-sqlite3`), preventing SQL injection
- JWT-based sessions, separate token scopes for admin vs. student routes
- Students cannot access any admin-only routes (`/api/students`, `/api/questions`, `/api/exams` write access, `/api/admin`, `/api/reports`, `/api/meta`)
- This system is designed for a **trusted local network** (a school LAN). It is not intended to be exposed to the public internet.

---

## Troubleshooting

- **Students can't connect:** Make sure the server computer's firewall allows inbound connections on port 3000, and that all computers are on the same network (not on separate guest/main Wi-Fi networks, which some routers isolate from each other).
- **"Not enough questions in the pool" when publishing an exam:** Add more questions to the question bank for that subject/class before publishing, or lower the exam's question count.
- **Forgot the admin password:** There's currently no self-service password-reset flow for the single admin account — restore from a database backup taken before the password was changed, or reset the `password_hash` column directly in `backend/data/cbt.db` using a SQLite browser tool.

## Documentation

See the `docs/` directory: `docs/README.md`, `docs/PROJECT_STATUS.md`, `docs/ARCHITECTURE.md`, `docs/INSTALLATION_GUIDE.md`.


## Adaptive difficulty

Tick **Adaptive difficulty** when creating an exam and questions are served
one at a time: the exam starts easy, a correct answer steps the level up
(easy → medium → hard), a wrong or skipped answer steps it down. Answers
lock once the student moves on. Scoring is weighted by level (easy 1,
medium 2, hard 3 points), the student's current level shows on their
screen and in Live Monitoring, and the highest level reached is recorded
on the attempt. Tag questions with easy/medium/hard difficulty and include
a pool larger than the question count so each level has spares.

## AI CCTV (2 lab cameras)

Frigate (open-source, local AI) runs as a sidecar on the exam server and
detects people and cell phones on the lab cameras; alerts appear in Live
Monitoring, projector mode and the CCTV page. Setup for a 2-camera lab is
in [deployment/cctv/README.md](deployment/cctv/README.md).

## Signed certificates

Every certificate is digitally signed (Ed25519) over its key fields —
student, exam, score, percentage, issuer — when it is issued. The QR code
carries the signature, the verification page checks it, and altering any
signed field afterwards (even directly in the database) makes verification
fail. The public key is published at `GET /api/verify/public-key` for
offline verification. The private signing key lives in the data directory
(`cert-signing-key.pem`, owner-only permissions): **back it up with the
data directory** — without it, old certificates verify by database lookup
only. Certificates issued before signing was introduced are reported as
legacy (`signature_valid: null`).

## HTTPS on the LAN (recommended)

By default the server runs over plain HTTP, which means passwords and login
tokens are visible to anyone who can sniff the lab network. Enable TLS:

```bash
node scripts/generate-lan-cert.js   # creates backend/certs/cert.pem + key.pem
# add the printed CBT_TLS_CERT_FILE / CBT_TLS_KEY_FILE lines to backend/.env
npm run start                       # now https://<server-ip>:3000
```

The generated certificate is self-signed, so browsers will warn until it is
trusted. For a warning-free setup, use
[mkcert](https://github.com/FiloSottile/mkcert): install its local CA on
lab machines once, generate the server certificate with mkcert, and point
the same two `.env` variables at it. The student kiosk accepts an
`https://` server URL; only if you must use an untrusted self-signed cert
in the kiosk, set `CBT_TLS_INSECURE=1` for the kiosk process (scoped to
the configured server host only).

## Development

```bash
# Backend tests (full suite)
cd services/backend && npm test

# Frontend production builds (admin + student kiosk bundle)
cd apps/teacher && npm run build && npm run build:student
node ../scripts/check-student-bundle.js
```

CI (`.github/workflows/ci.yml`) runs the backend test suite and both
frontend builds on every push and pull request. See
[SECURITY.md](SECURITY.md) for reporting security issues.
