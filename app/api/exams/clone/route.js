import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole, parseJsonObject } from '@/lib/server-auth';

export async function POST(request) {
  let adminSupabase = null;
  let clonedExam = null;
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);
    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden: Teachers or admins only' }, { status: 403 });
    }

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const { exam_id } = body;
    if (!exam_id) {
      return NextResponse.json({ error: 'exam_id is required' }, { status: 400 });
    }

    const { data: sourceExam, error: examErr } = await adminSupabase
      .from('exams')
      .select('*')
      .eq('id', exam_id)
      .single();

    if (examErr || !sourceExam) {
      return NextResponse.json({ error: 'Source exam not found' }, { status: 404 });
    }

    if (sourceExam.created_by !== user.id && !isAdminRole(role)) {
      return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
    }

    const cleanBaseTitle = String(sourceExam.title || 'Untitled Exam').replace(/^\[Archived\]\s*/i, '');
    const clonedTitle = cleanBaseTitle.startsWith('Copy of ')
      ? `${cleanBaseTitle} (Draft)`
      : `Copy of ${cleanBaseTitle}`;

    const baseInsert = {
      title: clonedTitle,
      description: sourceExam.description || '',
      subject: sourceExam.subject || 'General',
      duration_minutes: sourceExam.duration_minutes || 60,
      total_marks: sourceExam.total_marks || 0,
      created_by: user.id,
      is_published: false,
      start_time: null,
      end_time: null,
      passcode: sourceExam.passcode || null,
      max_warnings: sourceExam.max_warnings ?? 3,
      access_type: sourceExam.access_type || 'all',
      allowed_batch: sourceExam.allowed_batch || null,
      require_phone_sidecar: Boolean(sourceExam.require_phone_sidecar),
      require_webcam: sourceExam.require_webcam !== false,
    };

    const fullInsert = {
      ...baseInsert,
      ...(sourceExam.shuffle_questions !== undefined ? { shuffle_questions: Boolean(sourceExam.shuffle_questions) } : {}),
      ...(sourceExam.shuffle_options !== undefined ? { shuffle_options: Boolean(sourceExam.shuffle_options) } : {}),
    };

    clonedExam = null;
    const { data: firstTry, error: firstErr } = await adminSupabase
      .from('exams')
      .insert([fullInsert])
      .select()
      .single();

    if (firstErr && (firstErr.message?.includes('shuffle_') || firstErr.code === 'PGRST204' || firstErr.code === '42703')) {
      const { data: fallbackTry, error: fbErr } = await adminSupabase
        .from('exams')
        .insert([baseInsert])
        .select()
        .single();
      if (fbErr) throw fbErr;
      clonedExam = fallbackTry;
    } else if (firstErr) {
      throw firstErr;
    } else {
      clonedExam = firstTry;
    }

    const { data: sourceQuestions, error: qFetchErr } = await adminSupabase
      .from('questions')
      .select('*')
      .eq('exam_id', exam_id)
      .order('order_index', { ascending: true });

    if (qFetchErr) throw qFetchErr;

    let clonedQuestionsCount = 0;
    if (sourceQuestions && sourceQuestions.length > 0) {
      const toInsert = sourceQuestions.map((q, idx) => ({
        exam_id: clonedExam.id,
        question_text: q.question_text,
        question_type: q.question_type,
        options: q.options ?? null,
        correct_answer: q.correct_answer ?? null,
        points: q.points || 1,
        order_index: q.order_index ?? idx,
        starter_code: q.starter_code ?? null,
        test_cases: Array.isArray(q.test_cases) ? q.test_cases : [],
      }));

      const { error: qInsErr } = await adminSupabase.from('questions').insert(toInsert);
      if (qInsErr) {
        const legacyRows = sourceQuestions.map((q, idx) => {
          const isCode = q.question_type === 'coding' || q.question_type === 'project';
          let parsedOpts = q.options;
          if (typeof parsedOpts === 'string') {
            try {
              parsedOpts = JSON.parse(parsedOpts);
            } catch {
              parsedOpts = q.options;
            }
          }
          const optObj = parsedOpts && typeof parsedOpts === 'object' && !Array.isArray(parsedOpts) ? parsedOpts : null;
          return {
            exam_id: clonedExam.id,
            question_text: q.question_text,
            question_type: q.question_type === 'coding' ? 'project' : q.question_type,
            options: isCode
              ? {
                  is_coding: true,
                  language: optObj?.language || 'javascript',
                  starter_code: q.starter_code || optObj?.starter_code || '',
                  test_cases: Array.isArray(q.test_cases) ? q.test_cases : (optObj?.test_cases || []),
                }
              : (q.options ?? null),
            correct_answer: isCode ? null : (q.correct_answer ?? null),
            points: q.points || 1,
            order_index: q.order_index ?? idx,
          };
        });
        const { error: legacyErr } = await adminSupabase.from('questions').insert(legacyRows);
        if (legacyErr) throw legacyErr;
      }
      clonedQuestionsCount = sourceQuestions.length;
    }

    return NextResponse.json({ exam: clonedExam, questions_cloned: clonedQuestionsCount });
  } catch (err) {
    if (adminSupabase && clonedExam?.id) {
      await adminSupabase.from('exams').delete().eq('id', clonedExam.id).catch(() => {});
    }
    console.error('Exam clone error:', err);
    return NextResponse.json({ error: err.message || 'Failed to duplicate exam' }, { status: 500 });
  }
}
