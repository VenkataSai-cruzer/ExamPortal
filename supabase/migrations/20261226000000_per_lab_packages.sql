-- Per-lab published packages + republish freshness.
--
-- A package is sealed (HMAC + encrypted answer key) with ONE lab
-- pairing's package key, so a package row belongs to exactly one lab:
-- publishing the same draft to Lab B must not overwrite Lab A's row,
-- and Lab B must never pull Lab A's sealed package (it cannot verify
-- it). Republish to the same lab replaces that lab's row and refreshes
-- published_at so "latest" ordering sees it.
--
-- Legacy rows with lab_pairing_id IS NULL predate this migration; the
-- lab that can verify them is unknown, so pairing RPCs no longer serve
-- them — faculty republishes to the intended lab once. Service-key
-- labs (no pairing) still see every row and must pick explicitly.
--
-- Apply after 20261224020000_lab_pairing_code.sql (supabase db push).

-- Composite FK target: a package can only point at a pairing owned by
-- the same faculty.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'lab_pairings_id_faculty_key'
       and conrelid = 'public.lab_pairings'::regclass
  ) then
    alter table public.lab_pairings
      add constraint lab_pairings_id_faculty_key unique (id, faculty_id);
  end if;
end;
$$;

alter table public.packages
  add column if not exists lab_pairing_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'packages_lab_pairing_fkey'
       and conrelid = 'public.packages'::regclass
  ) then
    alter table public.packages
      add constraint packages_lab_pairing_fkey
      foreign key (lab_pairing_id, faculty_id)
      references public.lab_pairings (id, faculty_id)
      on delete set null (lab_pairing_id);
  end if;
end;
$$;

-- One live package row per (faculty, draft, lab). Republishing to the
-- same lab updates that row; publishing to another lab is a new row.
create unique index if not exists packages_draft_lab_idx
  on public.packages (faculty_id, exam_draft_id, lab_pairing_id)
  where exam_draft_id is not null and lab_pairing_id is not null;

create index if not exists packages_lab_published_idx
  on public.packages (lab_pairing_id, status, published_at desc, created_at desc);

comment on column public.packages.lab_pairing_id is
  'Lab pairing this package was sealed for. Null only on legacy rows '
  'published before per-lab packages; pairing RPCs do not serve those.';

-- Republish freshness: whenever the sealed package content (or its
-- lab/draft) changes on a published row, it is a new publish — refresh
-- published_at and reset pull tracking for that lab. Marking pulled
-- touches only pull fields, so it never triggers a reset.
create or replace function public.packages_republish_stamp()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'published' and (
       tg_op = 'INSERT'
       or new.package is distinct from old.package
       or new.checksum is distinct from old.checksum
       or new.package_id is distinct from old.package_id
       or new.lab_pairing_id is distinct from old.lab_pairing_id
       or new.exam_draft_id is distinct from old.exam_draft_id
       or old.status is distinct from 'published'
     ) then
    new.published_at = now();
    new.pulled_at = null;
    new.pull_count = 0;
    new.last_pulled_by_lab = null;
  end if;
  return new;
end;
$$;

drop trigger if exists packages_republish_stamp on public.packages;
create trigger packages_republish_stamp
  before insert or update on public.packages
  for each row execute function public.packages_republish_stamp();

