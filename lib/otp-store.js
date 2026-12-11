import crypto from 'crypto';
import { getAdminClient } from './server-auth.js';

// Fallback in-memory OTP store (hashed, never stores passwords) used only if DB migration hasn't run yet
const globalOtpStore = globalThis.__examguard_otp_store || new Map();
globalThis.__examguard_otp_store = globalOtpStore;

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ATTEMPTS = 5;

function getOtpSecret() {
  const configured = process.env.OTP_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (configured) return configured;

  if (!globalThis.__examguard_ephemeral_otp_secret) {
    globalThis.__examguard_ephemeral_otp_secret = crypto.randomBytes(32).toString('hex');
  }
  return globalThis.__examguard_ephemeral_otp_secret;
}

function hashOtp(email, otp) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanOtp = String(otp || '').trim();
  return crypto
    .createHmac('sha256', getOtpSecret())
    .update(`${cleanEmail}:${cleanOtp}`)
    .digest('hex');
}

function constantTimeHashMatch(aHex, bHex) {
  try {
    const aBuf = Buffer.from(String(aHex), 'hex');
    const bBuf = Buffer.from(String(bHex), 'hex');
    if (aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

function hasConfiguredSupabaseAdmin() {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  );
}

export async function saveOtp(email, otp, data = {}) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const expiresAtIso = new Date(Date.now() + OTP_TTL_MS).toISOString();
  const otpHash = hashOtp(cleanEmail, otp);

  // Strip sensitive credentials (never store plaintext passwords)
  const { password: _omittedPassword, ...safeMetadata } = data || {};

  if (hasConfiguredSupabaseAdmin()) {
    try {
      const adminSupabase = getAdminClient();
      const { error } = await adminSupabase
        .from('otp_verifications')
        .upsert(
          {
            email: cleanEmail,
            otp_hash: otpHash,
            metadata: safeMetadata,
            attempts: 0,
            expires_at: expiresAtIso,
            created_at: new Date().toISOString()
          },
          { onConflict: 'email' }
        );

      if (!error) {
        return { stored: 'database' };
      }
      console.warn('OTP database store unavailable, falling back to memory store:', error.message);
    } catch (err) {
      console.warn('OTP database store exception, falling back to memory store:', err.message);
    }
  }

  globalOtpStore.set(cleanEmail, {
    otpHash,
    expiresAt: Date.now() + OTP_TTL_MS,
    data: safeMetadata,
    attempts: 0
  });
  return { stored: 'memory' };
}

export async function verifyStoredOtp(email, otp) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const candidateHash = hashOtp(cleanEmail, otp);

  if (hasConfiguredSupabaseAdmin()) {
    try {
      const adminSupabase = getAdminClient();
      const { data: entry, error } = await adminSupabase
        .from('otp_verifications')
        .select('email, otp_hash, metadata, attempts, expires_at')
        .eq('email', cleanEmail)
        .single();

      if (!error && entry) {
        if (Date.now() > new Date(entry.expires_at).getTime()) {
          await adminSupabase.from('otp_verifications').delete().eq('email', cleanEmail);
          return { valid: false, message: 'Verification code has expired. Please request a new code.' };
        }

        if ((entry.attempts || 0) >= MAX_ATTEMPTS) {
          await adminSupabase.from('otp_verifications').delete().eq('email', cleanEmail);
          return { valid: false, message: 'Too many incorrect attempts. Please request a new verification code.' };
        }

        if (!constantTimeHashMatch(entry.otp_hash, candidateHash)) {
          const currentAttempts = entry.attempts || 0;
          const nextAttempts = currentAttempts + 1;
          const { data: casRows } = await adminSupabase
            .from('otp_verifications')
            .update({ attempts: nextAttempts })
            .eq('email', cleanEmail)
            .eq('attempts', currentAttempts)
            .lt('attempts', MAX_ATTEMPTS)
            .select('attempts');

          if (!casRows || casRows.length === 0) {
            return {
              valid: false,
              message: 'Too many or concurrent verification attempts. Please request a new code.'
            };
          }
          return {
            valid: false,
            message: `Incorrect verification code. Please check your code and try again (${MAX_ATTEMPTS - nextAttempts} attempts remaining).`
          };
        }

        const { data: consumed, error: delErr } = await adminSupabase
          .from('otp_verifications')
          .delete()
          .eq('email', cleanEmail)
          .eq('otp_hash', entry.otp_hash)
          .select('email');

        if (delErr || !consumed || consumed.length === 0) {
          return {
            valid: false,
            message: 'Verification code already used or superseded. Please request a new code.'
          };
        }
        return { valid: true, data: entry.metadata || {} };
      }
    } catch (err) {
      console.warn('OTP DB verification check skipped, checking fallback:', err.message);
    }
  }

  // Fallback in-memory check (dev / pre-migration)
  const memEntry = globalOtpStore.get(cleanEmail);
  if (!memEntry) {
    return { valid: false, message: 'No verification code found for this email. Please request a new code.' };
  }

  if (Date.now() > memEntry.expiresAt) {
    globalOtpStore.delete(cleanEmail);
    return { valid: false, message: 'Verification code has expired. Please request a new code.' };
  }

  if (memEntry.attempts >= MAX_ATTEMPTS) {
    globalOtpStore.delete(cleanEmail);
    return { valid: false, message: 'Too many incorrect attempts. Please request a new verification code.' };
  }

  if (!constantTimeHashMatch(memEntry.otpHash, candidateHash)) {
    memEntry.attempts += 1;
    return {
      valid: false,
      message: `Incorrect verification code. Please check your code and try again (${MAX_ATTEMPTS - memEntry.attempts} attempts remaining).`
    };
  }

  const savedData = memEntry.data || {};
  globalOtpStore.delete(cleanEmail);
  return { valid: true, data: savedData };
}
