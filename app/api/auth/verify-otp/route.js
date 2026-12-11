import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient } from '@/lib/server-auth';
import { verifyStoredOtp } from '@/lib/otp-store';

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
    const { email, otp, password, inviteCode } = body;

    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanOtp = typeof otp === 'string' ? otp.trim() : '';

    if (!cleanEmail || !/^\d{6}$/.test(cleanOtp)) {
      return NextResponse.json({ error: 'Please provide a valid email and 6-digit OTP code.' }, { status: 400 });
    }

    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return NextResponse.json(
        { error: 'Server authentication service is not configured.' },
        { status: 500 }
      );
    }

    // 1. Verify against hashed persistent OTP store
    const storeResult = await verifyStoredOtp(cleanEmail, cleanOtp);

    // Also try Supabase native verifyOtp in parallel if custom store didn't verify
    const supabase = await createClient();
    const adminSupabase = getAdminClient();
    let supabaseVerified = false;
    let supabaseUser = null;

    if (!storeResult.valid) {
      try {
        const { data, error } = await supabase.auth.verifyOtp({
          email: cleanEmail,
          token: cleanOtp,
          type: 'signup'
        });
        if (!error && data?.user) {
          supabaseVerified = true;
          supabaseUser = data.user;
        }
      } catch (_) {}
    }

    if (!storeResult.valid && !supabaseVerified) {
      return NextResponse.json({
        error: storeResult.message || 'Invalid or expired 6-digit verification code.'
      }, { status: 400 });
    }

    const userData = storeResult.data || {};
    const meta = supabaseUser?.user_metadata || {};
    const configuredInvite = String(process.env.TEACHER_INVITE_CODE || '').trim();
    const inviteMatches = !configuredInvite || String(inviteCode || '').trim() === configuredInvite;
    const allowTeacherViaSupabaseMeta =
      supabaseVerified && inviteMatches && String(meta.role || '').toLowerCase() === 'teacher';
    const allowTeacherFromOtpStore =
      storeResult.valid && String(userData.role || '').toLowerCase() === 'teacher';
    const role = (allowTeacherFromOtpStore || allowTeacherViaSupabaseMeta) ? 'teacher' : 'student';
    const fullName = userData.fullName || meta.full_name || 'User';
    const subject = userData.subject ?? meta.subject ?? null;
    const batch = userData.batch || meta.batch || 'Batch 1 (Morning)';

    if (!supabaseUser && !password) {
      return NextResponse.json(
        { error: 'Password is required to complete email verification.' },
        { status: 400 }
      );
    }

    // 2. Sign in or initialize session in Supabase (never adopt an unrelated cookie session)
    let authUser = supabaseUser;
    if (!authUser && password) {
      const { data: signInData, error: signInErr } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password
      });
      if (signInData?.user) {
        authUser = signInData.user;
      } else if (
        signInErr?.message?.toLowerCase().includes('email not confirmed') &&
        process.env.SUPABASE_SERVICE_ROLE_KEY
      ) {
        // Confirm email via paginated admin lookup since our HMAC OTP verified email ownership
        let matchingUser = null;
        for (let page = 1; page <= 20; page++) {
          const { data: listData } = await adminSupabase.auth.admin.listUsers({ page, perPage: 200 });
          const users = listData?.users || [];
          matchingUser = users.find((u) => u.email?.toLowerCase() === cleanEmail) || null;
          if (matchingUser || users.length < 200) break;
        }
        if (matchingUser) {
          const wasConfirmed = Boolean(matchingUser.email_confirmed_at);
          await adminSupabase.auth.admin.updateUserById(matchingUser.id, { email_confirm: true });
          const { data: retryData, error: retryErr } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password
          });
          if (retryErr || !retryData?.user) {
            if (!wasConfirmed) {
              try {
                await adminSupabase.auth.admin.updateUserById(matchingUser.id, { email_confirm: false });
              } catch (_) {}
            }
            return NextResponse.json(
              { error: 'Invalid password for this account. Please use the password entered during signup.' },
              { status: 401 }
            );
          }
          authUser = retryData.user;
        }
      } else if (signInErr) {
        return NextResponse.json(
          { error: signInErr.message || 'Invalid email or password.' },
          { status: 401 }
        );
      }
    }

    if (!authUser?.id && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      return NextResponse.json(
        { error: 'Account could not be located or signed in. Please sign up again or try logging in.' },
        { status: 400 }
      );
    }

    // 3. Upsert profile into public.profiles table via admin client only for verified email user
    if (authUser?.id && String(authUser.email || '').trim().toLowerCase() === cleanEmail) {
      const { error: upsertErr } = await adminSupabase.from('profiles').upsert({
        id: authUser.id,
        full_name: fullName,
        role,
        subject: role === 'student' ? subject : null,
        batch: role === 'student' ? batch : null
      });
      if (upsertErr) {
        console.error('Failed to upsert verified user profile:', upsertErr);
        return NextResponse.json({ error: 'Failed to finalize account profile.' }, { status: 500 });
      }
    }

    return NextResponse.json({
      success: true,
      role,
      message: 'Email successfully verified!'
    });
  } catch (err) {
    console.error('Verify OTP Handler Error:', err);
    return NextResponse.json({ error: err.message || 'Failed to verify OTP code.' }, { status: 500 });
  }
}
