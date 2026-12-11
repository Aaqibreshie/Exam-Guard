import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';
import { saveAnswerBatch } from '@/lib/answer-persistence';

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden: Teachers or admins only' }, { status: 403 });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }
    const { submission_id, breakdown } = body;

    if (!submission_id || !breakdown || !Array.isArray(breakdown)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }

    // Verify exam ownership unless admin
    const { data: submissionRow, error: subLookupErr } = await adminSupabase
      .from('submissions')
      .select('id, exam_id')
      .eq('id', submission_id)
      .single();

    if (subLookupErr || !submissionRow) {
      return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    }

    if (!isAdminRole(role)) {
      const { data: examRow } = await adminSupabase
        .from('exams')
        .select('created_by')
        .eq('id', submissionRow.exam_id)
        .single();

      if (!examRow || examRow.created_by !== user.id) {
        return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
      }
    }

    const { data: examQuestions, error: qErr } = await adminSupabase
      .from('questions')
      .select('id, points')
      .eq('exam_id', submissionRow.exam_id);

    if (qErr) throw qErr;

    const { data: existingAnswers, error: ansFetchErr } = await adminSupabase
      .from('answers')
      .select('question_id, points_earned')
      .eq('submission_id', submission_id);

    if (ansFetchErr) throw ansFetchErr;

    const existingPointsMap = new Map();
    for (const ansRow of existingAnswers || []) {
      existingPointsMap.set(ansRow.question_id, Math.max(0, Number(ansRow.points_earned) || 0));
    }

    const questionPointsMap = new Map();
    for (const qRow of examQuestions || []) {
      questionPointsMap.set(qRow.id, Math.max(1, parseInt(qRow.points, 10) || 1));
    }

    // Deduplicate breakdown by question id and enforce authoritative DB question points
    const dedupedBreakdownMap = new Map();
    for (const item of breakdown) {
      if (item?.id && questionPointsMap.has(item.id)) {
        dedupedBreakdownMap.set(item.id, item);
      }
    }

    let totalScore = 0;
    let totalPossible = 0;
    const rows = [];

    for (const [qId, maxPts] of questionPointsMap.entries()) {
      totalPossible += maxPts;
      const gradedItem = dedupedBreakdownMap.get(qId);
      if (!gradedItem) {
        totalScore += Math.min(maxPts, existingPointsMap.get(qId) || 0);
        continue;
      }

      const rawEarned = Number(gradedItem.points_earned);
      const earned = Math.max(0, Math.min(maxPts, Number.isFinite(rawEarned) ? Math.round(rawEarned) : 0));
      totalScore += earned;

      rows.push({
        submission_id,
        question_id: qId,
        student_answer: gradedItem.student_answer || '',
        is_correct: typeof gradedItem.is_correct === 'boolean' ? gradedItem.is_correct : null,
        points_earned: earned
      });
    }

    if (rows.length > 0) {
      await saveAnswerBatch(adminSupabase, submission_id, rows, ['is_correct', 'points_earned']);
    }

    const percentage = totalPossible > 0 ? Math.round(((totalScore / totalPossible) * 100) * 100) / 100 : 0;

    // Update the submission total score
    const { data: updatedSub, error: subError } = await adminSupabase
      .from('submissions')
      .update({
        score: totalScore,
        total_possible: totalPossible,
        percentage: percentage
      })
      .eq('id', submission_id)
      .select('*');

    if (subError) {
      console.error('Failed to update submission score:', subError);
      throw subError;
    }
    
    if (!updatedSub || updatedSub.length === 0) {
      throw new Error('Permission denied: Unable to update submission record. RLS policy blocking teacher.');
    }

    return NextResponse.json({ success: true, score: totalScore, percentage });
  } catch (error) {
    console.error('Teacher grading error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
