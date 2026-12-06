import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { createClient } from '@/lib/supabase/server';
import { saveOtp } from '@/lib/otp-store';
import { sendOtpEmail } from '@/lib/email-service';
import { validatePublicSignupRole } from '@/lib/submission-guard';

export async function POST(request) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request payload.' }, { status: 400 });
    }
    const { email, fullName, password, role, subject, batch, inviteCode } = body;

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json({ error: 'Please provide a valid email address.' }, { status: 400 });
    }

    if (!password || password.length < 6) {
      return NextResponse.json({ error: 'Password must be at least 6 characters long.' }, { status: 400 });
    }

    const roleCheck = validatePublicSignupRole({
      role,
      inviteCode,
      configuredTeacherInviteCode: process.env.TEACHER_INVITE_CODE,
    });
    if (!roleCheck.allowed) {
      return NextResponse.json({ error: roleCheck.error }, { status: roleCheck.status });
    }
    const safeRole = roleCheck.role;

    // Generate cryptographically random 6-digit OTP
    const otpCode = crypto.randomInt(100000, 1000000).toString();

    // Store hashed OTP + non-sensitive profile metadata (never plaintext password)
    await saveOtp(cleanEmail, otpCode, {
      fullName: fullName?.trim() || 'User',
      role: safeRole,
      subject: safeRole === 'student' ? subject : null,
      batch: safeRole === 'student' ? batch : null
    });

    console.log(`\n========================================`);
    console.log(`🛡️ [ExamGuard Security] Generated 6-Digit OTP for ${cleanEmail}`);
    console.log(`========================================\n`);

    // 1. Try sending via direct SMTP if configured
    const smtpResult = await sendOtpEmail({
      email: cleanEmail,
      otp: otpCode,
      fullName
    });

    let supabaseSent = false;
    let rateLimitMessage = '';

    // 2. Try sending via Supabase Auth
    try {
      const supabase = await createClient();
      const { error: signUpError } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            full_name: fullName?.trim() || 'User',
            role: safeRole,
            subject: safeRole === 'student' ? subject : null,
            batch: safeRole === 'student' ? batch : null
          }
        }
      });

      if (signUpError) {
        const msgLower = String(signUpError.message || '').toLowerCase();
        console.warn('Supabase auth note:', signUpError.message);
        if (msgLower.includes('already registered') || msgLower.includes('already exists')) {
          let isAlreadyConfirmed = false;
          let unconfirmedUserId = null;
          if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
            try {
              const { getAdminClient } = await import('@/lib/server-auth');
              const adminSupabase = getAdminClient();
              for (let page = 1; page <= 10; page++) {
                const { data: listData } = await adminSupabase.auth.admin.listUsers({ page, perPage: 200 });
                const users = listData?.users || [];
                const found = users.find((u) => u.email?.toLowerCase() === cleanEmail);
                if (found) {
                  isAlreadyConfirmed = Boolean(found.email_confirmed_at);
                  if (!isAlreadyConfirmed) unconfirmedUserId = found.id;
                  break;
                }
                if (users.length < 200) break;
              }
              if (unconfirmedUserId) {
                await adminSupabase.auth.admin.updateUserById(unconfirmedUserId, {
                  password,
                  user_metadata: {
                    full_name: fullName?.trim() || 'User',
                    role: safeRole,
                    subject: safeRole === 'student' ? subject : null,
                    batch: safeRole === 'student' ? batch : null,
                  },
                });
              }
            } catch (_) {}
          }
          if (isAlreadyConfirmed) {
            return NextResponse.json(
              { error: 'An account with this email already exists. Please sign in instead.' },
              { status: 409 }
            );
          }
          // Unconfirmed user retrying or clicking Resend OTP: trigger native resend when available
          try {
            const { error: resendErr } = await supabase.auth.resend({
              type: 'signup',
              email: cleanEmail,
            });
            if (!resendErr) supabaseSent = true;
          } catch (_) {}
        } else if (msgLower.includes('rate limit')) {
          rateLimitMessage = 'Supabase email rate limit exceeded.';
        } else if (!smtpResult.success) {
          return NextResponse.json(
            { error: signUpError.message || 'Unable to initiate account registration.' },
            { status: 400 }
          );
        }
      } else {
        supabaseSent = true;
      }
    } catch (sbErr) {
      console.warn('Supabase signup dispatch notice:', sbErr.message);
    }

    // If neither SMTP nor Supabase could dispatch and signup hit rate limit, report clearly
    if (!smtpResult.success && !supabaseSent && rateLimitMessage) {
      return NextResponse.json(
        { error: 'Email delivery rate limit reached. Please wait a moment and try again.' },
        { status: 429 }
      );
    }

    // Respond without ever exposing the OTP on screen
    return NextResponse.json({
      success: true,
      message: `A 6-digit verification code has been dispatched to ${cleanEmail}. Please check your inbox and spam folder.`
    });

  } catch (err) {
    console.error('Send OTP Handler Error:', err);
    return NextResponse.json({ error: err.message || 'Failed to send OTP code.' }, { status: 500 });
  }
}
