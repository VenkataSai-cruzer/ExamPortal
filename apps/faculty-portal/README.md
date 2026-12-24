# Proctify Faculty Portal

Separate faculty preparation app. Faculty sign in with Gmail, maintain
their own classes / subjects / students / questions, build exam drafts
(seating **Normal** = roll-number order, **Toast** = random), and publish
a signed exam package for the college lab. Results packages from the lab
are imported back here for viewing.

**There is no online student mode.** Students write only on lab kiosk
PCs, offline, after the lab imports the package — same model as
`docs/HYBRID-SYNC.md` and `apps/apps-script/Code.gs`.

## Run

```bash
cd apps/faculty-portal
npm install
npm run dev        # http://localhost:5174
npm run build      # tsc + vite build -> dist/
```

From the repo root: `npm run dev:faculty-portal` /
`npm run build:faculty-portal`.

## Demo mode vs Gmail login

- **Unconfigured** (no env vars): the portal opens in a clearly labelled
  **demo mode** with sample data. Everything works locally in the
  browser (including building/downloading a signed package); nothing is
  uploaded.
- **Configured**: "Continue with Gmail" via Supabase Google OAuth. The
  first login auto-creates the faculty account and upserts a
  `profiles` row. A local demo is still offered on the login
  screen.

## Supabase setup (once)

1. Create/open the Supabase project (dedicated project Gmail).
2. SQL editor → run [`../../supabase/migrations/20261224000000_faculty_portal.sql`](../../supabase/migrations/20261224000000_faculty_portal.sql). It
   creates `profiles`, `classes`, `subjects`, `students`,
   `questions`, `exams`, `packages`, `results`, `lab_pairings` — every row scoped
   by `faculty_id` with Row Level Security (`faculty_id = auth.uid()`),
   so a faculty account only ever sees its own data.
3. Authentication → Providers → enable **Google** (client ID/secret from
   Google Cloud, redirect URI shown by Supabase).
4. Authentication → URL Configuration → add the portal origin
   (e.g. `http://localhost:5174` and the deployed URL) to Site URL /
   Redirect URLs.
5. Copy `.env.example` to `.env.local` and fill in
   `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`
   (Project Settings → API). The anon key is safe in the browser; RLS
   does the isolation.

Data flow: mutations save to a local browser cache immediately and
upsert/delete the matching Supabase row when signed in; on login the
portal loads from Supabase and pushes up any local-only rows.

## Import (students / questions / classes / subjects)

CSV file, Excel `.xlsx`/`.xls` (SheetJS, loaded on demand), or pasted
CSV/TSV rows. Headers are matched by common aliases
(`registration_number`/`roll_no`/`admission_number`, `question`,
`option_a`…`correct_answer`, …); headerless paste in template order also
works. Extracted rows appear in an **editable preview** with per-row
validation — nothing is saved until faculty reviews and clicks
**Save reviewed rows**. Existing rows are updated (students by
registration number + class, questions by text + subject, registry by
code); class/subject codes referenced by an import are created if
missing.

## Publishing a package

Package format is `proctify-sync-v1`, byte-compatible with
`apps/apps-script/Code.gs` and verified by the lab backend
(`services/backend/src/services/hybridSync.js`):

- `checksum` = SHA-256 of canonical payload JSON
- `signature` = HMAC-SHA256 over `canonical({ ...payload, checksum })`,
  `signature_alg: "HMAC-SHA256"`, base64url
- answer key encrypted `HMAC-STREAM-V1` (encrypt-then-MAC) — never
  plaintext in the package
- seating travels as a mode only (`normal` / `random` for Toast),
  lab-agnostic; the importing lab seats on its own PCs
- `online_student_mode: false`, `source: "faculty-portal"`

The **package key** (64 hex chars / 32 bytes) is typed in the Publish
screen and kept in `sessionStorage` only — never hardcoded, never sent
to Supabase, never inside the package. It must match
`CBT_SYNC_PACKAGE_KEY` on the lab server; the Publish screen can also
generate one for the lab admin to configure. Every built package is
self-checked in the browser (checksum, signature, answer-key decrypt)
before download/upload.

Publish actions: **Download** `.sync.json` for manual lab import
(Hybrid Sync → Import exam package), and/or **Upload to Supabase**
`packages` table for the lab to pull.

## Results

Import the signed results package exported from the lab after End Exam
(Hybrid Sync → Export results package), or refresh from the Supabase
`results` table. Checksum is always verified; the signature is verified
when checkable (HMAC if the package key is entered this session, Ed25519
for lab-exported packages where the browser supports it). Scores,
pass/fail, average and CSV export are shown per result set.

## Layout

```
src/App.tsx               screens: overview, CRUD, drafts, publish, results
src/components/ImportPanel.tsx   upload/paste -> editable preview -> save
src/lib/supabase.ts       client, Gmail OAuth, profile upsert, demo detection
src/lib/store.ts          local cache + Supabase sync, demo seed
src/lib/packageCrypto.ts  proctify-sync-v1 build/sign/verify (WebCrypto)
src/lib/imports.ts        CSV/TSV + SheetJS parsing, header mapping
src/lib/types.ts          row shapes
../../supabase/migrations/20261224000000_faculty_portal.sql       tables + RLS
```
