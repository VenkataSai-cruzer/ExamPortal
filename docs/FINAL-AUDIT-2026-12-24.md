# Proctify final audit — 2026-12-24

## Proven in this environment
- Backend suite: 354 tests, 349 pass, 1 skipped before fixes; the only failures were
  service-scripts (2 fail + 2 timeouts) caused by stale pre-restructure paths.
  After the path fix, service/kiosk/agent suites pass 22/22.
- Exam creation, seating (Normal/Toast), kiosk lobby/open commands, student
  login/start, autosave, crash-resume, pause/resume, descriptive marking,
  submit, results PDF/Excel, certificates, hybrid publish/pull/push
  simulation, import preview/save, CCTV mock/native unit tests: covered by
  the backend suites above.
- Lab simulation (fresh server, 30 students): seating/push 30/30, concurrent
  login+start, 300 autosaves, crash-resume 10/10 answers, live grid 30/30,
  flags, warning/+time, results 30/30, certificates 30/30, audit chain 202,
  p95 108ms.
- Detector unit tests: 14/14. Installer validation: all checks pass.
- Builds: website, Faculty Portal, Teacher admin, Teacher student bundle
  (+ student-bundle guard) all pass.
- UI code audit: no empty onClick / dead "#" links found; routes verified for
  website (15), Teacher admin/student, Faculty Portal tabs; scroll rules
  (route scroll-to-top, admin internal scroll, table internal scroll),
  animations/transitions and reduced-motion checked.

## Bugs fixed in this audit
- Deployment service/launcher/kiosk-installer/agent still pointed at old
  `backend/`, `kiosk-agent/`, `electron-student/` paths after restructure —
  server service could not start. Fixed to `services/backend`,
  `services/kiosk-agent`, `apps/student-kiosk`.
- Teacher Sync used `#/admin/...` hash links (broken under BrowserRouter);
  Live Monitor CCTV link forced full reload. Both now router links.
- Website: mobile menu Escape/outside-click/scroll-lock/animation/labels;
  table sideways hints; downloads check feedback + forced re-check; cookie
  discard/confirmation; FAQ clear/count/disabled states + animated answers;
  contact first-error focus + editable subject; setup button label;
  sticky bar safe-area; 44px tap targets; disclosure animation.
- Faculty Portal: sign-in help block/links, mobile layout, table hints,
  tap targets, reduced-motion.

## Unproven until laptop/lab
- Windows NSIS install/uninstall, SmartScreen, scheduled tasks, Electron
  kiosk lockdown on real lab PCs, auto-update from a real release.
- Real CCTV cameras (RTSP), Android IP-webcam detection alerts on hardware.
- Live Supabase migration + pairing/pull/push against production project.
- First GitHub Release downloads; full-lab load on lab hardware/network.
