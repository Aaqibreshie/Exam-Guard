import { gradeCodeWithGemini } from './ai-grader.js';
import {
  areOutputsEqual,
  buildPistonExecutionRequest,
  extractPistonRunDetails,
  getNormalizedExpected
} from './code-harness.js';

/**
 * Evaluates a coding/project answer safely on the server via Piston sandboxed execution
 * or Gemini fallback, returning `is_correct: null` when manual grading is required.
 */
export async function evaluateCodingAnswer(question, studentAnswer) {
  const maxPoints = Math.max(1, parseInt(question.points, 10) || 1);
  if (studentAnswer === undefined || studentAnswer === null || String(studentAnswer).trim() === '') {
    return { is_correct: false, points_earned: 0, needs_manual: false };
  }

  let parsedOptions = question.options;
  if (typeof parsedOptions === 'string') {
    try {
      parsedOptions = JSON.parse(parsedOptions);
    } catch {
      parsedOptions = null;
    }
  }

  let testCases = Array.isArray(question.test_cases) ? question.test_cases : [];
  if (testCases.length === 0 && parsedOptions && Array.isArray(parsedOptions.test_cases)) {
    testCases = parsedOptions.test_cases;
  }

  const language = String(parsedOptions?.language || 'javascript').toLowerCase();

  // 1. Server-verified sandboxed test execution via Piston
  if (question.question_type === 'coding' && testCases.length > 0) {
    try {
      const results = await Promise.all(
        testCases.map(async (tc) => {
          const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
          const expectedRaw = getNormalizedExpected(tc);
          const execPayload = buildPistonExecutionRequest(String(studentAnswer), language, rawInput);
          const startedAt = Date.now();

          const res = await fetch('https://emkc.org/api/v2/piston/execute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(5000),
            body: JSON.stringify(execPayload)
          });

          if (!res.ok) {
            throw new Error(`Piston returned HTTP ${res.status}`);
          }

          const data = await res.json();
          const details = extractPistonRunDetails(data, Date.now() - startedAt);
          if (!details.ok) {
            return false;
          }
          return areOutputsEqual(details.output, expectedRaw);
        })
      );

      const passed = results.filter(Boolean).length;
      const ratio = testCases.length > 0 ? passed / testCases.length : 0;
      return {
        is_correct: passed === testCases.length,
        points_earned: Math.round(maxPoints * ratio),
        needs_manual: false
      };
    } catch (err) {
      console.warn('Server Piston evaluation unavailable, checking fallback:', err.message);
    }
  }

  // 2. AI grading fallback when test execution could not evaluate or no test cases exist
  if (process.env.GEMINI_API_KEY) {
    try {
      const aiRes = await gradeCodeWithGemini({
        questionText: question.question_text,
        studentAnswer,
        correctAnswer: question.correct_answer,
        points: maxPoints,
        language
      });
      if (aiRes?.success) {
        return {
          is_correct: aiRes.is_correct,
          points_earned: aiRes.points_earned,
          needs_manual: false
        };
      }
    } catch (err) {
      console.warn('Server AI grading fallback failed:', err.message);
    }
  }

  // 3. Flag for manual teacher review rather than failing valid code via exact string match
  return { is_correct: null, points_earned: 0, needs_manual: true };
}
