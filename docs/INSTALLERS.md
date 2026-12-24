# Proctify installers

Two installers. Faculty and students install nothing else — no Node,
Python or Docker by hand.

## Proctify Teacher (one teacher/server PC)
- Bundles backend + production dependencies, admin/student web apps,
  a Node 22 runtime, and the native CCTV detector + its setup script.
- First run: institution name, admin username/password, port. Data
  (database, `.env`, certificates) lives in the app-data folder and is
  **preserved on uninstall/reinstall**; data from the old
  "ExamPortal Server" install is copied over automatically.
- Starts at login (tray icon), dashboard opens from tray/shortcut.
- CCTV detection: verified model is downloaded and bundled at packaging
  time. CCTV page Start detection sets up automatically on first start: it creates the
  detector environment in writable app data (installing Python 3.12 via
  winget on Windows if missing), installs OpenCV and verifies the model.
  No terminal/Docker/manual Python steps; exams never depend on it.

## Proctify Student Kiosk (every lab PC)
- Bundles the kiosk + background agent and its dependencies.
- Installs a login scheduled task running the hidden agent (`--agent`);
  the agent auto-discovers the teacher server on the LAN, registers the
  PC, and opens the fullscreen kiosk only when the teacher starts it.
- Share the single installer file over the LAN/USB to all lab PCs;
  approve each PC once in the teacher's Laboratory page.
- Uninstall removes the task, preserves device identity data.

## Building / releasing
```text
# local (Windows or Linux), Node 22:
cd apps/teacher && npm ci && npm run build && npm run build:student && cd ..
cd services/backend && npm ci --omit=dev --ignore-scripts && cd ..
cd services/kiosk-agent && npm ci --omit=dev && cd ..
npm run installers:stage
npm run installers:validate
npm run dist:teacher
npm run dist:student
```
Release: push a tag `vX.Y.Z`. GitHub Actions builds Windows (.exe) and
Linux (AppImage/.deb) Teacher + Student installers, adds SHA256SUMS,
and publishes a GitHub Release; the website downloads page then shows
them automatically.

## Signing (optional, paid)
Unsigned installers work but Windows SmartScreen warns. For public
distribution buy an Authenticode certificate and set `CSC_LINK` /
`CSC_KEY_PASSWORD` GitHub secrets — the release workflow picks them up.
Not required for college lab use.

## Auto-update
Teacher and Student Kiosk use separate electron-updater channels
(`teacher` / `student`) from the same GitHub Release, so update metadata
never collides. Release workflow publishes installers, channel YAML,
blockmaps and SHA256SUMS. Kiosk checks only when no exam is active
(fail-closed on unknown state) and installs from the hidden agent when
idle; LAN-approved installer update remains an offline fallback.
