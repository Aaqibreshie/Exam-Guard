import { createClient as createAdminClient } from '@supabase/supabase-js';

/**
 * Returns a normalized Supabase admin (service-role) client for trusted server routes.
 */
export function getAdminClient() {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
  const supabaseUrl = rawUrl.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    'placeholder-anon-key';

  return createAdminClient(supabaseUrl, serviceKey);
}

/**
 * Resolves the normalized role ('student' | 'teacher' | 'admin') from profiles or user metadata.
 */
export async function getUserRole(adminSupabase, user) {
  if (!user) return 'student';

  try {
    const { data: profile } = await adminSupabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (profile?.role) {
      return String(profile.role).trim().toLowerCase();
    }
  } catch (_) {
    // Fall back to JWT user metadata when profile row is unavailable
  }

  return String(user.user_metadata?.role || 'student').trim().toLowerCase();
}

export function isInstructorRole(role) {
  const normalized = String(role || '').toLowerCase();
  return normalized === 'teacher' || normalized === 'admin';
}

export function isAdminRole(role) {
  return String(role || '').toLowerCase() === 'admin';
}
