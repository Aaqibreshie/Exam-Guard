const DEFAULT_GRACE_MS = 2 * 60 * 1000; // 2-minute network/auto-submit grace window

/**
 * Strips hidden test cases (from both `test_cases` and fallback `options.test_cases`)
 * and any answer key fields before sending question payloads to students.
 */
export function sanitizeQuestionForStudent(q) {
  if (!q || typeof q !== 'object') return q;

  const { correct_answer: _omittedAnswer, ...rest } = q;
  const sanitized = { ...rest };

  if (Array.isArray(sanitized.test_cases)) {
    sanitized.test_cases = sanitized.test_cases.filter((tc) => !tc?.hidden);
  }

  let parsedOptions = sanitized.options;
  let wasJsonString = false;
  if (typeof parsedOptions === 'string') {
    try {
      parsedOptions = JSON.parse(parsedOptions);
      wasJsonString = true;
    } catch {
      parsedOptions = sanitized.options;
    }
  }

  if (parsedOptions && typeof parsedOptions === 'object' && !Array.isArray(parsedOptions)) {
    const cleanOptions = { ...parsedOptions };
    delete cleanOptions.correct_answer;
    if (Array.isArray(cleanOptions.test_cases)) {
      cleanOptions.test_cases = cleanOptions.test_cases.filter((tc) => !tc?.hidden);
    }
    sanitized.options = wasJsonString ? JSON.stringify(cleanOptions) : cleanOptions;
  } else if (Array.isArray(parsedOptions) && wasJsonString) {
    sanitized.options = parsedOptions;
  }

  return sanitized;
}

export async function isStudentEligibleForExam({ adminSupabase, exam, user, preloadedBatch = null, preloadedCandidateExamIds = null }) {
  if (!exam || !exam.is_published) return { eligible: false, code: 'NOT_FOUND' };
  if (String(exam.title || '').trim().startsWith('[Archived]')) {
    return { eligible: false, code: 'ARCHIVED' };
  }

  if (exam.access_type === 'batch') {
    let studentBatch = preloadedBatch;
    if (!studentBatch) {
      const { data: profile } = await adminSupabase
        .from('profiles')
        .select('batch')
        .eq('id', user.id)
        .single();
      studentBatch = profile?.batch || user.user_metadata?.batch || 'Batch 1 (Morning)';
    }
    if (exam.allowed_batch && studentBatch !== exam.allowed_batch) {
      return { eligible: false, code: 'FORBIDDEN_BATCH' };
    }
  } else if (exam.access_type === 'selected') {
    if (preloadedCandidateExamIds) {
      if (!preloadedCandidateExamIds.has(exam.id)) {
        return { eligible: false, code: 'NOT_CANDIDATE' };
      }
    } else {
      const { data: candidate } = await adminSupabase
        .from('exam_candidates')
        .select('id')
        .eq('exam_id', exam.id)
        .eq('student_id', user.id)
        .single();
      if (!candidate) {
        return { eligible: false, code: 'NOT_CANDIDATE' };
      }
    }
  }

  return { eligible: true, code: null };
}

/**
 * Computes the effective submission deadline (earliest of `started_at + duration_minutes` or `end_time`)
 * plus a small grace window for in-flight requests.
 */
export function getSubmissionDeadlineMs(submission, exam, graceMs = DEFAULT_GRACE_MS) {
  const candidates = [];

  if (submission?.started_at && exam?.duration_minutes) {
    const startedAtMs = new Date(submission.started_at).getTime();
    const durationMs = Number(exam.duration_minutes) * 60 * 1000;
    if (!Number.isNaN(startedAtMs) && Number.isFinite(durationMs) && durationMs > 0) {
      candidates.push(startedAtMs + durationMs + graceMs);
    }
  }

  if (exam?.end_time) {
    const endTimeMs = new Date(exam.end_time).getTime();
    if (!Number.isNaN(endTimeMs)) {
      candidates.push(endTimeMs + graceMs);
    }
  }

  return candidates.length > 0 ? Math.min(...candidates) : null;
}

/**
 * Derives server-authoritative warning count, expulsion status, deadline enforcement,
 * and final answer map for submission finalization.
 */
export function computeAuthoritativeSubmissionGuards({
  submission,
  exam,
  submittedAnswers = {},
  clientWarningCount,
  clientStatus,
  clientAutoSubmitted,
  preDeadlineAnswersMap = null,
  nowMs = Date.now(),
}) {
  const serverWarnings = Math.max(0, Number(submission?.warning_count) || 0);
  const parsedClientWarnings = parseInt(clientWarningCount, 10);
  const clientWarnings = Number.isNaN(parsedClientWarnings) ? 0 : Math.max(0, parsedClientWarnings);
  const authoritativeWarnings = Math.max(serverWarnings, clientWarnings);

  const effectiveMaxWarnings = exam?.max_warnings ?? 3;
  const exceededWarnings = effectiveMaxWarnings === 0
    ? authoritativeWarnings > 0
    : authoritativeWarnings >= effectiveMaxWarnings;

  const status = (exceededWarnings || clientStatus === 'expelled') ? 'expelled' : 'submitted';

  const deadlineMs = getSubmissionDeadlineMs(submission, exam);
  const isPastDeadline = Boolean(deadlineMs && nowMs > deadlineMs);

  const safeClientAnswers = submittedAnswers && typeof submittedAnswers === 'object' ? submittedAnswers : {};
  const answersToGrade = (isPastDeadline && preDeadlineAnswersMap)
    ? preDeadlineAnswersMap
    : safeClientAnswers;

  const autoSubmitted = Boolean(clientAutoSubmitted) || isPastDeadline;

  return {
    authoritativeWarnings,
    status,
    isPastDeadline,
    autoSubmitted,
    answersToGrade,
  };
}

/**
 * Answer keys and hidden test cases remain locked until the exam's end_time window closes.
 */
export function isAnswerKeyUnlocked(exam, nowMs = Date.now()) {
  if (!exam?.end_time) return true;
  const endMs = new Date(exam.end_time).getTime();
  if (Number.isNaN(endMs)) return true;
  return nowMs >= endMs;
}

/**
 * Validates public OTP registration roles, blocking privilege escalation to admin
 * and optionally checking TEACHER_INVITE_CODE when configured in environment variables.
 */
export function validatePublicSignupRole({ role, inviteCode = '', configuredTeacherInviteCode = '' }) {
  const normalized = String(role || 'student').trim().toLowerCase();

  if (normalized === 'admin') {
    return { allowed: false, status: 403, error: 'Admin accounts cannot be self-registered.' };
  }

  if (normalized !== 'teacher') {
    return { allowed: true, role: 'student' };
  }

  const requiredCode = String(configuredTeacherInviteCode || '').trim();
  if (requiredCode && String(inviteCode || '').trim() !== requiredCode) {
    return { allowed: false, status: 403, error: 'Valid instructor invite code is required.' };
  }

  return { allowed: true, role: 'teacher' };
}
