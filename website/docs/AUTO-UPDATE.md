# LAN downloads + auto-updates

The website's download section reads the latest GitHub Release of
`VenkataSai-cruzer/ExamPortal` (public API, no token) and lists its installer
assets automatically. Publishing a release is the only step — the website
never needs editing for a new version.

## Release flow (LAN repo)
1. Bump version in the Electron apps (`electron-server`, `electron-student`)
   using semver: `MAJOR.MINOR.PATCH` (e.g. `1.2.0`).
2. Tag `v1.2.0` and push. Release CI builds installers on Windows/macOS/Linux
   and uploads them + `latest.yml` update metadata to the GitHub Release.
3. Website download section shows the new version within minutes.

## Auto-update in installed apps (electron-updater)
- Both LAN apps bundle `electron-updater` with the GitHub provider
  (`publish: { provider: 'github', owner: 'VenkataSai-cruzer', repo: 'ExamPortal' }`).
- On startup (and every few hours) the app checks the latest release,
  downloads the update in the background, and installs on next restart —
  never mid-exam: check `examInProgress` and defer restart until idle.
- Student kiosk: same, but silent; agent restarts kiosk after update.
- Rollback: publish a higher patch version; never delete a release students
  may already have (updater only moves forward).

## Signing note
Windows SmartScreen warns on unsigned installers ("unknown publisher",
Run anyway). Fine for college pilot; a code-signing certificate removes the
warning for public distribution. macOS needs notarisation for smooth install.
Auto-update integrity relies on the release metadata hashes electron-updater
verifies; keep GitHub account 2FA on — whoever can publish a release can
push code to every lab PC.
