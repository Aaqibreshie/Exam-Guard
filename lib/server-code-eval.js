import { gradeCodeWithGemini } from './ai-grader.js';

const PISTON_LANGUAGES = {
  python: { lang: 'python', version: '3.10.0' },
  javascript: { lang: 'javascript', version: '18.15.0' },
  java: { lang: 'java', version: '15.0.2' },
  cpp: { lang: 'cpp', version: '10.2.0' },
  c: { lang: 'c', version: '10.2.0' },
  rust: { lang: 'rust', version: '1.68.2' }
};

function getNormalizedExpected(tc) {
  if (!tc || typeof tc !== 'object') return '';
  if (tc.expected_output !== undefined) return tc.expected_output;
  if (tc.expected !== undefined) return tc.expected;
  return '';
}

function areOutputsEqual(actualStr, expectedRaw) {
  const actualTrim = String(actualStr ?? '').trim();
  const expectedStr =
    typeof expectedRaw === 'object' && expectedRaw !== null
      ? JSON.stringify(expectedRaw)
      : String(expectedRaw ?? '').trim();

  if (actualTrim === expectedStr) return true;
  try {
    const parsedActual = JSON.parse(actualTrim);
    const parsedExpected = typeof expectedRaw === 'string' ? JSON.parse(expectedRaw) : expectedRaw;
    return JSON.stringify(parsedActual) === JSON.stringify(parsedExpected);
  } catch {
    return actualTrim.replace(/^["']|["']$/g, '') === expectedStr.replace(/^["']|["']$/g, '');
  }
}

function buildWrappedCode(code, language, rawInput) {
  const lang = String(language || 'javascript').toLowerCase();
  if (lang === 'javascript') {
    const inputLiteral = rawInput ? `(${rawInput})` : 'undefined';
    return `'use strict';
${code}

let __entryFn = null;
if (typeof solution === 'function') __entryFn = solution;
else if (typeof main === 'function') __entryFn = main;
else if (typeof solve === 'function') __entryFn = solve;

let __testInput = undefined;
try {
  __testInput = ${inputLiteral};
} catch (_) {
  __testInput = ${JSON.stringify(rawInput)};
}

let __res;
if (__entryFn) {
  if (__entryFn.length > 1 && Array.isArray(__testInput)) {
    __res = __entryFn(...__testInput);
  } else if (__testInput !== undefined) {
    __res = __entryFn(__testInput);
  } else {
    __res = __entryFn();
  }
} else if (typeof result !== 'undefined') {
  __res = result;
}

if (__res !== undefined) {
  if (typeof __res === 'object' && __res !== null) {
    console.log(JSON.stringify(__res));
  } else {
    console.log(String(__res));
  }
}`;
  }

  if (lang === 'python') {
    return `${code}

try:
    res = solution(${rawInput || 'None'})
    import json
    if isinstance(res, (dict, list, bool)):
        print(json.dumps(res))
    elif res is not None:
        print(res)
except Exception:
    pass`;
  }

  return code;
}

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
  const pistonLang = PISTON_LANGUAGES[language] || PISTON_LANGUAGES.javascript;

  // 1. Server-verified sandboxed test execution via Piston
  if (question.question_type === 'coding' && testCases.length > 0) {
    try {
      const results = await Promise.all(
        testCases.map(async (tc) => {
          const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
          const expectedRaw = getNormalizedExpected(tc);
          const wrapped = buildWrappedCode(String(studentAnswer), language, rawInput);

          const res = await fetch('https://emkc.org/api/v2/piston/execute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(5000),
            body: JSON.stringify({
              language: pistonLang.lang,
              version: pistonLang.version,
              files: [{ content: wrapped }],
              stdin: language === 'javascript' || language === 'python' ? '' : rawInput
            })
          });

          if (!res.ok) {
            throw new Error(`Piston returned HTTP ${res.status}`);
          }

          const data = await res.json();
          if (data?.run?.code && data.run.code !== 0) {
            return false;
          }
          const actualOut = data?.run?.stdout ?? data?.run?.output ?? data?.output ?? '';
          return areOutputsEqual(actualOut, expectedRaw);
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
