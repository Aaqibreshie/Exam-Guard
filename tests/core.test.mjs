import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PISTON_LANGUAGES,
  getNormalizedExpected,
  normalizeStdin,
  areOutputsEqual,
  buildPistonExecutionRequest,
  extractPistonRunDetails,
} from '../lib/code-harness.js';
import { scoreAnswer, calculateExamScore } from '../lib/scoring.js';
import { parseJSON, parseCSV, autoDetectAndParse } from '../lib/question-parser.js';
import { VisionProctor } from '../lib/vision-proctor.js';
import { saveAnswerBatch } from '../lib/answer-persistence.js';
import { saveOtp, verifyStoredOtp } from '../lib/otp-store.js';
import { isInstructorRole, isAdminRole } from '../lib/server-auth.js';

describe('code-harness', () => {
  it('normalizes expected_output and expected fields consistently', () => {
    assert.equal(getNormalizedExpected({ expected_output: '[3, 2, 1]' }), '[3, 2, 1]');
    assert.equal(getNormalizedExpected({ expected: 42 }), 42);
    assert.equal(getNormalizedExpected({}), '');
  });

  it('normalizes escaped newlines cleanly for stdin execution', () => {
    assert.equal(normalizeStdin('5\\n10'), '5\n10');
    assert.equal(normalizeStdin(null), '');
    assert.equal(normalizeStdin('5\n10'), '5\n10');
  });

  it('compares actual and expected outputs across string and JSON forms', () => {
    assert.equal(areOutputsEqual('[3,2,1]\n', '[3, 2, 1]'), true);
    assert.equal(areOutputsEqual(' "hello" ', 'hello'), true);
    assert.equal(areOutputsEqual('41', '42'), false);
  });

  it('builds Piston execution requests for all supported languages', () => {
    for (const lang of Object.keys(PISTON_LANGUAGES)) {
      const req = buildPistonExecutionRequest(
        lang === 'python' ? 'def solution(x): return x' : 'int main(){return 0;}',
        lang,
        '[1, 2]'
      );
      assert.equal(req.language, PISTON_LANGUAGES[lang].lang);
      assert.equal(req.version, PISTON_LANGUAGES[lang].version);
      assert.ok(Array.isArray(req.files) && req.files.length === 1);
    }

    const pyReq = buildPistonExecutionRequest('def solution(a, b): return a + b', 'python', '2, 3');
    assert.ok(pyReq.files[0].content.includes('__fn(*__arg)'));

    const javaReq = buildPistonExecutionRequest('public class Main {}', 'java', '10\\n20');
    assert.equal(javaReq.stdin, '10\n20');
    assert.equal(javaReq.files[0].name, 'Main.java');
  });

  it('extracts runtime telemetry and compile/runtime failures', () => {
    const okDetails = extractPistonRunDetails(
      { run: { code: 0, stdout: '42\n', stderr: '', cpu_time: 18, wall_time: 24, memory: 12 * 1024 * 1024 } },
      100
    );
    assert.equal(okDetails.ok, true);
    assert.equal(okDetails.output, '42');
    assert.equal(okDetails.runtimeMs, 18);
    assert.equal(okDetails.memoryMb, 12);

    const compileFail = extractPistonRunDetails(
      { compile: { code: 1, stderr: 'syntax error' }, run: { code: 0, stdout: '' } },
      50
    );
    assert.equal(compileFail.ok, false);
    assert.equal(compileFail.error, 'syntax error');
  });
});

describe('scoring', () => {
  it('scores MCQ, short_answer, and manual coding fallback accurately', () => {
    const questions = [
      { id: 'q1', question_type: 'mcq', correct_answer: 'Break', points: 2 },
      { id: 'q2', question_type: 'short_answer', correct_answer: 'Closure', points: 3 },
      { id: 'q3', question_type: 'coding', points: 5 },
    ];
    const report = calculateExamScore(questions, {
      q1: ' break ',
      q2: 'CLOSURE',
      q3: 'function solution() {}',
    });
    assert.equal(report.score, 5);
    assert.equal(report.totalPossible, 10);
    assert.equal(report.percentage, 50);
    assert.equal(report.needs_manual_grading, true);

    assert.deepEqual(scoreAnswer(questions[0], ''), { is_correct: false, points_earned: 0 });
  });
});

