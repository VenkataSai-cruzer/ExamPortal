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
- CCTV detection: detector sources/model setup are bundled; if the model
  was not bundled at packaging time, the CCTV page guides the one-time
  setup. Python is only needed for that optional detection setup until
  an embeddable Python is bundled — exams never depend on it.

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
cd frontend && npm ci && npm run build && npm run build:student && cd ..
cd backend && npm ci --omit=dev && cd ..
cd kiosk-agent && npm ci --omit=dev && cd ..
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
