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

## Windows install scope (per-user, deliberate)
Both Windows installers are per-user (`perMachine: false`,
`allowElevation: false`, enforced by `scripts/validate-installers.js`),
so installing and silent auto-update need no admin rights — lab and
faculty accounts are usually standard users, and a per-machine update
demands a UAC approval nobody in the lab can give, so it never lands.
This supersedes the beta.9 per-machine decision; the trade-offs that
decision flagged are handled, not ignored:

- **Student autostart** is HKCU Run + a per-user scheduled task, and
  the app re-registers its login item on every launch. Install while
  logged in as the lab/student account that writes exams; any account
  that opens the kiosk once gets the hidden agent at its next login.
- **Teacher firewall rules** (`netsh advfirewall`, private/domain)
  are best effort: they apply when the installer runs elevated and
  fail harmlessly otherwise, leaving the normal Windows first-launch
  prompt on the private network. Approve that prompt once, or no
  kiosk can connect.
- **Migrating a PC with the old per-machine copy:** the installer
  removes the old all-users copy automatically — silently when it
  already runs elevated, otherwise with one UAC prompt (Yes removes
  it for good, so its HKLM autostart cannot keep launching the old
  version). Declining that prompt is remembered and never asked
  again; the install continues and Teacher > Laboratory flags the PC
  as still having the old copy. No warning dialog, and nobody has to
  uninstall anything by hand in Settings > Apps. Exam data and
  device identity live in the user profile and are kept.

## Auto-update
Teacher and Student Kiosk use separate electron-updater channels
(`teacher` / `student`) from the same GitHub Release, so update metadata
never collides. Release workflow publishes installers, channel YAML,
blockmaps and SHA256SUMS. Teacher update restart is blocked while an
exam is live in the lab (checking/downloading is not). Kiosk installs
only when idle: a live exam or any open window blocks it, but if the
Teacher is unreachable and no window is open it fails open so a
downloaded update is not stranded forever; LAN-approved installer
update remains an offline fallback on
Windows. Honest Linux limit: electron-updater supports AppImage only,
so a `.deb` install never starts the updater (no error loop) — it
updates by installing the new `.deb`, data preserved. The kiosk LAN
update likewise only auto-installs the Windows `.exe`; a Linux kiosk is
never offered a Windows installer.

Lab day checklist: [LAB-HANDOVER.md](LAB-HANDOVER.md).
