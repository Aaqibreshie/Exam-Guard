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
    const requestedRole = String(userData.role || meta.role || 'student').trim().toLowerCase();
    const allowTeacherRole = requestedRole === 'teacher' && (!process.env.TEACHER_INVITE_CODE || userData.role === 'teacher');
    const role = allowTeacherRole ? 'teacher' : 'student';
    const fullName = userData.fullName || meta.full_name || 'User';
    const subject = userData.subject ?? meta.subject ?? null;
    const batch = userData.batch || meta.batch || 'Batch 1 (Morning)';

    // 2. Sign in or initialize session in Supabase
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
        // Confirm email via admin API since our HMAC OTP verified email ownership
        const { data: listData } = await adminSupabase.auth.admin.listUsers({ page: 1, perPage: 100 });
        const matchingUser = listData?.users?.find(u => u.email?.toLowerCase() === cleanEmail);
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

    if (!authUser) {
      const { data: { user } } = await supabase.auth.getUser();
      authUser = user;
    }

    // 3. Upsert profile into public.profiles table via admin client
    if (authUser?.id) {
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
