import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, parseJsonObject } from '@/lib/server-auth';
import { saveAnswerBatch } from '@/lib/answer-persistence';
import { getSubmissionDeadlineMs } from '@/lib/submission-guard';

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const adminSupabase = getAdminClient();
    const { submission_id, answers } = body;

    if (
      !submission_id ||
      !answers ||
      typeof answers !== 'object' ||
      Array.isArray(answers) ||
      Object.keys(answers).length === 0
    ) {
      return NextResponse.json({ success: true, message: 'No answers to save' });
    }

    // Verify submission belongs to user
    const { data: submission } = await adminSupabase
      .from('submissions')
      .select('exam_id, student_id, status, started_at')
      .eq('id', submission_id)
      .single();

    if (!submission || submission.student_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (submission.status !== 'in_progress') {
      return NextResponse.json({ error: 'Exam already submitted' }, { status: 400 });
    }

    const [{ data: examMeta }, { data: validQuestions }] = await Promise.all([
      adminSupabase
        .from('exams')
        .select('duration_minutes, end_time')
        .eq('id', submission.exam_id)
        .single(),
      adminSupabase
        .from('questions')
        .select('id')
        .eq('exam_id', submission.exam_id),
    ]);

    const deadlineMs = getSubmissionDeadlineMs(submission, examMeta);
    if (deadlineMs && Date.now() > deadlineMs) {
      return NextResponse.json({ error: 'Examination time limit exceeded' }, { status: 403 });
    }

    const validQuestionIds = new Set((validQuestions || []).map((q) => q.id));
    const rows = Object.entries(answers)
      .filter(([qid, val]) => validQuestionIds.has(qid) && val !== undefined && val !== null)
      .map(([question_id, student_answer]) => ({
        submission_id,
        question_id,
        student_answer: String(student_answer)
      }));

    if (rows.length === 0) {
      return NextResponse.json({ success: true, message: 'No valid answers to save' });
    }

    await saveAnswerBatch(adminSupabase, submission_id, rows, ['student_answer']);

    return NextResponse.json({ success: true, timestamp: new Date().toISOString() });
  } catch (error) {
    console.error('Auto-save error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
