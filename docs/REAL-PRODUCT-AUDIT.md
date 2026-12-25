# Real-product audit — Proctify vs real company apps

Patterns from VS Code / Slack / Discord / Notion-class Electron apps and
exam software. Rule: implement everything that is free; paid items get
a free alternative and wait.

| Area | Real companies | Proctify now | Gap / action |
|---|---|---|---|
| Release engineering | CI builds, signed artifacts, checksums, staged channels | GitHub Actions Windows+Linux, SHA256SUMS, beta channel | Version bump automation (release safeguards work) |
| Code signing | EV/OV cert, notarization | Unsigned; SmartScreen "Run anyway" | **Paid.** Free alternative: SHA256 verification + clear install guidance. Buy OV cert before stable/public launch |
| Auto-update | Delta download, staged rollout, rollback | electron-updater delta (blockmap), beta→beta, idle-only student install, visible status (beta.5) | Staged % rollout needs update server — **paid/hosted**; free alternative: beta channel first, stable after lab proof. Rollback: install previous release, data kept (docs/UPDATE_RECOVERY_AND_ROLLBACK.md) |
| Crash reporting | Sentry/Crashpad upload | Local `crash.log` (backend + Teacher + Student), included in diagnostics | Upload service **paid**/privacy; free: local capture + manual share, opt-in flag ready |
| Telemetry | Opt-in analytics | None collected | `telemetryOptIn` flag default OFF; no silent upload ever |
| Logging / diagnostics | "Export diagnostics" support bundle | **Added:** Teacher → System Updates → Download diagnostics (admin-only, redacted) | — |
| Support bundle | One file attach to ticket | Same diagnostics JSON | — |
| Version / About | About dialog, version everywhere | Tray version, health endpoint, **About card added** | — |
| Changelog | Public changelog page | **Added:** proctify.pages.dev/changelog (static) | Add entry per release |
| Status page | status.example.com | **Added:** proctify.pages.dev/status (static, free) | Live uptime monitoring **paid**; free: manual incident note |
| Onboarding | First-run wizard, sample data optional | First-run setup wizard, empty DB (no dummy data) | Keep: practice exam guide in setup docs |
| Accessibility | WCAG, keyboard, focus, reduced motion | Skip link, focus states, reduced-motion, semantic pages | Audit with axe in CI (free) — next batch |
| i18n readiness | Externalised strings, locale dates | English UI; dates via locale formatting in places | Extract strings before adding languages; no paid service needed |
| Backup / restore | Automatic + manual, verified restore | Daily auto-backup, restore staged→restart proven | Off-site backup is institution's choice (free: copy backup folder) |
| Data migration | Versioned migrations, pre-upgrade backup | DB migrations tested incl. existing-DB test | Add pre-migration auto-backup snapshot — next batch |
| Security updates | Dependabot, audit in CI | GitHub Dependabot/audit available free | Enable Dependabot alerts + `npm audit` CI step (free) |
| QA matrix | OS × version matrix in CI | CI: backend tests, web build, installer validation; Linux packaged proof | Windows packaged smoke test on real laptop per beta (manual, free) |
| Beta channels | Insider/beta/stable | Beta prereleases; beta builds follow beta only | Stable channel at v1.0 |
| Feature flags | LaunchDarkly etc. | **Added:** local `feature-flags.json` + env override (free) | Hosted flags **paid** — not needed offline |
| Docs / help | Help centre, in-app links | Website guide/support/security + in-app links | Keep docs updated per release |
| Uninstall data choice | Keep/remove data prompt | Data kept on uninstall (safe for exam records) | Documented; manual delete for full removal |
| Installer UX | One-click or guided, per-machine | NSIS guided, shortcuts, autostart, .deb double-click | Signing removes SmartScreen (paid, above) |

## Paid-only items (deferred, with free alternative in use)
1. Windows code-signing certificate — alternative: SHA256 + guidance.
2. Hosted crash/telemetry (Sentry etc.) — alternative: local crash log + diagnostics export, opt-in only.
3. Staged rollout server / hosted feature flags — alternative: beta channel + local flags.
4. Live status/uptime monitoring — alternative: static status page.
5. macOS notarization — no macOS lab target; revisit only if needed.

## QA matrix (per beta)
- Windows Teacher + Student on two real laptops: install, approve PC,
  mini exam, restart autostart, auto-update from previous beta.
- Ubuntu .deb Teacher + Student: install, reboot autostart, mini exam.
- Faculty Portal: publish → lab receive → results back.
- CCTV: save camera once → restart → auto-resume.
- Fresh install counts are zero; upgrade keeps data and PC identity.
