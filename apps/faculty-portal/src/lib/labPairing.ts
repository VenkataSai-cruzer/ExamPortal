import { supabase } from './supabase';

export interface LabPairing {
  id: string; lab_name: string; token_prefix: string | null;
  expires_at: string | null; revoked_at: string | null;
  last_used_at: string | null; created_at: string;
  /** Auto-generated package key. Only fetched on demand for the owner
   *  (see getLabPackageKey); never listed, shown, or copied in the UI. */
  package_key?: string | null;
}

const hex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Active = not revoked and not expired. Lists are newest-first, so the
 *  first active pairing is the latest active lab (the Publish default). */
export function isActiveLabPairing(lab: LabPairing, at = Date.now()): boolean {
  return !lab.revoked_at && (!lab.expires_at || new Date(lab.expires_at).getTime() > at);
}

/** Raw token shown once; only its SHA-256 hash is stored in lab_pairings. */
export function generateLabToken(): string {
  return `proctify_lab_${hex(crypto.getRandomValues(new Uint8Array(24)))}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(new Uint8Array(digest));
}

export function labEnvSnippet(opts: {
  supabaseUrl: string; anonKey: string; token: string; labName: string;
}): string {
  return [
    `CBT_SUPABASE_URL=${opts.supabaseUrl}`,
    `CBT_LAB_PAIRING_TOKEN=${opts.token}`,
    `CBT_SUPABASE_ANON_KEY=${opts.anonKey}`,
    `CBT_LAB_NAME=${opts.labName}`,
    // No package-key line: the key is auto-generated with the pairing and
    // fetched automatically by the portal and the paired lab.
  ].join('\n');
}

function client() {
  if (!supabase) throw new Error('Sign in with Google first — lab pairing needs your account.');
  return supabase;
}

export async function listLabPairings(): Promise<LabPairing[]> {
  const { data, error } = await client()
    .from('lab_pairings')
    .select('id,lab_name,token_prefix,expires_at,revoked_at,last_used_at,created_at')
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data || []) as LabPairing[];
}

/** 64 hex chars (32 random bytes) — generated automatically, never typed. */
export function generatePackageKey(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Creates a pairing and returns the raw token ONCE (never stored/readable
 * again). The lab's package key is auto-generated here and stored in
 * lab_pairings.package_key; faculty never see, enter, generate, or copy it.
 */
export async function createLabPairing(facultyId: string, labName: string): Promise<string> {
  const token = generateLabToken();
  const { error } = await client().from('lab_pairings').insert({
    faculty_id: facultyId,
    lab_name: labName.trim() || 'Lab 1',
    token_hash: await sha256Hex(token),
    token_prefix: token.slice(0, 17),
    package_key: generatePackageKey(),
  });
  if (error) throw new Error(error.message);
  return token;
}

export async function revokeLabPairing(id: string): Promise<void> {
  const { error } = await client()
    .from('lab_pairings')
    .update({ revoked_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

/**
 * Fetch the selected lab's automatic package key. RLS scopes lab_pairings
 * to the owning faculty, so only the owner can read it. The key is used
 * in memory to sign/verify a package and is never displayed or stored
 * in the browser.
 */
export async function getLabPackageKey(labId: string): Promise<string> {
  const { data, error } = await client()
    .from('lab_pairings')
    .select('package_key')
    .eq('id', labId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const raw = String((data as { package_key?: string | null } | null)?.package_key || '').trim();
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? raw.toLowerCase() : raw;
  if (!/^[0-9a-f]{64}$/.test(key) && !/^[A-Za-z0-9+/]{43}=$/.test(key)) {
    throw new Error('The selected lab has no automatic package key yet — revoke that pairing in Labs and create a new one, then try again.');
  }
  return key;
}
