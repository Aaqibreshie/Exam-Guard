import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole, parseJsonObject } from '@/lib/server-auth';
import { gradeCodeWithGemini } from '@/lib/ai-grader';

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    // Restrict direct AI grading calls to instructors/admins to prevent student abuse
    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden: Teachers or admins only' }, { status: 403 });
    }

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const {
      question_id,
      submission_id,
      question_text,
      student_answer,
      correct_answer,
      points = 5,
      language = 'javascript'
    } = body;

    let resolvedQuestionText = question_text;
    let resolvedCorrectAnswer = correct_answer;
    let resolvedPoints = points;
    let resolvedStudentAnswer = student_answer;
    let resolvedLanguage = language;

    // When question_id is provided, load authoritative question metadata from DB
    if (question_id) {
      const { data: qRow, error: qErr } = await adminSupabase
        .from('questions')
        .select('id, exam_id, question_text, correct_answer, points, options')
        .eq('id', question_id)
        .single();

      if (qErr || !qRow) {
        return NextResponse.json({ error: 'Question not found' }, { status: 404 });
      }

      if (!isAdminRole(role)) {
        const { data: examRow } = await adminSupabase
          .from('exams')
          .select('created_by')
          .eq('id', qRow.exam_id)
          .single();

        if (!examRow || examRow.created_by !== user.id) {
          return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
        }
      }

      resolvedQuestionText = qRow.question_text;
      resolvedCorrectAnswer = qRow.correct_answer;
      resolvedPoints = qRow.points || 5;
      if (qRow.options && typeof qRow.options === 'object' && qRow.options.language) {
        resolvedLanguage = qRow.options.language;
      }

      if (submission_id && resolvedStudentAnswer === undefined) {
        const { data: ansRow } = await adminSupabase
          .from('answers')
          .select('student_answer')
          .eq('submission_id', submission_id)
          .eq('question_id', question_id)
          .single();
        resolvedStudentAnswer = ansRow?.student_answer || '';
      }
    }

    if (typeof resolvedQuestionText !== 'string' || !resolvedQuestionText.trim()) {
      return NextResponse.json({ error: 'question_text is required when question_id is not provided' }, { status: 400 });
    }

    const result = await gradeCodeWithGemini({
      questionText: resolvedQuestionText,
      studentAnswer: resolvedStudentAnswer,
      correctAnswer: resolvedCorrectAnswer,
      points: resolvedPoints,
      language: resolvedLanguage
    });

    if (!result.configured) {
      return NextResponse.json({ error: result.error }, { status: 501 });
    }

    return NextResponse.json({
      success: true,
      is_correct: result.is_correct,
      points_earned: result.points_earned,
      feedback: result.feedback
    });
  } catch (error) {
    console.error('AI Grading Error:', error);
    return NextResponse.json({ error: error.message || 'Failed to grade with AI' }, { status: 500 });
  }
}
