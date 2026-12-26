# Beta.12 / Beta.13 bug batch — root causes and status

Rule (Venkata, 2026-12-26): every bug has a root cause; prove it, fix the
cause, not the symptom. LAN communication is the main thing; every flow
needs a fallback like real apps. Nothing below is "proven" until observed
on the two Windows laptops.

## Observed on his laptops (beta.12/13), root cause, status

1. **Student not online after boot / "Teacher server not found"** while the
   process ran. Root: agent probed the saved Teacher address once; if
   Teacher was not up yet it fell into a UDP-discovery-only loop and never
   re-probed the saved address, and UDP replies can be firewall-blocked.
   Fix merged PR #113 (re-probe saved address every round, subnet-scan
   fallback, 2s heartbeat). Unproven on laptops.
2. **Update ready but closing the window did not install it.** Root: close
   only hid the window; install was checked only on download / 15-min tick,
   and the global update timer died with the kiosk window. Fix PR #113
   (Install update now fallback button, install 500ms after close, 30s
   retry, exam-gated). Unproven.
3. **UAC on Teacher/Student update + old all-users copy warning.** Root:
   legacy per-machine copy made NSIS elevate to remove it. Fix PR #113
   (`RequestExecutionLevel user` + force per-user install in both
   installers). The old copy itself still needs one manual uninstall;
   warning is by design until then. No-UAC unproven.
4. **"Failed to uninstall old application files" during student update.**
   Root: the detached background agent (spawned by an earlier host or the
   5-minute watchdog) keeps running from the installed exe; the host only
   kills an agent it spawned itself, so NSIS could not uninstall the
   locked old exe. Fix in this batch: both installers stop the running
   app/agent/backend and disable the watchdog before uninstalling old
   files; customInstall re-creates the tasks and restarts the agent.
5. **Laboratory needed manual refresh.** Root: 10s poll. Fix PR #113 (3s
   auto-refresh + focus refresh, paused when tab hidden). Unproven.
6. **Teacher loading logo missing (photo).** Root: `loading.html` depended
   on `icon.png` rendering in the packaged app. Fix in this batch: inline
   SVG logo, no file dependency.
7. **Stale "Ready" in student window while Teacher showed offline.** Root:
   old `status.json` shown as current. Fix in this batch: status older
   than 30s is ignored.
8. **Save and Connect button appeared dead.** Root: no feedback, typing
   overwritten by status refresh, agent never saw the saved address.
   Fix PR #113. Unproven.
9. **Teacher "up to date" dialog every restart.** Root: persisted
   `updater-command.json` replayed because last-command id reset each
   start. Fix PR #113. Unproven.
10. **Start Kiosk slow (30–60s).** Root: 5s heartbeat pull fallback, 15s
    launch retry, blank window until LAN page loaded. Heartbeat/retry
    fixed PR #113; instant loading screen is PR #116. Unproven.
11. **Second Start Kiosk white screen (video).** Root: launch-retry
    reloaded the same URL, superseding the in-flight load (ERR_ABORTED),
    retry loop flashed white. Fix PR #116. Unproven.

## Beta.12 code lost in the v2 revert (not bugs observed, features to re-add carefully)

PR #106 audit batch 3 was reverted when beta.11 code was re-released as
2.0.0-beta.1: per-lab package rows + Supabase migration (never applied
live), exam identity on rename/republish, seating stability on re-receive,
import-conflict UI, End Exam flush acknowledgement. Re-add one by one with
regression tests; do not bulk-reintroduce. Remaining audit P1 list:
faculty labels, CCTV retry, import resume, old-copy flag in Laboratory.

Re-added since: End Exam flush acknowledgement + seating stability on
re-receive (with regression tests in
`services/backend/tests/end-flush-seating-stability.test.js`).
Seating preservation keys on the existing title+subject+class exam
match; exam identity on rename/republish is still NOT re-added, so
renaming a draft before republish still creates a new lab exam.
Still lost: per-lab package rows + Supabase migration, exam identity,
import-conflict UI. Unproven on two laptops/lab until observed there.

## Audit P1 follow-up (investigated in code, one batch)

- **Faculty labels — real gap, fixed.** Teacher exam list showed
  subject/class but never which faculty the exam belongs to, although
  `faculty_subjects` already maps subject → faculty. Exam list/detail now
  carry `faculty_label` and the Exams page shows/searches it; Settings →
  Add Faculty inputs also had placeholder-only labels, now real labels.
- **CCTV retry — already handled, no change.** Detector crash auto-restart
  with backoff (`nativeDetector.scheduleRestart`, count resets after 60s
  uptime), auto-resume retry every 60s (`resumeNativeDetection`), camera
  reconnect backoff and event-post retry queue in the detector, Start
  detection fallback in UI. Covered by `cctv-native-unit.test.js`.
- **Import resume — real gap, fixed.** Student-import wizard resumed, but
  the universal students/questions preview (`ImportPreview`) kept rows and
  hand edits only in memory: navigate/refresh/restart lost them. Unsaved
  preview now persists on the Teacher PC (7 days, per kind + target),
  resumes with a visible notice, and clears on Save/Cancel/new file.
- **Old-copy flag in Laboratory — real gap, fixed.** Only the installer on
  that PC warned about the old all-users copy; Teacher had no idea which
  PCs still had it. Agent now reports `legacy_copy` on register/heartbeat,
  backend stores it, Laboratory flags the PC (badge + count + reason) and
  the flag clears itself once the old copy is uninstalled.

## Proof still needed on two laptops (one batch)

Student boots before Teacher → online by itself; Laboratory auto-refresh;
Teacher Update-all pushes student update; student Install update now
fallback; update installs with no UAC and no old-files error; loading logo
visible; Start Kiosk first and second time opens lobby fast, no white;
full cycle lobby → exam → submit → close → results.
