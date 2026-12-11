import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole, parseJsonObject } from '@/lib/server-auth';
import { sanitizeQuestionForStudent } from '@/lib/submission-guard';
import { applyDeterministicExamShuffle } from '@/lib/exam-shuffle';

export async function GET(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const { searchParams } = new URL(request.url);
    const exam_id = searchParams.get('exam_id');

    if (!exam_id) return NextResponse.json({ error: 'exam_id required' }, { status: 400 });

    const role = await getUserRole(adminSupabase, user);
    const isInstructor = isInstructorRole(role);
    let hasAccess = false;
    let activeSubmissionId = null;

    if (isInstructor) {
      if (isAdminRole(role)) {
        hasAccess = true;
      } else {
        const { data: exam } = await adminSupabase
          .from('exams')
          .select('created_by')
          .eq('id', exam_id)
          .single();

        if (exam?.created_by === user.id) {
          hasAccess = true;
        }
      }
    } else {
      const { data: submission } = await adminSupabase
        .from('submissions')
        .select('id')
        .eq('exam_id', exam_id)
        .eq('student_id', user.id)
        .eq('status', 'in_progress')
        .single();

      if (submission) {
        hasAccess = true;
        activeSubmissionId = submission.id;
      }
    }

    if (!hasAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const [{ data: examMeta }, { data: rawQuestions, error }] = await Promise.all([
      isInstructor
        ? Promise.resolve({ data: null })
        : adminSupabase.from('exams').select('*').eq('id', exam_id).single(),
      adminSupabase
        .from('questions')
        .select(isInstructor ? '*' : 'id, exam_id, question_text, question_type, options, points, order_index, starter_code, test_cases')
        .eq('exam_id', exam_id)
        .order('order_index')
    ]);

    if (error) throw error;

    // For students, strip answer keys & hidden test cases, then apply deterministic shuffle if configured
    let questions = rawQuestions;
    if (!isInstructor) {
      const sanitized = (rawQuestions || []).map((q) => sanitizeQuestionForStudent(q));
      questions = applyDeterministicExamShuffle(sanitized, {
        submissionId: activeSubmissionId,
        shuffleQuestions: Boolean(examMeta?.shuffle_questions),
        shuffleOptions: Boolean(examMeta?.shuffle_options),
      });
    }

    return NextResponse.json({ questions });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    if (!isInstructorRole(role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const { exam_id, question_text, question_type, options, correct_answer, points, starter_code, test_cases } = body;

    if (!exam_id) return NextResponse.json({ error: 'exam_id required' }, { status: 400 });

    const cleanQuestionText = typeof question_text === 'string' ? question_text.trim() : '';
    if (!cleanQuestionText) {
      return NextResponse.json({ error: 'question_text is required' }, { status: 400 });
    }

    const allowedTypes = new Set(['mcq', 'short_answer', 'coding', 'project']);
    const normalizedType = String(question_type || 'mcq').trim().toLowerCase();
    if (!allowedTypes.has(normalizedType)) {
      return NextResponse.json({ error: 'Invalid question_type' }, { status: 400 });
    }

    const parsedPoints = Math.max(1, Math.min(100, parseInt(points, 10) || 1));

    const { data: exam } = await adminSupabase
      .from('exams')
      .select('created_by')
      .eq('id', exam_id)
      .single();

    if (!exam || (exam.created_by !== user.id && !isAdminRole(role))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { data: currentQuestions } = await adminSupabase
      .from('questions')
      .select('order_index')
      .eq('exam_id', exam_id)
      .order('order_index', { ascending: false })
      .limit(1);

    const order_index = currentQuestions?.length ? currentQuestions[0].order_index + 1 : 1;

    let { data: question, error } = await adminSupabase
      .from('questions')
      .insert({
        exam_id,
        question_text: cleanQuestionText,
        question_type: normalizedType,
        options,
        correct_answer,
        points: parsedPoints,
        order_index,
        starter_code: starter_code || null,
        test_cases: Array.isArray(test_cases) ? test_cases : []
      })
      .select()
      .single();

    if (error && (error.code === 'PGRST204' || error.code === '42703')) {
      const isCode = normalizedType === 'coding' || normalizedType === 'project';
      const fallbackOptions = isCode
        ? {
            is_coding: true,
            language: (options && typeof options === 'object' && options.language) || 'javascript',
            starter_code: starter_code || (options && typeof options === 'object' ? options.starter_code : '') || '',
            test_cases: Array.isArray(test_cases) ? test_cases : ((options && typeof options === 'object' && Array.isArray(options.test_cases)) ? options.test_cases : [])
          }
        : options;

      ({ data: question, error } = await adminSupabase
        .from('questions')
        .insert({
          exam_id,
          question_text: cleanQuestionText,
          question_type: normalizedType === 'coding' ? 'project' : normalizedType,
          options: fallbackOptions,
          correct_answer: isCode ? null : correct_answer,
          points: parsedPoints,
          order_index
        })
        .select()
        .single());
    }

    if (error) throw error;
    return NextResponse.json({ question });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    if (!isInstructorRole(role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'ID required' }, { status: 400 });

    const { data: question } = await adminSupabase
      .from('questions')
      .select('exam_id')
      .eq('id', id)
      .single();

    if (!question) return NextResponse.json({ error: 'Question not found' }, { status: 404 });

    const { data: exam } = await adminSupabase
      .from('exams')
      .select('created_by')
      .eq('id', question.exam_id)
      .single();

    if (!exam || (exam.created_by !== user.id && !isAdminRole(role))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { error } = await adminSupabase
      .from('questions')
      .delete()
      .eq('id', id);

    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
