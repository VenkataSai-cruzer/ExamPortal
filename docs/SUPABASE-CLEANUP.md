# Supabase cleanup — remove the old online system

The existing Proctify Supabase project (`proctify`, owned by the project
Gmail) still holds the paused **online student system** applied on
2026-12-23: student join links, attempts/answers, SEB checks, webcam
snapshots. The Faculty Portal reuses the same project — same Google
sign-in, no student mode — so the old objects must go first. This is a
one-time cleanup; the lab system and website are not affected.

## What is removed / what is kept

Removed (migration `20261223500000_remove_old_online_system.sql`):

- Tables: `sections`, `exam_questions`, `join_links`, `attempts`,
  `answers`, `exam_events`, `certificates`
- View `faculty_storage_usage`, function `handle_new_faculty()` and its
  signup trigger
- Storage bucket `faculty-files` (webcam snapshots) + its 3 policies
- The **old versions** of `profiles`, `subjects`, `students`,
  `questions`, `exams` — same names the Faculty Portal needs, with
  incompatible columns. The next migration
  (`20261224000000_faculty_portal.sql`) recreates them for the portal.

Kept, untouched:

- **Supabase Auth**: every user/login, the Google provider, OAuth client,
  redirect URLs. Faculty sign in exactly as before; the portal migration
  backfills `profiles` from `auth.users`.
- The project itself, its URL and API keys — no Cloudflare/website env
  changes for the cleanup.

Removed separately by hand (step 3, they live outside Postgres):
Edge Functions `student-join`, `student-submit`, `seb-check` and their
secrets (`ATTEMPT_TOKEN_SECRET`, `ALLOWED_ORIGINS`, SEB key).

## Safety guard

The migration **aborts and drops nothing** if any old table (or the
`faculty-files` bucket) still contains rows, and prints the counts.
`profiles` rows are exempt — rebuilt from Auth. If the Faculty Portal is
already installed, its tables are recognised (`public.packages` exists)
and preserved; only old-online-only objects are dropped.

## Exact steps (project owner)

Prerequisite: this branch merged to `main` and pulled locally
(`git checkout main && git pull`). Run from the repo root.

1. Link the existing project (once per machine) and preview:

   ```powershell
   supabase login
   supabase link --project-ref nbcktrnlflaaacvdfqci
   supabase migration list
   ```

   Expect remote history `20261223000000` + `20261223000001` applied,
   local `20261223500000` + `20261224000000` pending. (The two old
   migrations are not in this repo — they lived in the paused online
   repo. `db push` only applies pending local migrations; it does not
   need the old files.)

2. Apply cleanup + Faculty Portal schema together, in order:

   ```powershell
   supabase db push
   ```

   It asks to confirm, then applies
   `20261223500000_remove_old_online_system.sql` first and
   `20261224000000_faculty_portal.sql` second. Never paste the portal
   migration into the SQL Editor before this cleanup — its
   `create table` statements fail on the old table names.

3. Delete the old Edge Functions and secrets:

   ```powershell
   supabase functions delete student-join
   supabase functions delete student-submit
   supabase functions delete seb-check
   supabase secrets list
   supabase secrets unset ATTEMPT_TOKEN_SECRET ALLOWED_ORIGINS
   ```

   (Also unset any SEB secret shown by `secrets list`.) Dashboard
   alternative: **Edge Functions** → each function → Delete;
   **Edge Functions → Secrets** → remove the same names.

4. Verify in the dashboard:

   - **Table Editor**: only `profiles`, `classes`, `subjects`,
     `students`, `questions`, `exams`, `packages`, `results`,
     `lab_pairings` — no `join_links`/`attempts`/`answers`/
     `exam_events`/`certificates`/`sections`/`exam_questions`.
   - **Storage**: no `faculty-files` bucket.
   - **Edge Functions**: empty.
   - **Authentication → Users**: your login still there; Google provider
     still enabled. Sign in to the Faculty Portal once — a `profiles`
     row appears automatically.

## If the guard stops you

`db push` fails with `Old online data still present ( attempts=3 … )`.
Nothing was dropped. Then:

1. Export what you need: dashboard **Table Editor** → table → Export, or
   `supabase db dump --data-only -f old-online-backup.sql`. Download any
   `faculty-files` objects from **Storage** if you want the snapshots.
2. Only after the export is safe, clear the old data in **SQL Editor**:

   ```sql
   truncate public.answers, public.attempts, public.exam_events,
            public.certificates, public.join_links,
            public.exam_questions, public.sections,
            public.exams, public.questions, public.students,
            public.subjects cascade;
   delete from storage.objects where bucket_id = 'faculty-files';
   ```

   (`profiles` is left alone — the migration handles it.)
3. Re-run `supabase db push`.

## Rollback

There is no undo migration: dropped empty tables/bucket/functions are
gone, and the old online code is paused in its own repo. If real data
existed, the guard forced an export first (above) — restore from that
export into a scratch project if ever needed. Auth users are never
deleted by this cleanup.
