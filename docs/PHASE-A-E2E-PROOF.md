# Phase A4 — end-to-end proof

Date: 2026-12-22. Branch: `fix/phase-a-audit`.
Fresh data dir, server on port 3120, discovery disabled for the sandbox.

## 1. Automated journey tests (6/6 pass, 8.7s)
- `e2e-flow`: admin login → teacher created + RBAC blocked from backup →
  class/subject/student/questions → exam publish/release → kiosk register/
  approve/seating/push → student login, forced password change blocks start
  until changed → start (no answer key in payload) → autosave → tab-switch
  flag in live grid → teacher warn + extend → CCTV phone alert in same feed →
  submit 4/4 → results publish → item analysis → certificate → public verify
  `valid:true, signature_valid:true` → audit chain valid → backup created.
- `agent-launch`: simulated student PC receives `kiosk:start` with assignment
  token the moment teacher publishes.
- `publish-launch`: nothing opens before publish; publish opens kiosk on all
  systems; preflight readiness; unpublish closes kiosks.
- `faculty-scope` (2 tests): assigned teacher scoped to own subject across
  exams/questions/live/results/reports/certificates/seating/kiosks; admin
  unrestricted.

## 2. Fresh install + demo seed (4.6s)
Health `ok`, seed created III CSE-A, Data Structures, 30 students
(22B91A0501–0530), 18 DSA questions, normal + adaptive exams published.
Readiness checker: Node/LAN/server/admin/subjects/audit/CCTV PASS;
discovery FAIL (disabled by env in sandbox), 0 PCs registered/approved
(expected before agents connect) — each FAIL prints its fix.

## 3. Faculty journey on the fresh server (live API)
Admin login → create faculty `dsa.ravi` (201, temp password issued) →
assign Data Structures (200) → faculty login (200) → faculty sees only
`[Data Structures]`.

## 4. Lab simulation, 30 students (23.6s, PASSED)
30 PCs registered + approved, exam pushed 30/30, login+start wave 17.4s,
300 autosaves, crash-resume same attempt with 10/10 answers kept, live grid
30/30 writing, 3 tab-switch flags, teacher warning + extra time OK,
30/30 results, all scores perfect, certificates generated, audit chain
valid (315 entries). Requests 661, p50 37ms, p95 2054ms, max 5080ms
(1.5-CPU sandbox; lab server will be faster).

## 5. Closing steps (live API)
Item analysis 200; 30 certificates listed; public verify
`valid=true, signature_valid=true`; audit chain `{valid:true, checked:319}`;
backup created `cbt-backup-2026-12-22T17-12-34-610Z.db` (610,304 bytes)
and listed.

## Honest gaps (not provable in this environment)
- Browser click-through + screenshots: no Chromium/Playwright here.
  UI proof still needs a real browser run / Venkata's screenshots.
- Windows Electron kiosk lockdown (Alt+Tab, always-on-top) needs a lab PC.
- 2 lab cameras + Frigate detection needs lab hardware / home phone test.
- UDP auto-discovery on the real lab network (sandbox blocks UDP).
- Real seat-count load on the actual lab server.
