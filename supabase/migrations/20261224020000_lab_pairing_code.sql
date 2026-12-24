-- Short pairing-code flow: Faculty Portal shows a 6-digit code for
-- 10 minutes; Teacher Hybrid exchanges it once for lab config.
-- Only the code hash is stored. Exchange is one-time, rate-limited,
-- and rotates the pairing token server-side (raw token never stored).

alter table public.lab_pairings
  add column if not exists pairing_code_hash text
    check (pairing_code_hash is null or pairing_code_hash ~ '^[0-9a-f]{64}$'),
  add column if not exists pairing_code_expires_at timestamptz,
  add column if not exists pairing_code_used_at timestamptz,
  add column if not exists pairing_code_attempts integer not null default 0;

create unique index if not exists lab_pairings_active_code_idx
  on public.lab_pairings (pairing_code_hash)
  where pairing_code_hash is not null and pairing_code_used_at is null;

create table if not exists public.lab_pairing_code_attempts (
  id bigint generated always as identity primary key,
  attempted_at timestamptz not null default now()
);
alter table public.lab_pairing_code_attempts enable row level security;
revoke all on public.lab_pairing_code_attempts from anon, authenticated;
grant all on public.lab_pairing_code_attempts to service_role;

create or replace function public.lab_exchange_pairing_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.lab_pairings%rowtype;
  v_token text;
  v_recent integer;
begin
  if p_code is null or p_code !~ '^[0-9]{6}$' then
    raise exception 'Enter the 6-digit pairing code.' using errcode = '22023';
  end if;
  delete from public.lab_pairing_code_attempts
   where attempted_at < now() - interval '10 minutes';
  select count(*) into v_recent
    from public.lab_pairing_code_attempts
   where attempted_at > now() - interval '1 minute';
  if v_recent >= 20 then
    raise exception 'Too many pairing attempts. Wait a minute and try again.'
      using errcode = '28000';
  end if;
  insert into public.lab_pairing_code_attempts default values;

  select * into v_row
    from public.lab_pairings
   where pairing_code_hash = encode(sha256(convert_to(p_code, 'UTF8')), 'hex')
     and pairing_code_used_at is null
     and pairing_code_expires_at > now()
     and revoked_at is null
     and (expires_at is null or expires_at > now())
   for update;
  if not found then
    raise exception 'Pairing code is wrong or expired. Create a new code in Faculty Portal > Labs.'
      using errcode = '28000';
  end if;
  if v_row.pairing_code_attempts >= 5 then
    update public.lab_pairings
       set pairing_code_used_at = now(), pairing_code_hash = null
     where id = v_row.id;
    raise exception 'Pairing code locked. Create a new code in Faculty Portal > Labs.'
      using errcode = '28000';
  end if;

  v_token := 'proctify_lab_' || replace(
    gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  update public.lab_pairings
     set token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'),
         token_prefix = left(v_token, 17),
         pairing_code_hash = null,
         pairing_code_expires_at = null,
         pairing_code_used_at = now(),
         last_used_at = now()
   where id = v_row.id;
  return jsonb_build_object(
    'pairing_token', v_token,
    'lab_name', v_row.lab_name,
    'faculty_id', v_row.faculty_id,
    'package_key', v_row.package_key
  );
end;
$$;
revoke all on function public.lab_exchange_pairing_code(text) from public;
grant execute on function public.lab_exchange_pairing_code(text)
  to anon, authenticated;
