# Proctify installers

One repo, one codebase (`apps/` + `services/`), two apps — Proctify
Teacher and Student Kiosk — each built for Windows and Linux from the
same source. No separate Windows/Linux folders or repos. Labs are
homogeneous: a Windows lab installs the two Windows `.exe` files, a
Linux lab installs the two Linux `.deb` files (Ubuntu/Debian/Mint
family; AppImage is the alternative for other Linux systems). The same
exam package works in either lab. Faculty and students install nothing
else — no Node, Python or Docker by hand.

## Windows Lab vs Linux Lab (simple install)
- **Windows Lab:** download Teacher `.exe` + Student Kiosk `.exe`,
  install Teacher on the teacher PC, Student Kiosk on every student PC.
- **Linux Lab:** download Teacher `.deb` + Student Kiosk `.deb`,
  double-click each file to install (the software installer resolves
  dependencies, including Python for CCTV on the Teacher PC) — no
  terminal. `.deb` is primary because it installs like a normal app,
  appears in the menu, and needs no "allow executing" step; AppImage
  needs that permission step, so it is Advanced/alternative only.
- Both: finish Teacher first-run once, approve each student PC once in
  Laboratory. Teacher and the hidden student agent then start
  automatically at login (Windows login item/scheduled task; Linux
  `~/.config/autostart` entry written by the app itself).

## Proctify Teacher (one teacher/server PC)
- Bundles backend + production dependencies, admin/student web apps,
  a Node 22 runtime, and the native CCTV detector + its setup script.
- First run: institution name, admin username/password, port. Data
  (database, `.env`, certificates) lives in the app-data folder and is
  **preserved on uninstall/reinstall**; data from the old
  "ExamPortal Server" install is copied over automatically.
- Real desktop app: double-clicking **Proctify Teacher** opens the
  dashboard in its own app window (not the browser). Closing the window
  hides it to the tray and the lab server keeps running for kiosks and
  the mobile companion; tray **Quit** stops it. Login autostart stays
  hidden in the tray. Tray also has **Copy mobile address** (open that
  `https://<teacher-IP>:3000` on a phone on the same Wi-Fi/LAN) and an
  advanced **Open in browser** fallback.
- CCTV detection: verified model is bundled at packaging time. CCTV page
  Start detection sets up automatically on first start: it creates the
  detector environment in writable app data (installing Python 3.12 via
  winget on Windows if missing; on Linux the `.deb` already depends on
  `python3` + `python3-venv`, so they arrive with the install), installs
  OpenCV and verifies the model. No terminal/Docker/manual Python
  steps; exams never depend on it.

## Proctify Student Kiosk (every lab PC)
- Bundles the kiosk + background agent and its dependencies.
- Starts the hidden agent (`--agent`) at login — Windows scheduled
  task/login item, Linux autostart entry the app writes itself; the
  agent auto-discovers the teacher server on the LAN, registers the
  PC, and opens the fullscreen kiosk only when the teacher starts it.
- Share the single installer file over the LAN/USB to all lab PCs;
  approve each PC once in the teacher's Laboratory page.
- Uninstall removes the Windows task and preserves device identity
  data. On Linux the leftover autostart entry is skipped automatically
  (`TryExec` points at the removed binary) and is refreshed on reinstall.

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
Beta release: versions are aligned at `0.1.0-beta.8`. When the owner
approves, push ONE tag `v0.1.0-beta.8` (tag must match `package.json`
versions exactly). The workflow publishes it as a GitHub
**prerelease**; the website Downloads page lists prereleases labelled
**Beta release**, and beta installs auto-update only to newer beta
releases (stable builds never see prereleases). Draft notes:
`docs/BETA-RELEASE-NOTES.md`. A later stable release bumps versions
to `0.1.0` and tags `v0.1.0`.
Release: push ONE tag `vX.Y.Z`. GitHub Actions runs the Windows and
Linux jobs from this one repo and publishes ONE GitHub Release with
Teacher Windows `.exe`, Student Windows `.exe`, Teacher Linux `.deb` +
`.AppImage`, Student Linux `.deb` + `.AppImage`, update metadata
(`teacher.yml`/`student.yml` + blockmaps) and `SHA256SUMS.txt`. Asset
names are `Proctify-Teacher-<version>-<os>-<arch>.<ext>` and
`Proctify-Student-Kiosk-<version>-<os>-<arch>.<ext>`; the website
Downloads page groups them as **Windows Lab** / **Linux Lab**
automatically, with AppImage under Advanced. No tag is created until
the owner approves the first release.

## Signing (optional, paid)
Unsigned installers work but Windows SmartScreen warns. For public
distribution buy an Authenticode certificate and set `CSC_LINK` /
`CSC_KEY_PASSWORD` GitHub secrets — the release workflow picks them up.
Not required for college lab use.

## Windows install scope (per-machine, deliberate)
Both Windows installers are per-machine (`perMachine: true`), so an
update shows one UAC prompt. Per-user was evaluated for beta.9 and
rejected as an unsafe silent migration: Teacher's installer adds the
private/domain firewall rules for the lab server (needs elevation;
without them kiosks cannot connect), and Student's installer registers
the agent in HKLM Run so it starts for every lab account, including a
dedicated student login different from the installing admin. A per-user
build would install beside the per-machine copy, leave the old HKLM
autostart pointing at the old version, and break those two behaviours.
Revisit only with a tested migration (elevated removal of the old
per-machine install + firewall/autostart replacement) on a real
Windows lab PC — do not flip `perMachine` alone.

## Auto-update
Teacher and Student Kiosk use separate electron-updater channels
(`teacher` / `student`) from the same GitHub Release, so update metadata
never collides. Release workflow publishes installers, channel YAML,
blockmaps and SHA256SUMS. Kiosk checks only when no exam is active
(fail-closed on unknown state) and installs from the hidden agent when
idle; LAN-approved installer update remains an offline fallback on
Windows. Honest Linux limit: electron-updater supports AppImage only,
so a `.deb` install never starts the updater (no error loop) — it
updates by installing the new `.deb`, data preserved. The kiosk LAN
update likewise only auto-installs the Windows `.exe`; a Linux kiosk is
never offered a Windows installer.

Lab day checklist: [LAB-HANDOVER.md](LAB-HANDOVER.md).
