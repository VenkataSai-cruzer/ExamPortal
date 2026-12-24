-- Proctify Faculty Portal schema.
--
-- Model: faculty prepare anywhere (Google sign-in), publish a signed
-- proctify-sync-v1 exam package into `packages`, a lab server pulls it
-- (pairing-token RPC or service key), imports + auto-seats locally, runs
-- the exam fully offline in the lab kiosk, and pushes the signed results
-- package into `results`. There are deliberately NO student-facing tables
-- or routes: no online student mode.
--
-- Every faculty-owned row carries faculty_id and RLS restricts it to its
-- owner (auth.uid()). Canonical codes (III-CSE-A, DATA-STRUCTURES) are the
-- identity sync packages match on; `code` is the column the portal writes
-- and `canonical_code` is generated from it so both names always agree.
-- Column names intentionally match the Faculty Portal row shapes
-- (apps/faculty-portal/src/lib/types.ts) and the lab package fields.
--
-- Apply with the Supabase CLI (`supabase db push`) or paste into the
-- Supabase dashboard SQL editor. See docs/FACULTY-PORTAL.md.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Canonical code: uppercase alphanumerics joined by single hyphens,
-- e.g. III-CSE-A, DATA-STRUCTURES, DBMS.
-- (Applied as a CHECK on every code column below.)

-- ---------------------------------------------------------------------
-- Profiles: one row per faculty auth user, auto-created on sign-up.
-- ---------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  full_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name',
             new.raw_user_meta_data ->> 'name'),
    coalesce(new.raw_user_meta_data ->> 'avatar_url',
             new.raw_user_meta_data ->> 'picture')
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = coalesce(excluded.full_name, public.profiles.full_name),
        avatar_url = coalesce(excluded.avatar_url, public.profiles.avatar_url),
        updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill anyone who signed up before this migration ran.
insert into public.profiles (id, email, full_name, avatar_url)
select id,
       coalesce(email, ''),
       coalesce(raw_user_meta_data ->> 'full_name', raw_user_meta_data ->> 'name'),
       coalesce(raw_user_meta_data ->> 'avatar_url', raw_user_meta_data ->> 'picture')
