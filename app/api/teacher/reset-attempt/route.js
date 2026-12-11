import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole, parseJsonObject } from '@/lib/server-auth';
import { deleteSubmissionEvidence } from '@/lib/evidence-storage';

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

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const {
      submission_id,
      mode = 'reopen', // 'reopen' | 'reset'
      extra_minutes = 15,
      reset_warnings = true,
    } = body;

    if (!submission_id) {
      return NextResponse.json({ error: 'submission_id is required' }, { status: 400 });
    }
    if (mode !== 'reopen' && mode !== 'reset') {
      return NextResponse.json({ error: "Invalid mode: must be 'reopen' or 'reset'" }, { status: 400 });
    }

    const { data: submission, error: subErr } = await adminSupabase
      .from('submissions')
      .select('id, exam_id, student_id, status, warning_count')
      .eq('id', submission_id)
      .single();

    if (subErr || !submission) {
      return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    }

    const { data: examRow, error: examErr } = await adminSupabase
      .from('exams')
      .select('id, created_by, duration_minutes, end_time, max_warnings')
      .eq('id', submission.exam_id)
      .single();

    if (examErr || !examRow) {
      return NextResponse.json({ error: 'Parent exam not found' }, { status: 404 });
    }

    if (examRow.created_by !== user.id && !isAdminRole(role)) {
      return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
    }

    if (mode === 'reset') {
      await deleteSubmissionEvidence(adminSupabase, submission_id);
      await adminSupabase.from('cheat_logs').delete().eq('submission_id', submission_id);
      await adminSupabase.from('answers').delete().eq('submission_id', submission_id);
      const { error: delErr } = await adminSupabase.from('submissions').delete().eq('id', submission_id);
      if (delErr) throw delErr;

      return NextResponse.json({
        success: true,
        mode: 'reset',
        deleted_submission_id: submission_id,
        message: 'Attempt completely reset. Candidate can start fresh.'
      });
    }

    const durationMins = Math.max(1, Number(examRow.duration_minutes) || 60);
    const requestedExtra = Math.max(1, Math.min(durationMins, parseInt(extra_minutes, 10) || 15));
    const adjustedStartedAt = new Date(
      Date.now() - Math.max(0, (durationMins - requestedExtra) * 60 * 1000)
    ).toISOString();

    const updatePayload = {
      status: 'in_progress',
      submitted_at: null,
      auto_submitted: false,
      started_at: adjustedStartedAt,
    };
    const effectiveMaxWarnings = examRow.max_warnings ?? 3;
    if (reset_warnings) {
      updatePayload.warning_count = 0;
    } else if (submission.status === 'expelled') {
      // Lower warning_count below the expulsion threshold so the candidate is not immediately re-expelled on submit
      updatePayload.warning_count = effectiveMaxWarnings === 0
        ? 0
        : Math.max(0, Math.min(Number(submission.warning_count) || 0, effectiveMaxWarnings - 1));
    }

    const { data: updatedSub, error: updErr } = await adminSupabase
      .from('submissions')
      .update(updatePayload)
      .eq('id', submission_id)
      .select()
      .single();

    if (updErr) throw updErr;

    const endWindowClosed = Boolean(examRow.end_time && Date.now() > new Date(examRow.end_time).getTime());

    return NextResponse.json({
      success: true,
      mode: 'reopen',
      submission: updatedSub,
      granted_minutes: requestedExtra,
      end_window_warning: endWindowClosed
        ? 'The exam End Window has already passed. Update the End Window in Exam Settings so the candidate can re-enter.'
        : null,
    });
  } catch (err) {
    console.error('Reset attempt error:', err);
    return NextResponse.json({ error: err.message || 'Failed to update attempt' }, { status: 500 });
  }
}
