# Proctify — Secure Adaptive Digital Assessment (Website)

Public marketing site for **Proctify**, the hybrid examination system for
college labs: faculty prepare anywhere in the Faculty Portal, publish an
exam package, the lab pulls it down (internet only for sync), automatic
Normal/Toast seating and readiness checks run locally, students write
offline in locked kiosks, and results sync back. There is **no online
student mode**.

Pages: landing (`/`), hybrid guide (`/guide`), downloads (`/downloads`),
lab setup (`/setup`), support & FAQ (`/support`), contact (`/contact`),
legal pages, and a Faculty Portal placeholder (`/faculty`).

## Faculty Login

The Faculty Portal is a **separate application**. Faculty Login is a plain
anchor (full navigation) to `VITE_FACULTY_PORTAL_URL`. Set it at build time
to the deployed portal URL:

```bash
VITE_FACULTY_PORTAL_URL=https://faculty.your-domain.example npm run build
```

When unset it defaults to `/faculty`, which renders a placeholder explaining
the portal is separate. Set the variable before launch. See `.env.example`
and `src/lib/site.ts`.

## Downloads

The downloads sections list the latest published release's installers
automatically (Proctify Teacher + Student Kiosk) from the project's release
hosting — publishing a release is the only step; the website never needs
editing for a new version, and no hosting-provider branding is shown to
visitors. Installed apps auto-update (docs/AUTO-UPDATE.md).

## Run / deploy

```bash
cd apps/website
npm install
npm run dev     # local
npm run build   # apps/website/dist/
```

**Cloudflare Pages:**
- Root directory: `apps/website`
- Build command: `npm run build`
- Build output directory: `dist`
- Environment variable: `VITE_FACULTY_PORTAL_URL` (deployed Faculty Portal)

Optional privacy-friendly analytics is off by default (docs/ANALYTICS.md).
Before public launch: set the production domain in `public/robots.txt` and
`public/sitemap.xml`, and set `VITE_FACULTY_PORTAL_URL`.

Support: proctify.support@gmail.com
