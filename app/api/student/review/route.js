import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';
import { isAnswerKeyUnlocked } from '@/lib/submission-guard';

export async function GET(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const adminSupabase = getAdminClient();
    const { searchParams } = new URL(request.url);
    const submissionId = searchParams.get('submission_id');
    const examId = searchParams.get('exam_id');

    if (!submissionId && !examId) {
      return NextResponse.json({ error: 'submission_id or exam_id is required' }, { status: 400 });
    }

    const userRole = await getUserRole(adminSupabase, user);
    const isInstructor = isInstructorRole(userRole);
    const isAdmin = isAdminRole(userRole);

    // 1. Fetch submission record
    let submission = null;
    if (submissionId) {
      const { data, error } = await adminSupabase
        .from('submissions')
        .select('*')
        .eq('id', submissionId)
        .single();

      if (error || !data) {
        return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
      }
      submission = data;
    } else {
      const { data } = await adminSupabase
        .from('submissions')
        .select('*')
        .eq('exam_id', examId)
        .eq('student_id', user.id)
        .single();
      submission = data;
    }

    if (!submission) {
      return NextResponse.json({ error: 'No submission found' }, { status: 404 });
    }

    // Access control: Students can only view their own completed submissions
    if (!isInstructor) {
      if (submission.student_id !== user.id) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
      if (submission.status === 'in_progress') {
        return NextResponse.json({ 
          error: 'Review is only available after exam submission has completed.' 
        }, { status: 403 });
      }
    }

    const targetExamId = submission?.exam_id || examId;

    // 2. Fetch exam details (strip passcode from student response)
    const { data: examRaw } = await adminSupabase
      .from('exams')
      .select('*')
      .eq('id', targetExamId)
      .single();

    if (isInstructor && (!examRaw || (examRaw.created_by !== user.id && !isAdmin))) {
      return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
    }

    let exam = examRaw;
    if (!isInstructor && examRaw) {
      const { passcode: _hiddenPasscode, ...safeExam } = examRaw;
      exam = safeExam;
    }

    // 3. Fetch questions
    const { data: questions, error: qError } = await adminSupabase
      .from('questions')
      .select('*')
      .eq('exam_id', targetExamId)
      .order('order_index', { ascending: true });

    if (qError) {
      console.error('Error fetching questions:', qError);
    }

    // 4. Fetch answers if submission exists
    let answers = [];
    if (submission?.id) {
      const { data: ansData } = await adminSupabase
        .from('answers')
        .select('*')
        .eq('submission_id', submission.id);
      answers = ansData || [];
    }

    const ansMap = {};
    answers.forEach(a => {
      ansMap[a.question_id] = a;
    });

    const keyUnlocked = isInstructor || isAnswerKeyUnlocked(examRaw);

    const breakdown = (questions || []).map(q => {
      let sc = q.starter_code || '';
      let tc = q.test_cases || [];
      let qType = q.question_type || 'mcq';
      let parsedOptions = q.options;

      if (typeof parsedOptions === 'string') {
        try {
          parsedOptions = JSON.parse(parsedOptions);
        } catch {
          parsedOptions = q.options;
        }
      }

      if (parsedOptions && typeof parsedOptions === 'object' && !Array.isArray(parsedOptions)) {
        if (parsedOptions.starter_code) sc = parsedOptions.starter_code;
        if (parsedOptions.test_cases) tc = parsedOptions.test_cases;
        if (parsedOptions.is_coding || parsedOptions.starter_code) qType = 'coding';
      }

      const a = ansMap[q.id] || {};
      const studentAns = a.student_answer !== undefined && a.student_answer !== null ? a.student_answer : '';
      const correctAns = q.correct_answer || '';
      
      let isCorrect = null;
      if (a.is_correct !== undefined && a.is_correct !== null) {
        isCorrect = a.is_correct;
      } else if (!studentAns) {
        isCorrect = false;
      } else if (qType === 'coding' || qType === 'project') {
        // Pending manual/teacher evaluation
        isCorrect = null;
      } else if (correctAns && studentAns) {
        isCorrect = String(studentAns).trim().toLowerCase() === String(correctAns).trim().toLowerCase();
      }

      const visibleTestCases = keyUnlocked
        ? tc
        : (Array.isArray(tc) ? tc.filter((item) => !item?.hidden) : []);

      let sanitizedOptions = parsedOptions || null;
      if (!keyUnlocked && sanitizedOptions && typeof sanitizedOptions === 'object' && !Array.isArray(sanitizedOptions)) {
        const { correct_answer: _omittedOptionAnswer, ...restOptions } = sanitizedOptions;
        sanitizedOptions = {
          ...restOptions,
          ...(Array.isArray(restOptions.test_cases)
            ? { test_cases: restOptions.test_cases.filter((item) => !item?.hidden) }
            : {}),
        };
      }

      return {
        id: q.id,
        question_text: q.question_text,
        question_type: qType,
        options: sanitizedOptions,
        starter_code: sc,
        test_cases: visibleTestCases,
        correct_answer: keyUnlocked ? correctAns : null,
        points: q.points || 1,
        student_answer: studentAns,
        is_correct: isCorrect,
        points_earned: a.points_earned !== undefined && a.points_earned !== null ? a.points_earned : (isCorrect === true ? (q.points || 1) : 0),
      };
    });

    return NextResponse.json({
      success: true,
      submission,
      exam,
      breakdown,
      answer_key_locked: !keyUnlocked,
      answer_key_unlock_at: examRaw?.end_time || null,
      total_questions: breakdown.length,
      correct_count: breakdown.filter(b => b.is_correct).length
    });
  } catch (err) {
    console.error('Review API error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
