import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';
import { DEFAULT_RETENTION_DAYS, purgeExpiredEvidence } from '@/lib/evidence-storage';

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);
    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden: Teachers or admins only' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const rawExamId = body?.exam_id || null;
    const requestedDays = Number(body?.older_than_days);
    const olderThanDays = Number.isFinite(requestedDays)
      ? Math.max(7, Math.min(3650, Math.floor(requestedDays)))
      : DEFAULT_RETENTION_DAYS;

    let result;
    if (rawExamId) {
      const { data: examRow } = await adminSupabase
        .from('exams')
        .select('id, created_by')
        .eq('id', rawExamId)
        .single();

      if (!examRow) {
        return NextResponse.json({ error: 'Exam not found' }, { status: 404 });
      }
      if (!isAdminRole(role) && examRow.created_by !== user.id) {
        return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
      }

      result = await purgeExpiredEvidence({
        adminSupabase,
        examId: rawExamId,
        olderThanDays,
        limit: 200,
      });
    } else if (isAdminRole(role)) {
      result = await purgeExpiredEvidence({
        adminSupabase,
        olderThanDays,
        limit: 200,
      });
    } else {
      const { data: ownedExams, error: examErr } = await adminSupabase
        .from('exams')
        .select('id')
        .eq('created_by', user.id);

      if (examErr) throw examErr;

      result = await purgeExpiredEvidence({
        adminSupabase,
        examIds: (ownedExams || []).map((e) => e.id),
        olderThanDays,
        limit: 200,
      });
    }

    if (result?.error) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      purgedCount: result?.purgedCount || 0,
      skipped: result?.skipped || 0,
      olderThanDays,
      schemaMissing: Boolean(result?.schemaMissing),
    });
  } catch (error) {
    console.error('Purge evidence error:', error);
    return NextResponse.json({ error: error.message || 'Purge failed' }, { status: 500 });
  }
}
