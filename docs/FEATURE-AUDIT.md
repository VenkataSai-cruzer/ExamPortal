# Feature audit — is it real, or a static button?

Verified 2026-12-22 (second pass, after the design-system migration) by
tracing every UI action to its backend route and running the suites.
Method:

1. **Static trace:** all 129 `api.*` call sites in the frontend were
   matched against a normalized inventory of the backend's 167 routes
   (mount prefixes resolved, interpolated ids treated as params).
   All matched. The one dynamic path
   (`/admin/live/attempts/:id/:action`) resolves to the existing
   warn / extend / force-submit routes. This pass caught a real dead
   button — Seating's plan Delete called a route that did not exist —
   now implemented (draft plans delete, locked plans are kept) and
   covered by tests. Every `<Link>`/command-palette target resolves to
   a defined route, and both export `window.open` URLs have routes.
2. **Suites:** 207 tests, 206 pass, 1 environment skip (UDP loopback
   unavailable on some Windows hosts — the discovery test proves the
   responder is reachable before skipping). Along the way the suite
   exposed and we fixed a genuine regression: forced first-login
   password change was no longer enforced server-side. Test spawns now
   strip TLS env switches, so `npm test` is green even when the
   operator's `.env` enables HTTPS.
3. **Behaviour tests:** the suites include a full end-to-end exam
   journey (`backend/tests/e2e-flow.test.js`) and adaptive-flow,
   kiosk-device binding, seating class-match, publish-launch and
   CCTV-event coverage.

## Verified working (code + live call or test)

| Area | Evidence |
|---|---|
| Admin/teacher login, RBAC, TOTP 2FA | E2E + batch tests |
| Students CRUD, import, forced password change | E2E + batch tests (enforcement restored server-side this pass) |
| Questions CRUD, difficulty tags | E2E + seed (difficulty editable in the UI since this pass) |
| Exams: create/publish/release/results, adaptive, practice | E2E + adaptive-flow test |
| Kiosk register/approve, seating, push to PCs | E2E test (plan delete for drafts also covered) |
| Student exam: start, autosave, tab-switch, submit, scoring | E2E test |
| Live monitoring, projector, warn/extend/force-submit | E2E + batch tests |
| CCTV camera CRUD, events, Frigate webhook/poller | cctv-events test |
| Results, item analysis, regrade, Excel/PDF export | Live smoke + batch test |
| Certificates: issue, PDF, signed verify, public key | E2E + cert-signing tests |
| Reports: summary/by-subject/by-class/leaderboard/attendance | Live smoke |
| Settings: profile, password, 2FA, classes/subjects | Live smoke |
| Backup create/list/download, restore validation | E2E + RBAC tests |
| Activity log + hash-chain verify | Batch test (tamper detected) |
| Retention policies, staff management, releases list | Live smoke |
| LAN auto-discovery, TLS | Unit tests (UDP/live cert) |
| Command palette, modals, empty/skeleton states | Build + code |

## Real but needs your environment to prove

- **Frigate AI detection** — needs your 2 lab cameras + Docker host.
- **Electron kiosk lockdown** — needs a Windows lab PC.
- **Kiosk fleet updates** — needs Windows PCs and a release build.
- **Auto-discovery** — needs your lab network (UDP broadcast).
- **OpenAI question generation** — optional, needs an API key + internet;
  cloze/PDF generation work offline.
- **Projector fullscreen** — browser-dependent, falls back to windowed.

## Known not-yet (from docs/PRODUCT-AUDIT.md)

Signed Windows installers, load-test capacity number, accessibility
audit with assistive tech, seat preflight checklist, setup wizard,
README screenshots. Nothing in the UI pretends these exist.
