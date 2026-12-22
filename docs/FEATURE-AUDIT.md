# Feature audit — is it real, or a static button?

Verified 2026-12-22 by tracing every UI action to its backend route and
calling the live server. Method:

1. **Static trace:** every `api.*` call in the frontend (112 call sites)
   matched against backend routes (165). Result: all matched. The one
   dynamic path (`/admin/live/attempts/:id/:action`) resolves to the
   warn / extend / force-submit routes.
2. **Live smoke:** 32 representative GET endpoints called against a
   seeded server — all 200. Excel/PDF exports returned real files
   (6.6 KB / 1.5 KB), not empty stubs.
3. **Behaviour tests:** 201/202 backend tests pass, including a
   full end-to-end exam journey (`backend/tests/e2e-flow.test.js`).

## Verified working (code + live call or test)

| Area | Evidence |
|---|---|
| Admin/teacher login, RBAC, TOTP 2FA | E2E + batch tests |
| Students CRUD, import, forced password change | E2E test |
| Questions CRUD, difficulty tags | E2E + seed |
| Exams: create/publish/release/results, adaptive, practice | E2E + adaptive-flow test |
| Kiosk register/approve, seating, push to PCs | E2E test |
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
