# Auto-update feed

## Root cause of "No published versions on GitHub" (beta.6, 2026-12-26)

The repository is **public** and `teacher.yml`/`student.yml` download
unauthenticated — visibility was never the problem. The bug was the
electron-updater **GitHub provider channel matching**: with
`allowPrerelease`, it only accepts a release whose tag prerelease
identifier equals the configured channel. Our channels were `teacher`
and `student`, our tags are `v0.1.0-beta.N` (identifier `beta`), so no
release ever matched and every check failed with
`ERR_UPDATER_NO_PUBLISHED_VERSIONS`. Reproduced locally with the exact
shipped electron-updater 6.3.9 against the live repo.

## Feed design (free, no secrets, no new account)

- Provider: **generic**, channel `teacher` / `student`.
- Channel files are static files on the existing Cloudflare Pages site:
  - `https://proctify.pages.dev/updates/teacher/teacher.yml`
  - `https://proctify.pages.dev/updates/teacher/teacher-linux.yml`
  - `https://proctify.pages.dev/updates/student/student.yml`
  - `https://proctify.pages.dev/updates/student/student-linux.yml`
- Installer/blockmap URLs inside the yml are absolute public GitHub
  release asset URLs, so the large files stay on GitHub Releases
  (Pages has a per-file size limit) and differential blockmap download
  keeps working (`<installer>.blockmap` next to the installer).
- `/updates/*` is served `Cache-Control: no-cache` so a new release is
  seen on the next check, not after a CDN cache expiry.
- No token or secret is shipped in the app; everything is public.

## Per-release step (same script as Downloads manifest)

After the release workflow publishes assets:

```bash
node apps/website/scripts/update-release-manifest.mjs teacher-v0.1.0-beta.N
# or student-v..., or legacy unified: v0.1.0-beta.N (both components)
```

This regenerates the Downloads manifest block **and** the component's
feed yml from the release's own channel files. PR + merge; Cloudflare
Pages deploys the website and feed together. Skipping this step means
Downloads updates but auto-update never sees the release — the release
checklist treats it as mandatory, and `scripts/validate-installers.js`
fails CI if a feed file is missing or has relative URLs.

## Migration

- Beta.6 and earlier have the broken GitHub-provider config baked in;
  they cannot auto-update to beta.7. One manual install of beta.7
  (Teacher + Student) is required — data and PC identity are kept.
- Beta.7+ reads the generic feed: Teacher shows the in-app update
  banner / System Updates controls; Student PCs update from Laboratory
  (Update all / per-PC) or their 15-minute idle check, with version and
  update status reported back to Laboratory.
- Proof required before claiming it works: beta.7 installed → beta.8
  published + feed updated → update arrives in-app on both laptops with
  no manual download. Until that is observed, auto-update is unproven.
