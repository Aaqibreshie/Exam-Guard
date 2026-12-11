import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole, parseJsonObject } from '@/lib/server-auth';
import { evaluateCodingAnswer } from '@/lib/server-code-eval';
import { saveAnswerBatch } from '@/lib/answer-persistence';
import { computeAuthoritativeSubmissionGuards } from '@/lib/submission-guard';

export async function GET(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);
    const { searchParams } = new URL(request.url);
    const exam_id = searchParams.get('exam_id');

    if (isInstructorRole(role)) {
      if (!exam_id) {
        return NextResponse.json({ error: 'exam_id required for teachers' }, { status: 400 });
      }

      if (!isAdminRole(role)) {
        const { data: examRow } = await adminSupabase
          .from('exams')
          .select('created_by')
          .eq('id', exam_id)
          .single();

        if (!examRow || examRow.created_by !== user.id) {
          return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
        }
      }

      const { data: submissions, error } = await adminSupabase
        .from('submissions')
        .select('*, profiles(full_name, avatar_url)')
        .eq('exam_id', exam_id);

      if (error) throw error;
      return NextResponse.json({ submissions });
    }

    if (exam_id) {
      const { data: submission, error } = await adminSupabase
        .from('submissions')
        .select('*')
        .eq('exam_id', exam_id)
        .eq('student_id', user.id)
        .single();

      if (error && error.code !== 'PGRST116') throw error;
      return NextResponse.json({ submission: submission || null });
    }

    const { data: submissions, error } = await adminSupabase
      .from('submissions')
      .select('*, exams(title, subject, duration_minutes)')
      .eq('student_id', user.id);

    if (error) throw error;
    return NextResponse.json({ submissions });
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

    if (role !== 'student') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    const { exam_id, passcode, verify_only = false } = body;
    if (!exam_id) return NextResponse.json({ error: 'exam_id required' }, { status: 400 });

    const { data: exam, error: examError } = await adminSupabase
      .from('exams')
      .select('id, title, is_published, start_time, end_time, passcode, access_type, allowed_batch')
      .eq('id', exam_id)
      .single();

    if (examError || !exam?.is_published || exam.title?.startsWith('[Archived]')) {
      return NextResponse.json({ error: 'Exam not found or not published' }, { status: 404 });
    }

    // 1. Validate schedule window
    const now = Date.now();
    if (exam.start_time && now < new Date(exam.start_time).getTime()) {
      return NextResponse.json(
        { error: 'This examination has not started yet.', code: 'NOT_STARTED' },
        { status: 403 }
      );
    }
    if (exam.end_time && now > new Date(exam.end_time).getTime()) {
      return NextResponse.json(
        { error: 'The window for this examination has closed.', code: 'EXAM_ENDED' },
        { status: 403 }
      );
    }

    // 2. Validate cohort / candidate access control
    if (exam.access_type === 'batch') {
      const { data: profile } = await adminSupabase
        .from('profiles')
        .select('batch')
        .eq('id', user.id)
        .single();
      const studentBatch = profile?.batch || 'Batch 1 (Morning)';
      if (exam.allowed_batch && studentBatch !== exam.allowed_batch) {
        return NextResponse.json(
          { error: 'This exam is restricted to another cohort/batch.', code: 'FORBIDDEN_BATCH' },
          { status: 403 }
        );
      }
    } else if (exam.access_type === 'selected') {
      const { data: candidate } = await adminSupabase
        .from('exam_candidates')
        .select('id')
        .eq('exam_id', exam_id)
        .eq('student_id', user.id)
        .single();
      if (!candidate) {
        return NextResponse.json(
          { error: 'You are not enrolled for this examination.', code: 'NOT_CANDIDATE' },
          { status: 403 }
        );
      }
    }

    // 3. Allow seamless resume if an in_progress submission already exists
    const { data: existingSubmission } = await adminSupabase
      .from('submissions')
      .select('*')
      .eq('exam_id', exam_id)
      .eq('student_id', user.id)
      .single();

    if (existingSubmission) {
      if (existingSubmission.status !== 'in_progress') {
        return NextResponse.json({ error: 'Exam already submitted' }, { status: 400 });
      }
      return NextResponse.json({ submission: existingSubmission, verified: true });
    }

    // 4. Enforce exam passcode on the server before creating a submission
    if (exam.passcode && String(exam.passcode).trim() !== '') {
      const provided = passcode !== undefined && passcode !== null ? String(passcode).trim() : '';
      if (!provided) {
        return NextResponse.json(
          { error: 'A passcode is required to start this examination.', code: 'PASSCODE_REQUIRED' },
          { status: 403 }
        );
      }
      if (provided !== String(exam.passcode).trim()) {
        return NextResponse.json(
          { error: 'Incorrect passcode. Please ask your instructor.', code: 'INVALID_PASSCODE' },
          { status: 403 }
        );
      }
    }

    if (verify_only) {
      return NextResponse.json({ verified: true });
    }

    const { data: submission, error } = await adminSupabase
      .from('submissions')
      .insert({
        exam_id,
        student_id: user.id,
        started_at: new Date().toISOString(),
        status: 'in_progress',
        warning_count: 0
      })
      .select()
      .single();

    if (error) {
      // Handle concurrent start requests hitting UNIQUE(exam_id, student_id)
      if (error.code === '23505') {
        const { data: racedSub } = await adminSupabase
          .from('submissions')
          .select('*')
          .eq('exam_id', exam_id)
          .eq('student_id', user.id)
          .single();

        if (racedSub) {
          if (racedSub.status !== 'in_progress') {
            return NextResponse.json({ error: 'Exam already submitted' }, { status: 400 });
          }
          return NextResponse.json({ submission: racedSub, verified: true });
        }
      }
      throw error;
    }
    return NextResponse.json({ submission });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const adminSupabase = getAdminClient();
    const { submission_id, answers = {}, status = 'submitted', warning_count, auto_submitted } = body;

    if (!submission_id) {
      return NextResponse.json({ error: 'submission_id required' }, { status: 400 });
    }

    const { data: submission } = await adminSupabase
      .from('submissions')
      .select('*')
      .eq('id', submission_id)
      .single();

    if (!submission || submission.student_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden or not found' }, { status: 403 });
    }

    // Do not overwrite already finalized submissions
    if (submission.status !== 'in_progress') {
      return NextResponse.json({ submission, already_submitted: true });
    }

    const [{ data: examMeta }, { data: questions, error: qErr }] = await Promise.all([
      adminSupabase
        .from('exams')
        .select('duration_minutes, max_warnings, end_time')
        .eq('id', submission.exam_id)
        .single(),
      adminSupabase
        .from('questions')
        .select('*')
        .eq('exam_id', submission.exam_id)
    ]);

    if (qErr) throw qErr;

    const initialGuards = computeAuthoritativeSubmissionGuards({
      submission,
      exam: examMeta,
      submittedAnswers: answers,
      clientWarningCount: warning_count,
      clientStatus: status,
      clientAutoSubmitted: auto_submitted,
    });

    let answersToGrade = initialGuards.answersToGrade;
    if (initialGuards.isPastDeadline) {
      const { data: savedRows } = await adminSupabase
        .from('answers')
        .select('question_id, student_answer')
        .eq('submission_id', submission_id);

      const preDeadlineMap = {};
      (savedRows || []).forEach((row) => {
        if (row.student_answer !== undefined && row.student_answer !== null) {
          preDeadlineMap[row.question_id] = row.student_answer;
        }
      });
      answersToGrade = preDeadlineMap;
    }

    const safeAnswers = answersToGrade;
    const normalizedStatus = initialGuards.status;
    let totalScore = 0;
    let totalPossible = 0;

    // Evaluate questions sequentially so Piston coding calls honor rate limits without 429 bursts
    const evaluatedList = [];
    for (const q of questions || []) {
      const qPoints = Math.max(1, parseInt(q.points, 10) || 1);
      const studentAnswer = safeAnswers[q.id];

      let parsedOptions = q.options;
      if (typeof parsedOptions === 'string') {
        try {
          parsedOptions = JSON.parse(parsedOptions);
        } catch {
          parsedOptions = q.options;
        }
      }

      const hasTopLevelTests = Array.isArray(q.test_cases) && q.test_cases.length > 0;
      const hasOptionCoding =
        parsedOptions &&
        typeof parsedOptions === 'object' &&
        !Array.isArray(parsedOptions) &&
        Boolean(parsedOptions.is_coding || parsedOptions.starter_code || (Array.isArray(parsedOptions.test_cases) && parsedOptions.test_cases.length > 0));

      let effectiveType = q.question_type;
      if (hasOptionCoding || (effectiveType === 'project' && (hasTopLevelTests || q.starter_code))) {
        effectiveType = 'coding';
      }

      let pointsEarned = 0;
      let isCorrect = false;

      if (studentAnswer !== undefined && studentAnswer !== null && String(studentAnswer).trim() !== '') {
        if (effectiveType === 'project') {
          isCorrect = null;
          pointsEarned = 0;
        } else if (effectiveType === 'coding') {
          const codeEval = await evaluateCodingAnswer(
            { ...q, question_type: 'coding', options: parsedOptions },
            studentAnswer
          );
          isCorrect = codeEval.is_correct;
          pointsEarned = codeEval.points_earned;
        } else if (q.correct_answer !== undefined && q.correct_answer !== null) {
          if (String(studentAnswer).trim().toLowerCase() === String(q.correct_answer).trim().toLowerCase()) {
            isCorrect = true;
            pointsEarned = qPoints;
          }
        }
      } else if (effectiveType === 'project') {
        isCorrect = false;
        pointsEarned = 0;
      }

      evaluatedList.push({
        q,
        qPoints,
        studentAnswer,
        isCorrect,
        pointsEarned
      });
    }

    const answerInserts = [];
    for (const item of evaluatedList) {
      totalPossible += item.qPoints;
      totalScore += item.pointsEarned;

      if (item.studentAnswer !== undefined && item.studentAnswer !== null) {
        answerInserts.push({
          submission_id,
          question_id: item.q.id,
          student_answer: String(item.studentAnswer),
          is_correct: item.isCorrect,
          points_earned: item.pointsEarned
        });
      }
    }

    if (answerInserts.length > 0) {
      await saveAnswerBatch(
        adminSupabase,
        submission_id,
        answerInserts,
        ['student_answer', 'is_correct', 'points_earned']
      );
    }

    const percentage = totalPossible > 0 ? Math.round(((totalScore / totalPossible) * 100) * 100) / 100 : 0;
    const updates = {
      submitted_at: new Date().toISOString(),
      score: totalScore,
      total_possible: totalPossible,
      percentage,
      status: normalizedStatus,
      warning_count: initialGuards.authoritativeWarnings,
      auto_submitted: initialGuards.autoSubmitted
    };

    const { data: updatedSubmission, error } = await adminSupabase
      .from('submissions')
      .update(updates)
      .eq('id', submission_id)
      .eq('status', 'in_progress')
      .select()
      .maybeSingle();

    if (error) throw error;

    if (!updatedSubmission) {
      const { data: finalSubmission } = await adminSupabase
        .from('submissions')
        .select('*')
        .eq('id', submission_id)
        .single();
      return NextResponse.json({ submission: finalSubmission || submission, already_submitted: true });
    }

    return NextResponse.json({ submission: updatedSubmission });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
