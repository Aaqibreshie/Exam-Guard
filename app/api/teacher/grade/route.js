import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';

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

    const body = await request.json();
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

    let totalScore = 0;
    let totalPossible = 0;

    // Fetch all existing answers for this submission in a single query
    const { data: existingAnswers } = await adminSupabase
      .from('answers')
      .select('id, question_id')
      .eq('submission_id', submission_id);

    const existingMap = new Map();
    if (existingAnswers) {
      existingAnswers.forEach(ans => existingMap.set(ans.question_id, ans.id));
    }

    // Safely update existing answers and insert missing ones
    const toUpdate = [];
    const toInsert = [];

    for (const q of breakdown) {
      const maxPts = Math.max(1, parseInt(q.points, 10) || 1);
      const earned = Math.max(0, Math.min(maxPts, Number(q.points_earned) || 0));
      totalPossible += maxPts;
      totalScore += earned;

      const existingId = existingMap.get(q.id);
      if (existingId) {
        toUpdate.push({
          id: existingId,
          is_correct: q.is_correct,
          points_earned: earned
        });
      } else {
        toInsert.push({
          submission_id,
          question_id: q.id,
          student_answer: q.student_answer || '',
          is_correct: q.is_correct,
          points_earned: earned
        });
      }
    }

    const promises = [];
    if (toInsert.length > 0) {
      promises.push(adminSupabase.from('answers').insert(toInsert));
    }
    for (const item of toUpdate) {
      promises.push(
        adminSupabase.from('answers').update({
          is_correct: item.is_correct,
          points_earned: item.points_earned
        }).eq('id', item.id)
      );
    }
    const results = await Promise.all(promises);
    const dbFailure = results.find(r => r && r.error);
    if (dbFailure?.error) throw dbFailure.error;

    const percentage = totalPossible > 0 ? Math.round((totalScore / totalPossible) * 100) : 0;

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