-- Resolve a pairing token to (faculty, lab). Internal only: callers
-- are the SECURITY DEFINER lab_* RPCs below.
create or replace function public.lab_pairing_identity(p_token text)
returns table (faculty_id uuid, lab_pairing_id uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_token is null or length(p_token) < 16 then
    raise exception 'Invalid lab pairing token.' using errcode = '28000';
  end if;
  return query
    update public.lab_pairings lp
       set last_used_at = now()
     where lp.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
       and lp.revoked_at is null
       and (lp.expires_at is null or lp.expires_at > now())
    returning lp.faculty_id, lp.id;
  if not found then
    raise exception 'Invalid, expired or revoked lab pairing token.'
      using errcode = '28000';
  end if;
end;
$$;
revoke all on function public.lab_pairing_identity(text)
  from public, anon, authenticated;

-- Lab-scoped package list: only packages sealed for THIS lab.
create or replace function public.lab_list_packages(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid;
  v_lab uuid;
  v_rows jsonb;
begin
  select faculty_id, lab_pairing_id into v_faculty, v_lab
    from public.lab_pairing_identity(p_token);
  select coalesce(jsonb_agg(row_to_json(p)::jsonb
                            order by p.published_at desc, p.created_at desc),
                  '[]'::jsonb)
    into v_rows
    from (
      select id, faculty_id, package_id, kind, exam_draft_id, title,
             class_code, subject_code, checksum, summary, status,
             seating_mode, lab_pairing_id, published_at, pulled_at,
             pull_count, last_pulled_by_lab, created_at
        from public.packages
       where faculty_id = v_faculty
         and lab_pairing_id = v_lab
         and kind = 'exam' and status = 'published'
       order by published_at desc, created_at desc
       limit 50
    ) p;
  return v_rows;
end;
$$;

-- Latest published package for THIS lab, or one explicit package_id
-- sealed for this lab (re-pull allowed while published/pulled).
create or replace function public.lab_pull_package(
  p_token text, p_package_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid;
  v_lab uuid;
  v_row jsonb;
begin
  select faculty_id, lab_pairing_id into v_faculty, v_lab
    from public.lab_pairing_identity(p_token);
  select to_jsonb(p) into v_row
    from public.packages p
   where p.faculty_id = v_faculty
     and p.lab_pairing_id = v_lab
     and p.kind = 'exam'
     and case when p_package_id is null
              then p.status = 'published'
              else p.package_id = p_package_id
                   and p.status in ('published', 'pulled')
         end
   order by p.published_at desc, p.created_at desc
   limit 1;
  return v_row;  -- null when nothing published for this lab
end;
$$;

create or replace function public.lab_mark_package_pulled(
  p_token text, p_package_id text, p_lab_name text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid;
  v_lab uuid;
begin
  select faculty_id, lab_pairing_id into v_faculty, v_lab
    from public.lab_pairing_identity(p_token);
  update public.packages
     set pulled_at = now(),
         pull_count = pull_count + 1,
         last_pulled_by_lab = p_lab_name
   where faculty_id = v_faculty
     and lab_pairing_id = v_lab
     and package_id = p_package_id;
  return found;
end;
$$;

-- Results push: link only to a package sealed for this same lab, so a
-- lab can never attach results to another lab's package row.
create or replace function public.lab_push_results(
  p_token text,
  p_package_id text,
  p_checksum text,
  p_exam_title text,
  p_class_code text,
  p_subject_code text,
  p_summary jsonb,
  p_attempts jsonb,
  p_package jsonb,
  p_verified text default 'Signed by lab server (Ed25519); portal re-verifies checksum/signature.',
  p_lab_name text default null,
  p_exam_package_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid;
  v_lab uuid;
  v_exam_draft_id uuid;
  v_row jsonb;
begin
  select faculty_id, lab_pairing_id into v_faculty, v_lab
    from public.lab_pairing_identity(p_token);
  if p_package is null
     or p_package ->> 'format' <> 'proctify-sync-v1'
     or p_package ->> 'kind' <> 'results' then
    raise exception 'Not a proctify-sync-v1 results package.'
      using errcode = '22023';
  end if;
  select exam_draft_id into v_exam_draft_id
    from public.packages
   where id = p_exam_package_id
     and faculty_id = v_faculty
     and lab_pairing_id = v_lab;
  if not found then
    p_exam_package_id := null;
    v_exam_draft_id := null;
  end if;
  insert into public.results (
    faculty_id, package_id, exam_draft_id, exam_package_id, exam_title,
    class_code, subject_code, checksum, summary, attempts, package,
    verified, lab_name)
  values (
    v_faculty, p_package_id, v_exam_draft_id, p_exam_package_id,
    p_exam_title, p_class_code, p_subject_code, p_checksum,
    coalesce(p_summary, '{}'::jsonb), coalesce(p_attempts, '[]'::jsonb),
    p_package, coalesce(p_verified, 'Signed by lab server (Ed25519); portal re-verifies checksum/signature.'), p_lab_name)
  on conflict (faculty_id, package_id) do update
    set exam_draft_id = excluded.exam_draft_id,
        exam_package_id = excluded.exam_package_id,
        exam_title = excluded.exam_title,
        class_code = excluded.class_code,
        subject_code = excluded.subject_code,
        checksum = excluded.checksum,
        summary = excluded.summary,
        attempts = excluded.attempts,
        package = excluded.package,
        verified = excluded.verified,
        lab_name = excluded.lab_name,
        updated_at = now()
  returning jsonb_build_object(
    'id', id, 'faculty_id', faculty_id, 'package_id', package_id,
    'exam_draft_id', exam_draft_id, 'exam_package_id', exam_package_id,
    'created_at', created_at) into v_row;
  return v_row;
end;
$$;

grant execute on function public.lab_list_packages(text) to anon, authenticated;
grant execute on function public.lab_pull_package(text, text) to anon, authenticated;
grant execute on function public.lab_mark_package_pulled(text, text, text)
  to anon, authenticated;
grant execute on function public.lab_push_results(
  text, text, text, text, text, text, jsonb, jsonb, jsonb, text, text, uuid)
  to anon, authenticated;
