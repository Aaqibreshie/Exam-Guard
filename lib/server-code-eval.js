import { gradeCodeWithGemini } from './ai-grader.js';
import {
  areOutputsEqual,
  buildPistonExecutionRequest,
  extractPistonRunDetails,
  getNormalizedExpected,
  runPistonTestCasesPaced
} from './code-harness.js';
import { executeJavaScriptInVm } from './js-vm-runner.js';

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

  // 1. Server-verified sandboxed test execution (local Node VM for JS, Piston/Wandbox for compiled/other languages)
  if (question.question_type === 'coding' && testCases.length > 0) {
    try {
      let passed = 0;
      if (language === 'javascript') {
        const vmEval = await executeJavaScriptInVm(String(studentAnswer), testCases);
        passed = vmEval.passed || 0;
      } else {
        const pacedRuns = await runPistonTestCasesPaced(testCases, (tc) => {
          const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
          return buildPistonExecutionRequest(String(studentAnswer), language, rawInput, { isTestCase: true });
        });

        const results = pacedRuns.map(({ tc, data, elapsedMs }) => {
          const expectedRaw = getNormalizedExpected(tc);
          const details = extractPistonRunDetails(data, elapsedMs);
          if (!details.ok) {
            return false;
          }
          return areOutputsEqual(details.output, expectedRaw);
        });
        passed = results.filter(Boolean).length;
      }

      const ratio = testCases.length > 0 ? passed / testCases.length : 0;
      return {
        is_correct: passed === testCases.length,
        points_earned: Math.round(maxPoints * ratio),
        needs_manual: false
      };
    } catch (err) {
      console.warn('Server code evaluation unavailable, checking fallback:', err.message);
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
