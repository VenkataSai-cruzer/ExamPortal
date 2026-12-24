# Full E2E Audit — 24 Dec 2026

Scope: website, Faculty Portal, Teacher, Hybrid, Kiosk, import, CCTV, installers/release, security, docs. Project only.

## Fixed in feat/full-e2e-polish
- Website FAQ Expand-all crash (controlled details -> buttons), guide table mobile scroll cue, opaque sticky header, contact inline validation + mailto race.
- Faculty Portal: alias resolution, sync errors rethrown (no false success), local-only rows uploaded, paginated fetch, batched push, auth sign-out/user-switch/OAuth errors, cache+package-key cleared on sign-out, draft validation, publish latest draft + package dedupe, key-regeneration confirm, strict results passed/CSV injection/replace confirm, unsigned/self-asserted results rejected; lab packages now carry HMAC when CBT_SYNC_PACKAGE_KEY set.
- Teacher/backend: RBAC meta/student/cert-template/generation/seating-delete, DB role wins, TOTP setup no longer disables 2FA, legacy publish/release/unrelease state guards, publish-results/certificates ended-only, cert reissue restores on failure, readiness question count, hybrid import preserves student class/active + updates all question fields + clears snapshot, student submit flushes pending + per-question descriptive timers + stale save kept pending, security test distinct hostname, test spawn env pinned.
- CCTV/installers: detector setup paths services/detector, detector stop on shutdown, expected_people null clears, Frigate config untracked/example + localhost bind + no privileged, security headers website/portal, downloads allowlist/cache/checksum/SmartScreen + no false auto-update claim, electron-updater dependency, installer excludes dev scripts, release test/version/prerelease/permissions gates, CI website/portal/detector/validate.

## Manual user steps (exact, in order)
1. Push patch branch, merge, pull main on Windows. Rebuild teacher: `cd apps\teacher; npm run build; npm run build:student`. Restart backend + kiosk agent.
2. Laboratory: confirm one online PC, assign PC-001 Row 1 Seat 1 if missing.
3. Faculty Portal: Gmail login, Labs create pairing code, paste setup block into lab `services/backend/.env`, restart backend. Publish package (same package key), lab Hybrid Sync Pull, readiness READY, Start Kiosk (lobby screenshot), Start Exam, answer, submit, End, Results PDF/Excel, certificate verify, Push results, portal Results refresh.
4. Import: Students + Questions upload real PDF/Excel, preview below, edit one row, save, counts match.
5. CCTV: Python 3.12 PATH, `powershell -ExecutionPolicy Bypass -File .\scripts\setup-native-detection.ps1` must end ready:true, IP Webcam `/video`, Test/Save Camera 1, Start detection, panel ON frames/fps/persons, walk + phone alert snapshot. Quit Teacher, Task Manager no orphan python.
6. Release: only after above, tag version matching package.json versions, watch GitHub Actions, install Teacher+Kiosk on clean Windows PC, uninstall/reinstall data preserved, website downloads + SHA256 verify.
7. Lab one-shot: readiness checker, Normal + Toast seating PDF, spare PC reassign, pause/resume, descriptive marking, 2 RTSP cameras, load at real seat count.

## Remaining limits
- Windows NSIS/SmartScreen/scheduled-task, real RTSP cameras, live Supabase RLS, Android detection accuracy, mobile visual: need user/lab proof.
- Detector model/Python not yet bundled in installer; setup script still required until embeddable Python+model bundled in release CI.
- No LICENSE yet: owner must choose before open-source; website correctly says not yet open source.
- DB files in old git history (commit 1ad6615) need sensitivity assessment before public open-source; purge only with owner approval.

## Final product pass
- Separate Teacher/Student electron-updater channels; release publishes YAML/blockmaps/checksums; kiosk update fail-closed during/unknown exam state.
- One-click CCTV detector setup, writable runtime, verified model bundled at packaging.
- Duplicate published-package versions collapse to latest in lab dropdown.
- Explicit empty/too-small question pools rejected.
- Website route scroll/hero contrast/guide table cue/download labels/sticky bar and Faculty Portal Google wording polished.
- Versions aligned at 1.0.0. Windows NSIS and live camera/update still require first release + Windows/lab proof.