from auth.users
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- Canonical registry: classes + subjects.
-- unique (id, faculty_id) lets child tables use composite FKs, so a row
-- can never point at another faculty's class/subject even by guessing ids.
-- ---------------------------------------------------------------------
create table public.classes (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'),
  canonical_code text generated always as (code) stored,
  name text not null,
  aliases jsonb not null default '[]'::jsonb
    check (jsonb_typeof(aliases) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (faculty_id, code),
  unique (id, faculty_id)
);

create table public.subjects (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  code text not null check (code ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$'),
  canonical_code text generated always as (code) stored,
  name text not null,
  aliases jsonb not null default '[]'::jsonb
    check (jsonb_typeof(aliases) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (faculty_id, code),
  unique (id, faculty_id)
);

-- ---------------------------------------------------------------------
-- Students (roster only — students never log in here).
-- `name` is what the portal edits; surname/first_name mirror the lab
-- package fields. registration_number = lab admission_number.
-- ---------------------------------------------------------------------
create table public.students (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  registration_number text not null,
  admission_number text generated always as (registration_number) stored,
  name text not null,
  surname text,
  first_name text,
  other_name text,
  class_id uuid,
  class_code text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (faculty_id, registration_number),
  foreign key (class_id, faculty_id)
    references public.classes (id, faculty_id)
    on delete set null (class_id)
);
create index students_faculty_class_idx on public.students (faculty_id, class_id);

-- ---------------------------------------------------------------------
-- Questions. correct_answer is the portal column; correct_option mirrors
-- the lab package field. Answer keys only ever leave Supabase inside the
-- encrypted answer_key_encrypted block of a signed package.
-- ---------------------------------------------------------------------
create table public.questions (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  subject_id uuid,
  subject_code text,
  class_id uuid,
  class_code text,
  question_text text not null,
  option_a text not null default '',
  option_b text not null default '',
  option_c text not null default '',
  option_d text not null default '',
  correct_answer text check (correct_answer in ('A', 'B', 'C', 'D')),
  correct_option text generated always as (correct_answer) stored,
  question_type text not null default 'mcq'
    check (question_type in ('mcq', 'descriptive')),
  model_answer text,
  difficulty text not null default 'medium'
    check (difficulty in ('easy', 'medium', 'hard')),
  marks numeric not null default 1 check (marks >= 0),
  image_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (question_type = 'descriptive' or correct_answer is not null),
  foreign key (subject_id, faculty_id)
    references public.subjects (id, faculty_id)
    on delete set null (subject_id),
  foreign key (class_id, faculty_id)
    references public.classes (id, faculty_id)
    on delete set null (class_id)
);
create index questions_faculty_subject_idx
  on public.questions (faculty_id, subject_id);

-- ---------------------------------------------------------------------
-- Exams (portal drafts). question_ids empty = every question matching
-- subject (+ class when set). Seating: 'normal' = roll-number order,
-- 'toast' = random in the importing lab ('random' accepted as alias).
-- ---------------------------------------------------------------------
create table public.exams (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  subject_id uuid,
  subject_code text,
  class_id uuid,
  class_code text,
  scheduled_date date,
  scheduled_time time,
  duration_minutes integer not null default 60 check (duration_minutes > 0),
  questions_per_student integer not null default 20
    check (questions_per_student > 0),
  num_questions integer generated always as (questions_per_student) stored,
  question_delivery text not null default 'same'
    check (question_delivery in ('same', 'random')),
  seating_mode text not null default 'normal'
    check (seating_mode in ('normal', 'toast', 'random')),
  pass_mark_percent numeric not null default 50
    check (pass_mark_percent >= 0 and pass_mark_percent <= 100),
  instructions text,
  description text,
  negative_marking numeric not null default 0,
  adaptive boolean not null default false,
  is_practice boolean not null default false,
  shuffle_questions boolean not null default true,
  shuffle_options boolean not null default true,
  results_visibility text not null default 'manual'
    check (results_visibility in ('immediate', 'manual')),
  question_ids jsonb not null default '[]'::jsonb
    check (jsonb_typeof(question_ids) = 'array'),
  status text not null default 'draft'
    check (status in ('draft', 'published')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, faculty_id),
  foreign key (subject_id, faculty_id)
    references public.subjects (id, faculty_id)
    on delete set null (subject_id),
  foreign key (class_id, faculty_id)
    references public.classes (id, faculty_id)
    on delete set null (class_id)
);
create index exams_faculty_status_idx on public.exams (faculty_id, status);

-- ---------------------------------------------------------------------
-- Published exam packages. `package` is the full signed
-- proctify-sync-v1 JSON (answer key encrypted, never plaintext).
-- A portal insert defaults to status='published' so the lab can pull it
-- immediately; pulled_at/pull_count track lab pulls without removing
-- the package from the published pool (another lab may still need it).
-- ---------------------------------------------------------------------
create table public.packages (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  package_id text not null,
  kind text not null default 'exam' check (kind in ('exam')),
  exam_draft_id uuid,
  title text,
  class_code text,
  subject_code text,
  seating_mode text check (seating_mode in ('normal', 'toast', 'random')),
  checksum text,
  summary jsonb not null default '{}'::jsonb
    check (jsonb_typeof(summary) = 'object'),
  package jsonb not null,
  status text not null default 'published'
    check (status in ('draft', 'published', 'pulled', 'archived')),
  published_at timestamptz not null default now(),
  pulled_at timestamptz,
  pull_count integer not null default 0,
  last_pulled_by_lab text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (faculty_id, package_id),
  unique (id, faculty_id),
  foreign key (exam_draft_id, faculty_id)
    references public.exams (id, faculty_id)
    on delete set null (exam_draft_id)
);
create index packages_published_idx
  on public.packages (status, published_at desc, created_at desc);
create index packages_faculty_idx on public.packages (faculty_id, created_at desc);

-- ---------------------------------------------------------------------
-- Results packages pushed back by a lab after End Exam. `attempts` is
-- the portal-shaped summary rows; `package` is the full signed results
-- package. verified: human-readable provenance; lab signs with Ed25519 (the
-- portal re-verifies checksum/signature before trusting the rows).
-- ---------------------------------------------------------------------
create table public.results (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  package_id text not null,
  exam_draft_id uuid,
  exam_package_id uuid,
  exam_title text,
  class_code text,
  subject_code text,
  checksum text,
  summary jsonb not null default '{}'::jsonb
    check (jsonb_typeof(summary) = 'object'),
  attempts jsonb not null default '[]'::jsonb
    check (jsonb_typeof(attempts) = 'array'),
  package jsonb not null,
  verified text not null default 'unverified',
  lab_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (faculty_id, package_id),
  foreign key (exam_draft_id, faculty_id)
    references public.exams (id, faculty_id)
    on delete set null (exam_draft_id),
  foreign key (exam_package_id, faculty_id)
    references public.packages (id, faculty_id)
    on delete set null (exam_package_id)
);
create index results_faculty_idx on public.results (faculty_id, created_at desc);

-- ---------------------------------------------------------------------
-- Lab pairing tokens. The portal generates a random token, shows it
-- once, and stores only its SHA-256 hex here. The lab puts the raw
-- token in CBT_LAB_PAIRING_TOKEN; the lab_* RPCs below hash and match
-- it, scoping every pull/push to that one faculty. Revoke by setting
-- revoked_at (or delete the row); rotate on staff/lab change.
-- ---------------------------------------------------------------------
create table public.lab_pairings (
  id uuid primary key default gen_random_uuid(),
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  lab_name text not null default 'Lab',
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text,
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lab_pairings_faculty_idx on public.lab_pairings (faculty_id);

-- updated_at maintenance
do $$
declare t text;
begin
  foreach t in array array['profiles','classes','subjects','students',
                           'questions','exams','packages','results',
                           'lab_pairings']
  loop
    execute format(
      'create trigger %I_set_updated_at before update on public.%I
         for each row execute function public.set_updated_at()', t, t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Row Level Security: faculty see/write only their own rows.
-- anon gets nothing directly (lab access is via the RPCs below or the
-- service key, which bypasses RLS and must stay on the lab server).
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.classes enable row level security;
alter table public.subjects enable row level security;
alter table public.students enable row level security;
alter table public.questions enable row level security;
alter table public.exams enable row level security;
alter table public.packages enable row level security;
alter table public.results enable row level security;
alter table public.lab_pairings enable row level security;

create policy profiles_select_own on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_insert_own on public.profiles
  for insert to authenticated with check (id = auth.uid());
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

do $$
declare t text;
begin
  foreach t in array array['classes','subjects','students','questions',
                           'exams','packages','results','lab_pairings']
  loop
    execute format(
      'create policy %I_select_own on public.%I
         for select to authenticated using (faculty_id = auth.uid())', t, t);
    execute format(
      'create policy %I_insert_own on public.%I
         for insert to authenticated with check (faculty_id = auth.uid())', t, t);
    execute format(
      'create policy %I_update_own on public.%I
         for update to authenticated
         using (faculty_id = auth.uid())
         with check (faculty_id = auth.uid())', t, t);
    execute format(
      'create policy %I_delete_own on public.%I
         for delete to authenticated using (faculty_id = auth.uid())', t, t);
  end loop;
end;
$$;

revoke all on public.profiles, public.classes, public.subjects,
  public.students, public.questions, public.exams, public.packages,
  public.results, public.lab_pairings from anon;
grant select, insert, update, delete
  on public.profiles, public.classes, public.subjects, public.students,
     public.questions, public.exams, public.packages, public.results,
     public.lab_pairings
  to authenticated;
grant all on public.profiles, public.classes, public.subjects,
  public.students, public.questions, public.exams, public.packages,
  public.results, public.lab_pairings to service_role;

-- Compatibility views for portal naming (reads + simple writes; use the
-- base tables for upsert on conflict). security_invoker keeps RLS of the
-- underlying table applied as the calling faculty.
create view public.faculty_profiles
  with (security_invoker = true) as select * from public.profiles;
create view public.exam_drafts
  with (security_invoker = true) as select * from public.exams;
grant select, insert, update, delete
  on public.faculty_profiles, public.exam_drafts to authenticated;
revoke all on public.faculty_profiles, public.exam_drafts from anon;

-- ---------------------------------------------------------------------
-- Lab pairing RPCs (called by the lab server with the anon key +
-- CBT_LAB_PAIRING_TOKEN). SECURITY DEFINER so they can bypass RLS, but
-- every one first resolves the token to exactly one faculty and scopes
-- all reads/writes to that faculty.
-- ---------------------------------------------------------------------
create or replace function public.lab_pairing_faculty(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid;
begin
  if p_token is null or length(p_token) < 16 then
    raise exception 'Invalid lab pairing token.' using errcode = '28000';
  end if;
  update public.lab_pairings
     set last_used_at = now()
   where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and revoked_at is null
     and (expires_at is null or expires_at > now())
  returning faculty_id into v_faculty;
  if v_faculty is null then
    raise exception 'Invalid, expired or revoked lab pairing token.'
      using errcode = '28000';
  end if;
  return v_faculty;
end;
$$;
revoke all on function public.lab_pairing_faculty(text) from public, anon, authenticated;

create or replace function public.lab_list_packages(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid := public.lab_pairing_faculty(p_token);
  v_rows jsonb;
begin
  select coalesce(jsonb_agg(row_to_json(p)::jsonb
                            order by p.published_at desc, p.created_at desc),
                  '[]'::jsonb)
    into v_rows
    from (
      select id, faculty_id, package_id, kind, exam_draft_id, title,
             class_code, subject_code, checksum, summary, status,
             seating_mode, published_at, pulled_at, pull_count,
             last_pulled_by_lab, created_at
        from public.packages
       where faculty_id = v_faculty and kind = 'exam' and status = 'published'
       order by published_at desc, created_at desc
       limit 50
    ) p;
  return v_rows;
end;
$$;

-- Latest published package, or one explicit package_id (re-pull allowed
-- while published/pulled, e.g. the exam moved to another lab).
create or replace function public.lab_pull_package(
  p_token text, p_package_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid := public.lab_pairing_faculty(p_token);
  v_row jsonb;
begin
  select to_jsonb(p) into v_row
    from public.packages p
   where p.faculty_id = v_faculty
     and p.kind = 'exam'
     and case when p_package_id is null
              then p.status = 'published'
              else p.package_id = p_package_id
                   and p.status in ('published', 'pulled')
         end
   order by p.published_at desc, p.created_at desc
   limit 1;
  return v_row;  -- null when nothing published for this faculty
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
  v_faculty uuid := public.lab_pairing_faculty(p_token);
begin
  update public.packages
     set pulled_at = now(),
         pull_count = pull_count + 1,
         last_pulled_by_lab = p_lab_name
   where faculty_id = v_faculty and package_id = p_package_id;
  return found;
end;
$$;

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
  v_faculty uuid := public.lab_pairing_faculty(p_token);
  v_exam_draft_id uuid;
  v_row jsonb;
begin
  if p_package is null
     or p_package ->> 'format' <> 'proctify-sync-v1'
     or p_package ->> 'kind' <> 'results' then
    raise exception 'Not a proctify-sync-v1 results package.'
      using errcode = '22023';
  end if;
  -- Link only to a package this faculty actually published.
  select exam_draft_id into v_exam_draft_id
    from public.packages
   where id = p_exam_package_id and faculty_id = v_faculty;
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
