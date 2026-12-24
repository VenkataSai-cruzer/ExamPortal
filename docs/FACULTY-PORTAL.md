# Faculty Portal — prepare anywhere, execute in the lab

Faculty prepare classes/subjects/students/questions/exams in the Faculty
Portal (Google sign-in), publish a signed exam package to Supabase, and the
lab server pulls it before the allocated slot, imports it (class tally +
auto-seating on that lab's own systems), runs the exam **fully offline in
the lab kiosk**, then pushes the signed results package back to Supabase
after End Exam. **There is no online student mode** — students never log in
to the portal or Supabase; they write only on lab kiosk PCs. Internet is
needed only for the pull before the slot and the push after it; file
export/import (Hybrid Sync) and the Apps Script/Drive hybrid remain offline
fallbacks with the same `proctify-sync-v1` package format.

```
Faculty Portal (separate app)          Supabase                 Lab server
  Google sign-in ───────────────────▶  profiles (auto-created)
  classes/subjects/students/           classes/subjects/…
  questions/exams (own rows, RLS)      exams
  Publish: signed package ───────────▶ packages (published)
                                       packages ──pull──────▶ import + tally
                                                                + auto-seat
                                                                Start Kiosk →
                                                                Start/End Exam
                                       results  ◀──push────── signed results
  Results view ◀─────────────────────  results
Website "Faculty Login" ──link──────▶  Faculty Portal URL
```

## 1. Create the Supabase project

> **Existing Proctify project?** It still contains the paused online
> student system (join links, attempts, SEB, webcam bucket, old Edge
> Functions). Do not create a second project and do not paste the portal
> migration over it: follow [SUPABASE-CLEANUP.md](SUPABASE-CLEANUP.md) —
> `supabase db push` applies the cleanup migration
> (`20261223500000`) before the portal schema (`20261224000000`), Auth
> logins and the Google provider are preserved, and the old Edge
> Functions/secrets are deleted by hand. Then continue at step 3 below.

1. Sign in to [supabase.com](https://supabase.com) with the dedicated
   project account (the same account that owns the website/contact setup —
   not a personal faculty account).
2. **New project**: name `proctify`, a strong database password (store it
   in the project password manager; it is not used by the portal or lab),
   region closest to the college.
3. Wait for provisioning, then note from **Project Settings → API**:
   - Project URL — `https://<project-ref>.supabase.co`
   - `anon` public key — safe in the portal browser and lab pairing calls;
     Row Level Security restricts every row to its faculty.
   - `service_role` key — full access, bypasses RLS. Lab-server-only
     fallback (step 6); **never** put it in the portal, website, any
     `VITE_*` variable, Git, or a chat/message.

## 2. Apply the schema migration

Schema: [`supabase/migrations/20261224000000_faculty_portal.sql`](../supabase/migrations/20261224000000_faculty_portal.sql)
— `profiles` (auto-created by trigger on sign-up), `classes`, `subjects`,
`students`, `questions`, `exams`, `packages`, `results`, `lab_pairings`;
`faculty_id` RLS (own rows only) on every faculty table; canonical codes
(`III-CSE-A`, `DATA-STRUCTURES` — `code` is written by the portal,
`canonical_code` is generated from it); lab pairing RPCs
(`lab_list_packages`, `lab_pull_package`, `lab_mark_package_pulled`,
`lab_push_results`).

Option A — Supabase CLI (preferred, repeatable):

```bash
npm install -g supabase        # or: npx supabase …
supabase login
supabase link --project-ref <project-ref>
supabase db push               # applies supabase/migrations/*
```

Option B — dashboard: **SQL Editor → New query**, paste the whole migration
file, **Run**. (Re-running the file is not idempotent for `create table`;
use the CLI for later migrations.)

Verify: **Table Editor** shows the nine tables above, each with RLS
enabled; **Authentication → Users** is empty until the first Google login,
after which a matching `profiles` row appears automatically (trigger
`on_auth_user_created`).

## 3. Enable Google sign-in (Supabase Auth)

1. [Google Cloud Console](https://console.cloud.google.com) (project
   account) → **APIs & Services → OAuth consent screen**: External, app
   name `Proctify Faculty Portal`, support email = project contact email.
   Add the college domain / test users as needed while unverified.
2. **Credentials → Create credentials → OAuth client ID → Web application**:
   - Authorized JavaScript origins: the portal origin
     (e.g. `https://faculty.<your-domain>`) and `http://localhost:5173`
     for local dev.
   - Authorized redirect URI: exactly the callback shown in the next step,
     `https://<project-ref>.supabase.co/auth/v1/callback`.
3. Supabase dashboard → **Authentication → Providers → Google**: enable,
   paste the Google **Client ID** and **Client Secret**, save. Copy the
   callback URL shown there into the Google client above if you have not
   already (they must match character-for-character).
4. Supabase → **Authentication → URL Configuration**:
   - Site URL: the deployed portal origin (step 4),
     e.g. `https://faculty.<your-domain>`.
   - Redirect URLs: `https://faculty.<your-domain>/**` and
     `http://localhost:5173/**` (dev only; remove later if unwanted).
5. Optional hardening: **Authentication → Providers → Email**: disable
   email sign-ups if Google-only login is required. Faculty accounts are
   created automatically on first Google login; there is no separate
   registration step and no student login at all.

## 4. Deploy the Faculty Portal (separate app, separate deploy)

The portal is `apps/faculty-portal/` — its own Vite app, deployed
separately from the download website and from the lab installers.

Cloudflare Pages (new project, e.g. `proctify-faculty`):

| Setting | Value |
|---|---|
| Root directory | `apps/faculty-portal` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | anon public key from step 1 |

Attach the custom domain (e.g. `faculty.<your-domain>`) in the Pages
project, then use that exact origin in steps 3.2/3.4. If the two `VITE_*`
variables are missing the portal runs in clearly-labelled local demo mode —
that must never be what faculty see in production.

The exam **package key is never an env var**: faculty type it in the
portal Publish screen, it is kept in `sessionStorage` only, and it must
match `CBT_SYNC_PACKAGE_KEY` on the lab server (step 6). It is never sent
to Supabase and never inside a package; packages are HMAC-SHA256 signed
with the answer key HMAC-stream encrypted, byte-compatible with
`services/backend/src/services/hybridSync.js` (and the Apps Script hybrid).

## 5. Point the website "Faculty Login" at the portal

The download website (`apps/website/`) has a **Faculty Login** link that is
a plain anchor to a separate origin — it is not a route inside the website.

1. In the existing website Cloudflare Pages project → **Settings →
   Environment variables**, set:

   ```
   VITE_FACULTY_PORTAL_URL=https://faculty.<your-domain>
   ```

2. Redeploy the website (env changes apply to new builds only).
3. Verify the header/footer **Faculty Login** opens the portal and Google
   sign-in returns to the portal (not the website). Without the variable
   the link falls back to a `/faculty` placeholder page — fine for local
   dev, wrong for launch.

## 6. Configure the lab server

On the lab teacher PC, edit `services/backend/.env` (never commit it) and
restart Proctify. Two credential options — pairing token preferred:

**Option A — lab pairing token (preferred, least privilege).** Scoped to
one faculty, revocable, cannot read drafts/questions or other faculty.
Create one per lab: generate a token, store only its SHA-256 hash in
`lab_pairings` (portal Lab Pairing screen when available, or SQL Editor):

```bash
openssl rand -hex 24        # token = proctify_lab_<output>
```

```sql
insert into public.lab_pairings (faculty_id, lab_name, token_hash, token_prefix)
select id, 'Lab 2',
       encode(sha256(convert_to('proctify_lab_<output>', 'UTF8')), 'hex'),
       'proctify_lab_'
from public.profiles where email = '<faculty email>';
```

```ini
CBT_SUPABASE_URL=https://<project-ref>.supabase.co
CBT_LAB_PAIRING_TOKEN=proctify_lab_<output>
CBT_SUPABASE_ANON_KEY=<anon public key>
CBT_LAB_NAME=Lab 2
CBT_SYNC_PACKAGE_KEY=<64 hex chars — same key faculty type in the portal>
```

**Option B — service key (fallback).** Bypasses RLS and can read/write
every faculty's rows: do not share one key across labs/colleges, and set
the faculty scope so "latest published" cannot pull another faculty's exam:

```ini
CBT_SUPABASE_URL=https://<project-ref>.supabase.co
CBT_SUPABASE_SERVICE_KEY=<service_role key>
CBT_SUPABASE_FACULTY_ID=<faculty profile uuid>
CBT_LAB_NAME=Lab 2
CBT_SYNC_PACKAGE_KEY=<64 hex chars>
```

Generate the package key once per college/lab setup with
`openssl rand -hex 32` and give it to faculty through a private channel;
rotate the pairing token (set `revoked_at` / delete the row, issue a new
one) whenever staff or lab ownership changes. If both credential kinds are
set, the lab uses the pairing token.

Verify from the lab (teacher login required; response contains booleans
only, never secret values):

```
GET /api/sync/supabase/status
→ { "configured": true, "mode": "pairing_token", "online_student_mode": false, … }
```

## 7. Day-to-day flow

Faculty (anywhere, before the slot):

1. Open Faculty Login → sign in with Google.
2. Maintain classes/subjects by **canonical code** (selected, never
   free-typed downstream), students, and questions; aliases (`DSA`,
   `3 CSE A`) resolve to the same code in the lab.
3. Create the exam draft: subject, class, duration, questions per student,
   delivery, pass mark, and seating — **Normal** (roll-number order) or
   **Toast** (random in the importing lab).
4. Publish: type the package key, publish. A signed package row lands in
   `packages` with `status='published'`; the answer key is encrypted, not
   plaintext, in Supabase.

Lab (before the slot, internet on):

5. Teacher app → Hybrid Sync → pull latest Faculty Portal package
   (`POST /api/sync/supabase/pull`, optionally `{ "package_id": "…" }` for
   a specific one; `GET /api/sync/supabase/packages` lists published
   packages). The lab verifies signature/checksum, tallies the class
   against this lab's setup, auto-seats Normal/Toast on this lab's approved
   systems (spares left over), and shows readiness. The package stays
   `published` (pull count/time/lab recorded), so the same package can be
   pulled by a different lab if this one is occupied.
6. Confirm the pre-exam preview → **Start Kiosk** (lobby) → **Start Exam**
   → **End Exam**. Fully offline; internet loss during the exam changes
   nothing.

After End Exam (internet back):

7. Push results (`POST /api/sync/supabase/push-results/:examId`). The
   signed results package + portal-shaped attempt rows land in `results`
   under the same faculty/exam. Re-pushing unchanged results is a no-op
   (`already_pushed: true`); `{ "force": true }` writes a fresh row.
8. Faculty see results in the portal; the portal re-verifies the stored
   package checksum/signature before trusting the rows. Results
   PDF/Excel and certificates remain available locally in the lab as today.

## API contract (lab backend)

All routes require teacher/admin login, like the existing sync routes.

| Route | Purpose |
|---|---|
| `GET /api/sync/supabase/status` | Configured/mode booleans only — never secret values. |
| `GET /api/sync/supabase/packages` | Published package metadata for this lab/faculty (no payloads). |
| `POST /api/sync/supabase/pull` | Pull latest (or `{package_id}`) published package, import + tally + auto-seat, return readiness. |
| `POST /api/sync/supabase/push-results/:examId` | Push signed results to `results`; idempotent unless `{force:true}`. |

Lab → Supabase: pairing mode calls the `lab_*` RPCs with the anon key +
token (faculty resolved server-side from the token hash); service-key mode
uses PostgREST on `packages`/`results` directly
(`status=eq.published`, newest `published_at` first; results upsert on
`faculty_id,package_id`). Package JSON is the existing `proctify-sync-v1`
format — lab-exported packages (Ed25519 + AES-256-GCM) and portal/Apps
Script packages (HMAC-SHA256 + HMAC-stream answer key) both import through
`hybridSync.importExamPackage`; correct options/model answers are never
plaintext in a package or in Supabase.

## Security notes

- RLS: every faculty table is own-rows-only (`faculty_id = auth.uid()`);
  composite FKs stop a row pointing at another faculty's class/subject/
  exam/package. `anon` has no direct table access.
- The anon key is public by design; the service key and pairing token are
  lab-server secrets (`.env` only, never browser/website/portal/Git/logs).
  `/api/sync/supabase/status` returns booleans, not values.
- Pairing tokens are stored only as SHA-256 hashes, can expire
  (`expires_at`), and are revocable per lab without affecting other labs.
- CCTV video/snapshots stay lab-local; only exam/results package data
  syncs. Student PCs never receive the package or answer key.

## Troubleshooting

| Symptom | Check |
|---|---|
| Portal shows demo mode | `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` missing in the portal Pages project; redeploy after setting. |
| Google login loops / redirect error | Redirect URI in Google client must equal `https://<project-ref>.supabase.co/auth/v1/callback`; portal origin must be in Supabase Auth URL Configuration. |
| Faculty Login opens placeholder | `VITE_FACULTY_PORTAL_URL` not set on the website Pages project, or website not redeployed after setting it. |
| Lab status `configured: false` | `CBT_SUPABASE_URL` plus pairing token + anon key (or service key) missing in `services/backend/.env`; restart Proctify after editing. |
| Pull: 401 invalid/expired/revoked token | Recreate the pairing token (step 6), update lab `.env`, restart. Check `lab_pairings.revoked_at` / `expires_at`. |
| Pull: no published package | Faculty published under a different account, or (service-key mode) `CBT_SUPABASE_FACULTY_ID` points at another faculty. |
| Pull: signature/key error | Package key typed in the portal ≠ `CBT_SYNC_PACKAGE_KEY` on the lab. Re-publish with the correct key. |
| Push: faculty unknown | Exam was not pulled from Supabase and no `CBT_SUPABASE_FACULTY_ID` is set (service-key mode). Pull first, or set the faculty id. |
| Push says already pushed | Results unchanged since last push — expected. Use `{ "force": true }` only to write a duplicate row deliberately. |
