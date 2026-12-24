-- Remove the old online student system (SEB / join links / attempts /
-- webcam snapshots) from the shared Proctify Supabase project, BEFORE the
-- Faculty Portal migration (20261224000000) creates its tables.
--
-- Why this runs first: the old online schema (applied 2026-12-23 as
-- 20261223000000_init + 20261223000001_storage in the paused online repo)
-- used the same table names the Faculty Portal needs -- profiles,
-- subjects, students, questions, exams -- with incompatible columns.
-- `supabase db push` applies migrations in filename order, so this
-- cleanup (…3500000) lands before the portal schema (…4000000).
--
-- Safety rules:
--   * Supabase Auth is never touched: auth.users, the Google provider and
--     every faculty login survive. The portal migration backfills
--     profiles from auth.users.
--   * If the Faculty Portal is already installed (public.packages
--     exists), the shared-name tables are the portal's and are preserved;
--     only old-online-only objects are dropped.
--   * If old tables still hold rows, this migration ABORTS and drops
--     nothing. Export/backup first, then follow docs/SUPABASE-CLEANUP.md
--     ("If the guard stops you") and run `supabase db push` again.
--   * Fresh project (no old schema): every step is a no-op.
--
-- Edge Functions (student-join, student-submit, seb-check) and their
-- secrets live outside Postgres; delete them with the CLI/dashboard steps
-- in docs/SUPABASE-CLEANUP.md. A migration cannot remove them.

-- ---------------------------------------------------------------------
-- 1. Guard: refuse to drop old tables that still contain data.
--    profiles is exempt: it is rebuilt from auth.users by the portal
--    migration (only the old institution/storage-quota columns are lost).
-- ---------------------------------------------------------------------
do $$
declare
  t text;
  n bigint;
  report text := '';
  portal_installed boolean := to_regclass('public.packages') is not null;
begin
  foreach t in array array[
    'sections', 'exam_questions', 'join_links', 'attempts', 'answers',
    'exam_events', 'certificates',
    -- shared names: only guarded when they are still the OLD tables
    'subjects', 'students', 'questions', 'exams'
  ] loop
    if t in ('subjects', 'students', 'questions', 'exams')
       and portal_installed then
      continue; -- portal tables, preserved below
    end if;
    if to_regclass('public.' || t) is not null then
      execute format('select count(*) from public.%I', t) into n;
      if n > 0 then
        report := report || format(' %s=%s', t, n);
      end if;
    end if;
  end loop;

  if to_regclass('storage.objects') is not null then
    select count(*) into n from storage.objects
     where bucket_id = 'faculty-files';
    if n > 0 then
      report := report || format(' storage.faculty-files=%s', n);
    end if;
  end if;

  if report <> '' then
    raise exception
      'Old online data still present (% ). Nothing was dropped. '
      'Export/backup these tables and the faculty-files bucket, then '
      'follow docs/SUPABASE-CLEANUP.md and re-run supabase db push.',
      btrim(report);
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Old storage: webcam snapshots bucket + its per-faculty policies.
--    (Guard above proved the bucket is empty.)
-- ---------------------------------------------------------------------
drop policy if exists "faculty read own files"   on storage.objects;
drop policy if exists "faculty upload own files" on storage.objects;
drop policy if exists "faculty delete own files" on storage.objects;
-- Note: direct DELETE from storage.buckets is blocked by Supabase RLS.
-- Delete the faculty-files bucket via Dashboard → Storage → Delete bucket
-- before or after this migration. This is a no-op if the bucket is already gone.

-- ---------------------------------------------------------------------
-- 3. Old-online-only objects: student join/attempt/SEB/event tables,
--    storage-quota view, old signup trigger/function.
-- ---------------------------------------------------------------------
drop view if exists public.faculty_storage_usage;
drop table if exists public.certificates   cascade;
drop table if exists public.exam_events    cascade;
drop table if exists public.answers        cascade;
drop table if exists public.attempts       cascade;
drop table if exists public.join_links     cascade;
drop table if exists public.exam_questions cascade;
drop table if exists public.sections       cascade;

drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_faculty();

-- ---------------------------------------------------------------------
-- 4. Shared-name tables: drop the OLD versions so the Faculty Portal
--    migration can create its own. Skipped when the portal is already
--    installed (then these are live portal tables). The old schema is
--    recognised by profiles.storage_quota_bytes, which the portal
--    schema does not have.
-- ---------------------------------------------------------------------
do $$
begin
  if to_regclass('public.packages') is null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name = 'profiles'
          and column_name = 'storage_quota_bytes'
     ) then
    drop table if exists public.exams    cascade;
    drop table if exists public.questions cascade;
    drop table if exists public.students  cascade;
    drop table if exists public.subjects  cascade;
    drop table if exists public.profiles  cascade;
  end if;
end $$;
