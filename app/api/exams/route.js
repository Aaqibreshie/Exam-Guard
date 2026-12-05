import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole } from '@/lib/server-auth';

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

      const { passcode, ...safeExam } = exam;
      return NextResponse.json({
        exam: {
          ...safeExam,
          has_passcode: Boolean(passcode && String(passcode).trim() !== '')
        }
      });
    }

    const { data: rawExams, error } = await adminSupabase
      .from('exams')
      .select(`${safeColumns}, passcode`)
      .eq('is_published', true)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const exams = (rawExams || []).map(({ passcode, ...rest }) => ({
      ...rest,
      has_passcode: Boolean(passcode && String(passcode).trim() !== '')
    }));

    return NextResponse.json({ exams });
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

    const body = await request.json();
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

    const baseExamPayload = {
      title,
      description,
      subject,
      duration_minutes: Math.max(1, parseInt(duration_minutes, 10) || 60),
      start_time: start_time || null,
      end_time: end_time || null,
      passcode: passcode || null,
      max_warnings: Number.isNaN(parseInt(max_warnings, 10)) ? 3 : Math.max(0, parseInt(max_warnings, 10)),
      access_type: access_type || 'all',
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

    const body = await request.json();
    const { id, ...updates } = body;

    if (!id) return NextResponse.json({ error: 'Exam ID required' }, { status: 400 });

    const { data: existingExam } = await adminSupabase
      .from('exams')
      .select('created_by')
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
      if (updates[key] !== undefined) {
        safeUpdates[key] = updates[key];
      }
    }

    if (Object.keys(safeUpdates).length === 0) {
      return NextResponse.json({ error: 'No valid update fields provided' }, { status: 400 });
    }

    const { data: exam, error } = await adminSupabase
      .from('exams')
      .update(safeUpdates)
      .eq('id', id)
      .select()
      .single();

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
