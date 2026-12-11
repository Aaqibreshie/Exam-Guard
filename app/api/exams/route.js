import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';
import { isStudentEligibleForExam } from '@/lib/submission-guard';

export async function GET(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);
    const { searchParams } = new URL(request.url);
    const examId = searchParams.get('id');

    if (isInstructorRole(role)) {
      if (examId) {
        const { data: exam, error } = await adminSupabase
          .from('exams')
          .select('*')
          .eq('id', examId)
          .single();

        if (error || !exam) {
          return NextResponse.json({ error: 'Exam not found' }, { status: 404 });
        }
        if (exam.created_by !== user.id && !isAdminRole(role)) {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        return NextResponse.json({ exam });
      }

      let query = adminSupabase.from('exams').select('*').order('created_at', { ascending: false });
      if (!isAdminRole(role)) {
        query = query.eq('created_by', user.id);
      }
      const { data: exams, error } = await query;
      if (error) throw error;
      return NextResponse.json({ exams });
    }

    // Student view: strip raw passcode and return has_passcode flag instead
    const safeColumns =
      'id, title, description, subject, duration_minutes, total_marks, created_by, is_published, start_time, end_time, max_warnings, access_type, allowed_batch, require_phone_sidecar, require_webcam, created_at';

    if (examId) {
      const { data: exam, error } = await adminSupabase
        .from('exams')
        .select(`${safeColumns}, passcode`)
        .eq('id', examId)
        .single();

      if (error || !exam || !exam.is_published) {
        return NextResponse.json({ error: 'Exam not found' }, { status: 404 });
      }

      const accessCheck = await isStudentEligibleForExam({ adminSupabase, exam, user });
      if (!accessCheck.eligible) {
        return NextResponse.json(
          { error: 'Exam not available for your account or cohort' },
          { status: accessCheck.code === 'ARCHIVED' || accessCheck.code === 'NOT_FOUND' ? 404 : 403 }
        );
      }

      const { passcode, ...safeExam } = exam;
      return NextResponse.json({
        exam: {
          ...safeExam,
          has_passcode: Boolean(passcode && String(passcode).trim() !== '')
        }
      });
    }

    const [{ data: rawExams, error }, { data: studentProfile }, { data: candidateRows }] = await Promise.all([
      adminSupabase
        .from('exams')
        .select(`${safeColumns}, passcode`)
        .eq('is_published', true)
        .order('created_at', { ascending: false }),
      adminSupabase
        .from('profiles')
        .select('batch')
        .eq('id', user.id)
        .single(),
      adminSupabase
        .from('exam_candidates')
        .select('exam_id')
        .eq('student_id', user.id),
    ]);

    if (error) throw error;

    const studentBatch = studentProfile?.batch || 'Batch 1 (Morning)';
    const candidateExamIds = new Set((candidateRows || []).map((row) => row.exam_id));

    const visibleExams = [];
    for (const exam of rawExams || []) {
      const accessCheck = await isStudentEligibleForExam({
        adminSupabase,
        exam,
        user,
        preloadedBatch: studentBatch,
        preloadedCandidateExamIds: candidateExamIds,
      });
      if (!accessCheck.eligible) continue;

      const { passcode, ...rest } = exam;
      visibleExams.push({
        ...rest,
        has_passcode: Boolean(passcode && String(passcode).trim() !== ''),
      });
    }

    return NextResponse.json({ exams: visibleExams });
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

    if (!isInstructorRole(role)) {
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
    const {
      title,
      description,
      subject,
      duration_minutes,
      start_time,
      end_time,
      passcode,
      max_warnings,
      access_type,
      allowed_batch,
      require_phone_sidecar,
      require_webcam,
      shuffle_questions,
      shuffle_options
    } = body;

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    const cleanSubject = typeof subject === 'string' ? subject.trim() : '';
    const cleanAccessType = access_type ? String(access_type).trim() : 'all';
    if (!cleanTitle) {
      return NextResponse.json({ error: 'Exam title is required' }, { status: 400 });
    }
    if (!cleanSubject) {
      return NextResponse.json({ error: 'Exam subject is required' }, { status: 400 });
    }
    if (!['all', 'batch', 'selected'].includes(cleanAccessType)) {
      return NextResponse.json({ error: 'Invalid access_type' }, { status: 400 });
    }

    const baseExamPayload = {
      title: cleanTitle,
      description: typeof description === 'string' ? description : '',
      subject: cleanSubject,
      duration_minutes: Math.max(1, parseInt(duration_minutes, 10) || 60),
      start_time: start_time || null,
      end_time: end_time || null,
      passcode: passcode || null,
      max_warnings: Number.isNaN(parseInt(max_warnings, 10)) ? 3 : Math.max(0, parseInt(max_warnings, 10)),
      access_type: cleanAccessType,
      allowed_batch: allowed_batch || null,
      require_phone_sidecar: Boolean(require_phone_sidecar),
      require_webcam: require_webcam !== false,
      created_by: user.id
    };

    const fullExamPayload = {
      ...baseExamPayload,
      shuffle_questions: Boolean(shuffle_questions),
      shuffle_options: Boolean(shuffle_options),
    };

    let exam = null;
    const { data: firstExam, error: firstErr } = await adminSupabase
      .from('exams')
      .insert(fullExamPayload)
      .select()
      .single();

    if (firstErr && (firstErr.message?.includes('shuffle_') || firstErr.code === 'PGRST204' || firstErr.code === '42703')) {
      const { data: fbExam, error: fbErr } = await adminSupabase
        .from('exams')
        .insert(baseExamPayload)
        .select()
        .single();
      if (fbErr) throw fbErr;
      exam = fbExam;
    } else if (firstErr) {
      throw firstErr;
    } else {
      exam = firstExam;
    }

    return NextResponse.json({ exam });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    if (!isInstructorRole(role)) {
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
    const { id, ...updates } = body;

    if (!id) return NextResponse.json({ error: 'Exam ID required' }, { status: 400 });

    const { data: existingExam } = await adminSupabase
      .from('exams')
      .select('*')
      .eq('id', id)
      .single();

    if (!existingExam || (existingExam.created_by !== user.id && !isAdminRole(role))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const allowedFields = [
      'title',
      'description',
      'subject',
      'duration_minutes',
      'start_time',
      'end_time',
      'passcode',
      'max_warnings',
      'is_published',
      'access_type',
      'allowed_batch',
      'require_phone_sidecar',
      'require_webcam',
      'shuffle_questions',
      'shuffle_options',
    ];
    const safeUpdates = {};
    for (const key of allowedFields) {
      if (updates[key] === undefined) continue;
      let val = updates[key];

      if (key === 'title' || key === 'subject') {
        const cleaned = typeof val === 'string' ? val.trim() : '';
        if (!cleaned) {
          return NextResponse.json({ error: `${key} cannot be empty` }, { status: 400 });
        }
        val = cleaned;
      } else if (key === 'duration_minutes') {
        const parsedDuration = parseInt(val, 10);
        if (Number.isNaN(parsedDuration)) {
          return NextResponse.json({ error: 'duration_minutes must be a valid number' }, { status: 400 });
        }
        val = Math.max(1, Math.min(600, parsedDuration));
      } else if (key === 'max_warnings') {
        const parsed = parseInt(val, 10);
        if (Number.isNaN(parsed)) {
          return NextResponse.json({ error: 'max_warnings must be a valid number' }, { status: 400 });
        }
        val = Math.max(0, Math.min(50, parsed));
      } else if (key === 'access_type') {
        if (!['all', 'batch', 'selected'].includes(val)) {
          return NextResponse.json({ error: 'access_type must be all, batch, or selected' }, { status: 400 });
        }
      } else if (key === 'start_time' || key === 'end_time') {
        if (val === '' || val === null) {
          val = null;
        } else {
          const parsedMs = new Date(val).getTime();
          if (!Number.isFinite(parsedMs)) {
            return NextResponse.json({ error: `${key} must be a valid ISO date/time` }, { status: 400 });
          }
          val = new Date(parsedMs).toISOString();
        }
      } else if (key === 'passcode' || key === 'allowed_batch') {
        val = val === '' ? null : val;
      } else if (key === 'is_published' || key === 'require_phone_sidecar' || key === 'require_webcam' || key === 'shuffle_questions' || key === 'shuffle_options') {
        val = Boolean(val);
      }

      safeUpdates[key] = val;
    }

    const effectiveStart = safeUpdates.start_time !== undefined ? safeUpdates.start_time : existingExam.start_time;
    const effectiveEnd = safeUpdates.end_time !== undefined ? safeUpdates.end_time : existingExam.end_time;
    if (effectiveStart && effectiveEnd && new Date(effectiveEnd).getTime() <= new Date(effectiveStart).getTime()) {
      return NextResponse.json({ error: 'end_time must be after start_time' }, { status: 400 });
    }

    if (Object.keys(safeUpdates).length === 0) {
      return NextResponse.json({ error: 'No valid update fields provided' }, { status: 400 });
    }

    let { data: exam, error } = await adminSupabase
      .from('exams')
      .update(safeUpdates)
      .eq('id', id)
      .select()
      .single();

    if (error && (error.message?.includes('shuffle_') || error.code === 'PGRST204' || error.code === '42703')) {
      const { shuffle_questions: _sq, shuffle_options: _so, ...fallbackUpdates } = safeUpdates;
      if (Object.keys(fallbackUpdates).length === 0) {
        return NextResponse.json({ exam: existingExam });
      }
      ({ data: exam, error } = await adminSupabase
        .from('exams')
        .update(fallbackUpdates)
        .eq('id', id)
        .select()
        .single());
    }

    if (error) throw error;
    return NextResponse.json({ exam });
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

    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) return NextResponse.json({ error: 'Exam ID required' }, { status: 400 });

    const { data: existingExam } = await adminSupabase
      .from('exams')
      .select('created_by')
      .eq('id', id)
      .single();

    if (!existingExam || (existingExam.created_by !== user.id && !isAdminRole(role))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { error } = await adminSupabase
      .from('exams')
      .delete()
      .eq('id', id);

    if (error) throw error;
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
