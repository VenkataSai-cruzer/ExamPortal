import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { FacultyProfile } from './types';

export const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
export const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

/** Configured only when BOTH env vars are present; otherwise demo mode. */
export const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    })
  : null;

/** Gmail sign-in via Supabase Google OAuth. Account is auto-created on first login. */
export async function signInWithGmail(): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).');
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin + window.location.pathname,
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) throw error;
}

export async function signOut(): Promise<void> {
  if (supabase) await supabase.auth.signOut();
}

export function profileFromUser(user: User): FacultyProfile {
  const meta: Record<string, any> = user.user_metadata || {};
  return {
    id: user.id,
    email: user.email || '',
    full_name: meta.full_name || meta.name || null,
    avatar_url: meta.avatar_url || meta.picture || null,
  };
}

/**
 * Auto-create / refresh the faculty profile row on every login.
 * Table: profiles (id = auth user id). See supabase/migrations at repo root.
 */
export async function upsertProfile(user: User): Promise<FacultyProfile> {
  const profile = profileFromUser(user);
  if (!supabase) return profile;
  const { data, error } = await supabase
    .from('profiles')
    .upsert(
      { ...profile, updated_at: new Date().toISOString() },
      { onConflict: 'id' },
    )
    .select('id,email,full_name,avatar_url')
    .single();
  if (error) throw new Error(`Profile setup failed: ${error.message}`);
  return data as FacultyProfile;
}