describe('question-parser', () => {
  it('parses JSON, CSV, and auto-detects coding vs MCQ items', () => {
    const jsonItems = parseJSON(
      JSON.stringify([
        {
          question: 'Pick one',
          options: { A: 'Alpha', B: 'Beta' },
          answer: 'B',
          points: 2,
        },
        {
          question: 'Write a function sum(a, b)',
          starter_code: 'function solution(a, b) { return a + b; }',
          test_cases: [{ input: '1, 2', expected_output: '3' }],
        },
      ])
    );
    assert.equal(jsonItems.length, 2);
    assert.equal(jsonItems[0].correct_answer, 'Beta');
    assert.equal(jsonItems[1].question_type, 'coding');

    const csvText = 'Question,OptionA,OptionB,OptionC,OptionD,CorrectAnswer,Points\n2+2?,3,4,5,6,4,2';
    const csvItems = parseCSV(csvText);
    assert.equal(csvItems.length, 1);
    assert.equal(csvItems[0].correct_answer, '4');
    assert.equal(csvItems[0].points, 2);

    assert.equal(autoDetectAndParse(csvText).length, 1);
  });
});

describe('vision-proctor obstruction detection', () => {
  it('flags dark lid, finger-over-lens tint, and bright uniform cover while passing varied scene', () => {
    const proctor = new VisionProctor();
    const width = 40;
    const height = 30;
    const makeFrame = (pixelFn) => {
      const buf = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const [r, g, b] = pixelFn(x, y);
          buf[idx] = r;
          buf[idx + 1] = g;
          buf[idx + 2] = b;
          buf[idx + 3] = 255;
        }
      }
      return buf;
    };

    const darkFrame = proctor._analyzeFrameIntegrity(makeFrame(() => [8, 8, 8]), width, height);
    assert.equal(darkFrame.isObstructed, true);

    const fingerFrame = proctor._analyzeFrameIntegrity(makeFrame(() => [88, 20, 18]), width, height);
    assert.equal(fingerFrame.isObstructed, true);

    const brightFrame = proctor._analyzeFrameIntegrity(makeFrame(() => [246, 246, 246]), width, height);
    assert.equal(brightFrame.isObstructed, true);

    const normalFrame = proctor._analyzeFrameIntegrity(
      makeFrame((x, y) => {
        // High-contrast desk + illuminated center region
        if (x > 12 && x < 28 && y > 6 && y < 22) return [195, 145, 118];
        return ((x + y) % 2 === 0) ? [45, 55, 65] : [180, 190, 200];
      }),
      width,
      height
    );
    assert.equal(normalFrame.isObstructed, false);
  });
});

describe('answer-persistence', () => {
  it('uses single upsert when constraint exists and falls back cleanly on 42P10', async () => {
    const upsertCalls = [];
    const mockOkDb = {
      from: () => ({
        upsert: async (rows, opts) => {
          upsertCalls.push({ rows, opts });
          return { error: null };
        },
      }),
    };

    const sampleRows = [
      { submission_id: 'sub-1', question_id: 'q1', student_answer: 'A' },
      { submission_id: 'sub-1', question_id: 'q2', student_answer: 'B' },
    ];
    await saveAnswerBatch(mockOkDb, 'sub-1', sampleRows, ['student_answer']);
    assert.equal(upsertCalls.length, 1);
    assert.equal(upsertCalls[0].opts.onConflict, 'submission_id,question_id');

    const inserted = [];
    const updated = [];
    const mockLegacyDb = {
      from: () => ({
        upsert: async () => ({ error: { code: '42P10', message: 'missing unique constraint' } }),
        select: () => ({
          eq: async () => ({ data: [{ id: 'ans-1', question_id: 'q1' }], error: null }),
        }),
        insert: async (rows) => {
          inserted.push(...rows);
          return { error: null };
        },
        update: (data) => ({
          eq: async (_col, rowId) => {
            updated.push({ id: rowId, data });
            return { error: null };
          },
        }),
      }),
    };

    await saveAnswerBatch(mockLegacyDb, 'sub-1', sampleRows, ['student_answer']);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].id, 'ans-1');
    assert.equal(inserted.length, 1);
    assert.equal(inserted[0].question_id, 'q2');
  });
});

describe('otp-store & server-auth helpers', () => {
  it('hashes OTPs, strips password metadata, and enforces attempt limits in fallback store', async () => {
    const email = `test-${Date.now()}@example.com`;
    const saveRes = await saveOtp(email, '123456', { fullName: 'Ada', password: 'secret-password' });
    assert.equal(saveRes.stored, 'memory');

    const wrong = await verifyStoredOtp(email, '000000');
    assert.equal(wrong.valid, false);

    const ok = await verifyStoredOtp(email, '123456');
    assert.equal(ok.valid, true);
    assert.equal(ok.data.fullName, 'Ada');
    assert.equal('password' in ok.data, false);

    const replay = await verifyStoredOtp(email, '123456');
    assert.equal(replay.valid, false);
  });

  it('normalizes instructor and admin roles accurately', () => {
    assert.equal(isInstructorRole('teacher'), true);
    assert.equal(isInstructorRole('ADMIN'), true);
    assert.equal(isInstructorRole('student'), false);
    assert.equal(isAdminRole('admin'), true);
    assert.equal(isAdminRole('teacher'), false);
  });
});
