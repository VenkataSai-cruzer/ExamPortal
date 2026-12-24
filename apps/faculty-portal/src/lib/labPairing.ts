import { supabase } from './supabase';

export interface LabPairing {
  id: string; lab_name: string; token_prefix: string | null;
  expires_at: string | null; revoked_at: string | null;
  last_used_at: string | null; created_at: string;
}

const hex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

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
    'CBT_SYNC_PACKAGE_KEY=<same 64-hex key you enter when publishing>',
  ].join('\n');
}

function client() {
  if (!supabase) throw new Error('Sign in with Gmail first — lab pairing needs your account.');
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

/** Creates pairing, returns raw token ONCE (never stored/readable again). */
export async function createLabPairing(facultyId: string, labName: string): Promise<string> {
  const token = generateLabToken();
  const { error } = await client().from('lab_pairings').insert({
    faculty_id: facultyId,
    lab_name: labName.trim() || 'Lab 1',
    token_hash: await sha256Hex(token),
    token_prefix: token.slice(0, 17),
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
