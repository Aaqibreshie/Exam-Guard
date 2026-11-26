import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';

const SEVERE_EVENTS = new Set([
  'tab_switch',
  'window_blur',
  'copy_paste',
  'ai_paste_detected',
  'llm_burst_detected',
  'dual_monitor_detected',
  'fullscreen_exit',
  'multiple_faces_detected',
  'student_absent',
  'severe_head_turn_detected',
  'repeated_offscreen_glance',
  'sudden_movement_detected',
  'sidecar_disconnected',
  'camera_permission_denied',
  'camera_obstructed'
]);

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const body = await request.json();
    const { submission_id, event_type, details, increment_warning } = body;

    if (!submission_id || !event_type) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const { data: submission } = await adminSupabase
      .from('submissions')
      .select('student_id, warning_count, status')
      .eq('id', submission_id)
      .single();

    if (!submission || submission.student_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (submission.status !== 'in_progress') {
      return NextResponse.json({ success: true, warning_count: submission.warning_count || 0 });
    }

    const { error: logError } = await adminSupabase
      .from('cheat_logs')
      .insert({
        submission_id,
        event_type,
        details
      });

    if (logError) throw logError;

    const shouldIncrement =
      typeof increment_warning === 'boolean' ? increment_warning : SEVERE_EVENTS.has(event_type);

    let newWarningCount = submission.warning_count || 0;
    if (shouldIncrement) {
      newWarningCount += 1;
      await adminSupabase
        .from('submissions')
        .update({ warning_count: newWarningCount })
        .eq('id', submission_id);
    }

    return NextResponse.json({ success: true, warning_count: newWarningCount });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function GET(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const submission_id = searchParams.get('submission_id');

    if (!submission_id) return NextResponse.json({ error: 'submission_id required' }, { status: 400 });

    if (!isAdminRole(role)) {
      const { data: subRow } = await adminSupabase
        .from('submissions')
        .select('exam_id')
        .eq('id', submission_id)
        .single();

      if (!subRow) {
        return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
      }

      const { data: examRow } = await adminSupabase
        .from('exams')
        .select('created_by')
        .eq('id', subRow.exam_id)
        .single();

      if (!examRow || examRow.created_by !== user.id) {
        return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
      }
    }

    const { data: logs, error } = await adminSupabase
      .from('cheat_logs')
      .select('*')
      .eq('submission_id', submission_id)
      .order('created_at', { ascending: false });

    if (error) throw error;
    return NextResponse.json({ logs });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
