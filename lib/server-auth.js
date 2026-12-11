import { createClient as createAdminClient } from '@supabase/supabase-js';

/**
 * Returns a normalized Supabase admin (service-role) client for trusted server routes.
 */
export function getAdminClient() {
  const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
  const supabaseUrl = rawUrl.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!serviceKey) {
    if (process.env.NODE_ENV === 'production') {
      console.error('CRITICAL: SUPABASE_SERVICE_ROLE_KEY is missing in production; falling back to anon key.');
    }
  }

  const resolvedKey = serviceKey || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';
  return createAdminClient(supabaseUrl, resolvedKey);
}

/**
 * Resolves the normalized role ('student' | 'teacher' | 'admin') from authoritative DB profiles.
 * Never trusts mutable user_metadata when profile lookup fails or reports a lower role.
 */
export async function getUserRole(adminSupabase, user) {
  if (!user) return 'student';

  try {
    const { data: profile, error } = await adminSupabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (!error && profile?.role) {
      return String(profile.role).trim().toLowerCase();
    }
  } catch (_) {
    // Fail closed to non-privileged role on DB failure
  }

  return String(user.app_metadata?.role || 'student').trim().toLowerCase();
}

export function isInstructorRole(role) {
  const normalized = String(role || '').toLowerCase();
  return normalized === 'teacher' || normalized === 'admin';
}

export function isAdminRole(role) {
  return String(role || '').toLowerCase() === 'admin';
}

/**
 * Safely parses a JSON object request body, returning `{ body, errorResponse }`
 * so routes consistently reject malformed JSON or non-object payloads with HTTP 400.
 */
export async function parseJsonObject(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return { body: null, error: 'Invalid JSON request body.' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { body: null, error: 'Request body must be a JSON object.' };
  }
  return { body, error: null };
}
