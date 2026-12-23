# Proctify — Secure Adaptive Digital Assessment (Website)

Download-only website for **Proctify**, the offline LAN examination system
for college labs. This site has only:

- Project details (Batch 16A, MVGR CSE, team and guide)
- LAN installer downloads (latest GitHub Release of the LAN repo,
  auto-updating installed apps — docs/AUTO-UPDATE.md)
- Lab setup guide (`/setup`): server on the teacher PC, kiosk on student PCs
- Legal pages and contact (proctify.support@gmail.com)

There is **no online exam mode**: no faculty/student login, no cloud
database, no student join. Current focus is finishing the LAN system end to end. Online mode may
come later; this website is download/setup only for now.

This website is part of the ExamPortal (Proctify LAN) repository, in the
`website/` folder — no separate website repo. The LAN system is the rest of
this repo (`backend/`, `frontend/`, `electron-student/`).

## Run / deploy

```bash
cd website
npm install
npm run dev     # local
npm run build   # website/dist/
```

**Cloudflare Pages** (connect this GitHub repo):
- Root directory: `website`
- Build command: `npm run build`
- Build output directory: `dist`

No environment variables are required. Optional privacy-friendly analytics
is off by default (docs/ANALYTICS.md, `.env.example`).

Before public launch: set the production domain in `public/robots.txt` and
`public/sitemap.xml`, and fill legal placeholders (effective date, city/state,
licence choice).
