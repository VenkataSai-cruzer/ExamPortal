# Phase A audit — what is static, broken, half-done, or useless

Date: 2026-12-22. Base: merged main + lab-readiness commit.
Method: route trace (126 frontend calls vs 167 backend routes), placeholder
grep, full test suite, both builds, UI-coverage check per backend feature.

## Verified working
- Backend tests: 205 pass, 0 fail, 1 skipped (UDP discovery, sandbox-blocked).
- Admin + student builds pass; student bundle contains no admin strings.
- Every frontend API call resolves to a real backend route (1 dynamic
  live-control pattern resolves to warn/extend/force-submit).
- No TODO/FIXME/coming-soon/lorem/mock data, no empty click handlers,
  no console.log in frontend.

## Half-done: backend exists, no UI — FIXED 2026-12-22 (Phase A3)
1. ✅ **Item analysis + answer-key regrade** — API only. Teacher cannot see
   facility % or fix a wrong key from the app.
2. ✅ **Certificate templates** — full CRUD API, zero UI. Templates unusable.
3. ✅ **Audit chain verify** — API only; no "verify audit log" button.
4. ✅ **Attendance report** — API only.
5. ✅ **Student force-logout, exam attempt reset** — API only.
6. ✅ **Seating reassign/regenerate/resume** — API only (regenerate string in
   Certificates.tsx is certificate regeneration, not seating).
7. ✅ **Results PDF export** — already wired in Results page (audit correction); verified.

## Broken / inconsistent — FIXED 2026-12-22
8. ✅ **Faculty subject scoping incomplete** — exams/questions/live are scoped,
   but results, reports, certificates, seating, kiosks routes have no
   facultyScope check: an assigned teacher can still reach other subjects'
   results/certificates via API.
9. ✅ **42 `any` types** in frontend TSX — type safety holes.
10. ✅ **No first-run setup wizard** — fresh install lands on empty dashboard
    (checklist exists; guided college→section→faculty→exam flow does not).

## Useless / decide keep-or-remove
11. Legacy scripts in backend/scripts/legacy (documented, unsupported).
12. Sessions (academic) API partially wired; check real usage in Settings.
13. Kiosk update path unsigned — weakest security link, needs signing plan.

## Not provable here (needs lab/hardware)
- Electron Windows lockdown, Alt+Tab behaviour.
- 2 lab cameras + Frigate, UDP discovery on lab network.
- Real seat-count load on lab server, screenshots of rendered UI.

## Fix order (Phase A3)
1. Faculty scoping for results/reports/certificates/seating/kiosks + tests.
2. UI for item analysis + regrade (Results page).
3. UI for audit verify, attendance, force-logout, attempt reset, seating
   reassign, results PDF export.
4. Certificate templates UI or remove API (decision).
5. Reduce `any` types in touched files.
6. First-run setup wizard.

## Resolution (Phase A3, branch fix/phase-a-audit)
- Faculty scoping applied to results, reports (incl. summary/export),
  certificates, seating, kiosk start/stop; regression tests added.
- UIs added: item analysis + regrade (admin-only fix-key), certificate
  templates CRUD/activate/preview, audit-chain verify, attendance report,
  student force-logout, seating regenerate/reassign/resume. Attempt reset
  already existed as Results → Reset; PDF export already existed.
- First-run setup wizard on dashboard (college → section → subject/faculty
  → first exam), skippable.
- `any` types reduced in touched files (42 → 40; no risky mass refactor).
- Remaining by design: legacy scripts (documented), unsigned kiosk updates
  (needs signing certificate decision), lab-only validation items above.
