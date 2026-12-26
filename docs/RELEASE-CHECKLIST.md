# Release checklist — no one-by-one beta bugs

Every beta failure so far came from the same root causes: a version edited
in one file but not another, a tag created before CI was green, an empty
release published before its installers existed, and update status nobody
could see. This checklist + the scripts below close each hole.

## Why small fixes need a full installer (and how updates stay small)

Teacher/Student are desktop apps: any code change ships inside the
installer, so each release rebuilds the full `.exe`/`.deb`. That is how
real desktop apps work. Users do **not** re-download manually each time —
auto-update downloads only the changed parts (blockmap differential
download) in the background and installs when idle. The full file on the
website is only for first installs.

## Steps

1. **Bump once, never by hand**
   `node scripts/bump-version.js 0.1.0-beta.N`
   Updates all 8 `package.json` files, lockfiles and docs, then verifies.
   Editing a version in a single file is what broke the beta.5 tag build.
2. **Commit and wait for CI green on `main`.**
   CI runs `scripts/validate-installers.js` on every push/PR: all 8
   versions aligned, manifest consistent, updater wiring present.
   **Never create the tag before CI passes** — the tag build runs the same
   validation and will fail the same way, after wasting a release slot.
3. **Create ONE tag** `v0.1.0-beta.N` (prerelease for beta) on the green
   commit. Do not publish the release page before the workflow finishes:
   an empty prerelease is the "latest" release auto-update sees, and with
   no `teacher.yml`/`student.yml` in it, installed apps cannot update.
   If a build fails, delete the empty release **and** tag, fix on main,
   wait for CI, re-tag.
4. **Verify assets before announcing**: Teacher + Student `.exe`, `.deb`,
   AppImage, `teacher.yml`, `student.yml`, `teacher-linux.yml`,
   `student-linux.yml`, blockmaps, `SHA256SUMS.txt`. Missing Student
   AppImage (beta.4) breaks Student AppImage auto-update.
5. **Update the website manifest AND update feed after publish**:
   the same script regenerates `apps/website/public/updates/<component>/`
   (`teacher.yml`/`student.yml` + linux variants, absolute asset URLs).
   Installed apps read that feed from proctify.pages.dev — if this step
   is skipped, Downloads updates but auto-update never sees the release.
   `node apps/website/scripts/update-release-manifest.mjs v0.1.0-beta.N`
   then PR + merge. Never before publish — dead download links.
6. **Prove auto-update**: previous beta installed → tray/portal
   System Updates shows "Downloading update…" → restart → new version.
   Student PC version + update status visible in Laboratory.
   Linux `.deb` is manual by design (admin rights); AppImage auto-updates.

## Auto-update diagnostics

- Teacher: portal → System Updates → "Teacher auto-update" card shows
  installed version, channel, last status/error. Raw log:
  `updater.log` + `updater-status.json` in the Teacher app data folder.
- Student: Laboratory shows each PC's real version and update status.
- Update feed: generic provider on the public website
  (`proctify.pages.dev/updates/teacher|student/`), yml URLs pointing at
  the public GitHub release assets. Do NOT switch back to the GitHub
  provider with channel teacher/student: electron-updater matches the
  channel against the tag prerelease identifier (`beta`), so checks
  fail with "No published versions on GitHub" even on a public repo
  (beta.6 root cause, 2026-12-26; see docs/UPDATE-FEED.md).
- Teacher checks 10 s after launch, then every 15 minutes; Student
  every 15 minutes, installs only when idle/no exam.
- "Not checked yet" / empty status on Windows = restart the Teacher app
  once and re-check; an error line names the exact failure (usually an
  empty/incomplete latest release — see step 3).
