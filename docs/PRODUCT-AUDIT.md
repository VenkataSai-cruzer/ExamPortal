# Product audit — ExamPortal vs real examination platforms

An honest comparison against how established platforms (Respondus,
ExamSoft/Turnitin, TCS iON, Mercer|Mettl, Proctorio) are built, what
ExamPortal already matches, and what still separates it from a commercial
product. Written so gaps are visible rather than hidden.

## Where ExamPortal already matches real products

| Area | Status |
|---|---|
| Answer key never reaches student devices; server-side scoring | ✅ |
| Device binding + seating assignment (student ↔ specific PC) | ✅ |
| Locked kiosk, tab-switch flags as evidence, human review | ✅ |
| Offline resilience: answer queue, crash/reconnect recovery | ✅ |
| Role separation (admin vs teacher), audit/activity log | ✅ |
| Live invigilator grid + projector mode | ✅ |
| Adaptive difficulty with weighted scoring | ✅ |
| Signed, verifiable certificates (Ed25519, offline-verifiable) | ✅ |
| AI CCTV alerts (person / cell phone) via local Frigate | ✅ |
| TLS on the LAN, auto-discovery, forced password change | ✅ |
| CI running the full test suite; student bundle regression guard | ✅ |
| Backups with restore validation; kiosk fleet updates + rollback | ✅ |

## Gaps a real company would still close

### Trust & security
- **Signed installers/updates** (Authenticode + pinned update key). The
  kiosk update path is the weakest link today.
- **Two-factor authentication** for admin accounts; shorter, revocable
  faculty sessions.
- **Hash-chained audit log** so tampering with history is detectable.
- Independent **security audit / penetration test** before handling
  high-stakes exams; a published disclosure policy exists (SECURITY.md).
- Windows **Assigned Access / Shell Launcher** deployment guide for
  OS-level lockdown beneath the kiosk.

### Reliability & operations
- **Load testing** at 2× expected seats and a documented capacity number.
- **Dry-run / practice exam** mode and a seat preflight checklist.
- Tested **backup-restore drill** and update freeze/rollback runbook.
- Structured logging + a status page (health endpoint exists; no UI yet).
- Question/exam **snapshotting at release** so mid-exam edits can never
  affect a running attempt (freeze guards exist; snapshots are stronger).

### Product & UX
- **Accessibility**: keyboard-only exam flow, screen-reader labels,
  extra-time accommodations inside the kiosk (WCAG audit not yet done).
- **Item analysis** (difficulty/discrimination per question) and an
  answer-key correction + regrade workflow.
- Teacher controls in Live Monitoring: warn student, extend time,
  force-submit — with mandatory reasons.
- First-run **setup wizard** (school profile, first class, first exam)
  instead of empty screens; demo seed exists as a stopgap.
- Screenshots/demo video in the README; a public roadmap.
- Internationalisation (UI strings are English-only).

### Scale (only if it outgrows one lab)
- Multi-lab/multi-tenant, SSO/LMS integration (LTI), cloud sync —
  deliberately out of scope for the offline single-lab design.

## What "AI-generated" tells were fixed in this pass

- Product name was inconsistent (browser title said "CBT", repo says
  ExamPortal) → unified branding, favicon, meta description.
- UI loaded Google Fonts — an offline product must not depend on the
  internet → system font stack.
- A duplicated route, no error boundary (blank screen on crash), and
  unknown URLs silently redirecting → fixed with a real 404 page.
- No changelog, no demo data, health endpoint without a version →
  added CHANGELOG.md, `scripts/seed-demo.js`, version reporting.
- Reduced-motion and print styles for reports/results.

Remaining tells to watch: generic Tailwind look without a distinctive
brand, `any` types in parts of the frontend, and no design system
documentation. The fix is iteration with real users, not more features.
