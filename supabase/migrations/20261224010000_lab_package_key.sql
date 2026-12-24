-- Auto package key for paired labs.
--
-- The Faculty Portal generates the 32-byte package key when it creates a
-- lab pairing and stores it on that pairing row, so the lab server no
-- longer needs CBT_SYNC_PACKAGE_KEY typed into services/backend/.env by
-- hand (the env var remains only as a legacy fallback for pairings made
-- before this migration). The key signs/encrypts proctify-sync-v1
-- packages for that one faculty, so it is a secret:
--   * RLS keeps every lab_pairings row (package_key included) visible
--     and writable only by its owning faculty (faculty_id = auth.uid());
--     anon gets no direct table access at all.
--   * The lab server reads its key only through lab_get_package_key(),
--     which returns the key solely for a valid (unexpired, unrevoked)
--     pairing token and raises for any other token.
--
-- Apply after 20261224000000_faculty_portal.sql with the Supabase CLI
-- (`supabase db push`) or paste into the Supabase dashboard SQL editor.

alter table public.lab_pairings
  add column if not exists package_key text
  check (package_key is null
         or package_key ~ '^[0-9a-fA-F]{64}$'
         or package_key ~ '^[A-Za-z0-9+/]{43}=$'
         or package_key ~ '^[A-Za-z0-9_-]{43}$');

comment on column public.lab_pairings.package_key is
  '32-byte proctify-sync-v1 package key (64 hex or base64) for this '
  'pairing; owner-only via RLS, lab reads it via lab_get_package_key. '
  'Null on legacy pairings, whose labs fall back to CBT_SYNC_PACKAGE_KEY.';

-- Owner-only RLS, restated explicitly now that the row carries a secret.
-- (Same policies as the base migration; dropped/recreated so this file
-- is self-contained and idempotent.)
alter table public.lab_pairings enable row level security;

drop policy if exists lab_pairings_select_own on public.lab_pairings;
create policy lab_pairings_select_own on public.lab_pairings
  for select to authenticated using (faculty_id = auth.uid());
drop policy if exists lab_pairings_insert_own on public.lab_pairings;
create policy lab_pairings_insert_own on public.lab_pairings
  for insert to authenticated with check (faculty_id = auth.uid());
drop policy if exists lab_pairings_update_own on public.lab_pairings;
create policy lab_pairings_update_own on public.lab_pairings
  for update to authenticated
  using (faculty_id = auth.uid()) with check (faculty_id = auth.uid());
drop policy if exists lab_pairings_delete_own on public.lab_pairings;
create policy lab_pairings_delete_own on public.lab_pairings
  for delete to authenticated using (faculty_id = auth.uid());

revoke all on public.lab_pairings from anon;
grant select, insert, update, delete on public.lab_pairings to authenticated;
grant all on public.lab_pairings to service_role;

-- Lab reads its package key with the anon key + pairing token, exactly
-- like the other lab_* RPCs. SECURITY DEFINER bypasses RLS, so the
-- token check is the gate: lab_pairing_faculty() raises for a missing,
-- unknown, expired or revoked token (and stamps last_used_at), and the
-- select below re-matches the token hash + validity window, so a key is
-- returned only for that one valid pairing. A legacy pairing with no
-- key yet returns null, telling the lab to use its env fallback.
create or replace function public.lab_get_package_key(p_token text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_faculty uuid := public.lab_pairing_faculty(p_token);
  v_key text;
begin
  select package_key into v_key
    from public.lab_pairings
   where faculty_id = v_faculty
     and token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and revoked_at is null
     and (expires_at is null or expires_at > now());
  return v_key;
end;
$$;
revoke all on function public.lab_get_package_key(text) from public;
grant execute on function public.lab_get_package_key(text)
  to anon, authenticated;
