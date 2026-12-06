import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient } from '@/lib/server-auth';
import { verifyStoredOtp } from '@/lib/otp-store';

export async function POST(request) {
  try {
    const body = await request.json();
    const { email, otp, password } = body;

    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanOtp = String(otp || '').trim();

    if (!cleanEmail || !cleanOtp || cleanOtp.length !== 6) {
      return NextResponse.json({ error: 'Please provide a valid email and 6-digit OTP code.' }, { status: 400 });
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
    const allowTeacherViaSupabaseMeta =
      supabaseVerified && !process.env.TEACHER_INVITE_CODE && String(meta.role || '').toLowerCase() === 'teacher';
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
          await adminSupabase.auth.admin.updateUserById(matchingUser.id, { email_confirm: true });
          const { data: retryData } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password
          });
          authUser = retryData?.user || matchingUser;
        }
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
      await adminSupabase.from('profiles').upsert({
        id: authUser.id,
        full_name: fullName,
        role,
        subject: role === 'student' ? subject : null,
        batch: role === 'student' ? batch : null
      });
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
