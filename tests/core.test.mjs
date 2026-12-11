import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PISTON_LANGUAGES,
  getNormalizedExpected,
  normalizeStdin,
  areOutputsEqual,
  detectJsEntryFunctionName,
  detectPythonEntryFunctionName,
  buildPistonExecutionRequest,
  extractPistonRunDetails,
  mapWandboxToPistonResponse,
  stripTopLevelJavaPublic,
} from '../lib/code-harness.js';
import { executeJavaScriptInVm } from '../lib/js-vm-runner.js';
import { scoreAnswer, calculateExamScore } from '../lib/scoring.js';
import { parseJSON, parseCSV, parsePlainText, autoDetectAndParse } from '../lib/question-parser.js';
import { VisionProctor } from '../lib/vision-proctor.js';
import { saveAnswerBatch } from '../lib/answer-persistence.js';
import { saveOtp, verifyStoredOtp } from '../lib/otp-store.js';
import { getUserRole, isInstructorRole, isAdminRole } from '../lib/server-auth.js';
import {
  sanitizeQuestionForStudent,
  computeAuthoritativeSubmissionGuards,
  isAnswerKeyUnlocked,
  validatePublicSignupRole,
} from '../lib/submission-guard.js';
import { applyDeterministicExamShuffle } from '../lib/exam-shuffle.js';
import {
  escapeCsvCell,
  buildGradebookCsv,
  buildGradebookFilename,
  getCandidateIntegrityScore,
} from '../lib/gradebook-export.js';
import {
  EVIDENCE_BUCKET,
  isValidEvidenceStoragePath,
  parseEvidenceJpegDataUrl,
  deleteSubmissionEvidence,
  purgeExpiredEvidence,
  resolveRetentionDays,
  DEFAULT_RETENTION_DAYS,
} from '../lib/evidence-storage.js';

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

    const jsMultiArgReq = buildPistonExecutionRequest(
      'function solution(nums, target) { return [nums.length, target]; }',
      'javascript',
      '[2, 7, 11, 15], 9'
    );
    const logs = [];
    new Function('console', jsMultiArgReq.files[0].content)({ log: (v) => logs.push(v) });
    assert.equal(logs[0], '[4,9]');

    const jsCommaScalarReq = buildPistonExecutionRequest(
      'function solution(a, b) { return a + b; }',
      'javascript',
      '2, 3'
    );
    const scalarLogs = [];
    new Function('console', jsCommaScalarReq.files[0].content)({ log: (v) => scalarLogs.push(v) });
    assert.equal(scalarLogs[0], '5');

    const jsRawStrReq = buildPistonExecutionRequest(
      'function solution(s) { return s.toUpperCase(); }',
      'javascript',
      'hello world'
    );
    const rawLogs = [];
    new Function('console', jsRawStrReq.files[0].content)({ log: (v) => rawLogs.push(v) });
    assert.equal(rawLogs[0], 'HELLO WORLD');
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

    const csvText = 'Question,OptionA,OptionB,OptionC,OptionD,CorrectAnswer,Points\n"What does 2, 3 evaluate to?",3,4,5,6,3,2';
    const csvItems = parseCSV(csvText);
    assert.equal(csvItems.length, 1);
    assert.equal(csvItems[0].question_text, 'What does 2, 3 evaluate to?');
    assert.equal(csvItems[0].correct_answer, '3');
    assert.equal(csvItems[0].points, 2);

    const codingLangJson = parseJSON(
      JSON.stringify([
        {
          question: 'Print input in Python',
          type: 'coding',
          options: { language: 'python' },
          starter_code: 'def solution(x): return x',
          test_cases: [{ input: '1', expected_output: '1' }],
        },
      ])
    );
    assert.equal(codingLangJson[0].question_type, 'coding');
    assert.deepEqual(codingLangJson[0].options, { language: 'python' });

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

describe('submission-guard integrity & sanitization', () => {
  it('strips hidden test cases from both test_cases and options.test_cases', () => {
    const sanitized = sanitizeQuestionForStudent({
      id: 'q1',
      question_type: 'project',
      correct_answer: 'secret',
      test_cases: [
        { input: '1', expected_output: '2', hidden: false },
        { input: '9', expected_output: '10', hidden: true },
      ],
      options: {
        is_coding: true,
        correct_answer: 'secret-opt',
        test_cases: [
          { input: 'a', expected_output: 'A', hidden: false },
          { input: 'z', expected_output: 'Z', hidden: true },
        ],
      },
    });

    assert.equal('correct_answer' in sanitized, false);
    assert.equal(sanitized.test_cases.length, 1);
    assert.equal(sanitized.test_cases[0].input, '1');
    assert.equal('correct_answer' in sanitized.options, false);
    assert.equal(sanitized.options.test_cases.length, 1);
    assert.equal(sanitized.options.test_cases[0].input, 'a');
  });

  it('prevents warning_count downgrade, respects zero-warning policy, and locks late answer injection', () => {
    const startedAt = new Date(1_000_000).toISOString();

    // Client tries warning_count: 0 when server recorded 3 against max_warnings: 3
    const expelledGuards = computeAuthoritativeSubmissionGuards({
      submission: { started_at: startedAt, warning_count: 3 },
      exam: { duration_minutes: 60, max_warnings: 3 },
      submittedAnswers: { q1: 'A' },
      clientWarningCount: 0,
      clientStatus: 'submitted',
      nowMs: 1_100_000,
    });
    assert.equal(expelledGuards.authoritativeWarnings, 3);
    assert.equal(expelledGuards.status, 'expelled');

    // Zero-warning policy: 0 warnings submitted cleanly, 1 warning triggers expulsion
    const zeroOk = computeAuthoritativeSubmissionGuards({
      submission: { started_at: startedAt, warning_count: 0 },
      exam: { duration_minutes: 60, max_warnings: 0 },
      submittedAnswers: { q1: 'A' },
      clientWarningCount: 0,
      clientStatus: 'submitted',
      nowMs: 1_100_000,
    });
    assert.equal(zeroOk.status, 'submitted');

    const zeroExpelled = computeAuthoritativeSubmissionGuards({
      submission: { started_at: startedAt, warning_count: 1 },
      exam: { duration_minutes: 60, max_warnings: 0 },
      submittedAnswers: { q1: 'A' },
      clientWarningCount: 0,
      clientStatus: 'submitted',
      nowMs: 1_100_000,
    });
    assert.equal(zeroExpelled.status, 'expelled');

    // Past duration + grace: falls back to preDeadlineAnswersMap
    const lateGuards = computeAuthoritativeSubmissionGuards({
      submission: { started_at: startedAt, warning_count: 0 },
      exam: { duration_minutes: 30, max_warnings: 3 },
      submittedAnswers: { q1: 'CHEATED_LATE' },
      preDeadlineAnswersMap: { q1: 'SAVED_ON_TIME' },
      clientWarningCount: 0,
      clientStatus: 'submitted',
      nowMs: 1_000_000 + 35 * 60 * 1000,
    });
    assert.equal(lateGuards.isPastDeadline, true);
    assert.equal(lateGuards.autoSubmitted, true);
    assert.deepEqual(lateGuards.answersToGrade, { q1: 'SAVED_ON_TIME' });
  });

  it('locks answer keys until end_time and blocks admin self-registration', () => {
    const nowMs = 2_000_000;
    assert.equal(isAnswerKeyUnlocked({ end_time: new Date(nowMs + 60_000).toISOString() }, nowMs), false);
    assert.equal(isAnswerKeyUnlocked({ end_time: new Date(nowMs - 1_000).toISOString() }, nowMs), true);
    assert.equal(isAnswerKeyUnlocked({ end_time: null }, nowMs), true);

    const adminAttempt = validatePublicSignupRole({ role: 'admin' });
    assert.equal(adminAttempt.allowed, false);
    assert.equal(adminAttempt.status, 403);

    const teacherLocked = validatePublicSignupRole({
      role: 'teacher',
      inviteCode: 'wrong',
      configuredTeacherInviteCode: 'SECRET-FACULTY',
    });
    assert.equal(teacherLocked.allowed, false);

    const teacherValid = validatePublicSignupRole({
      role: 'teacher',
      inviteCode: 'SECRET-FACULTY',
      configuredTeacherInviteCode: 'SECRET-FACULTY',
    });
    assert.equal(teacherValid.allowed, true);
    assert.equal(teacherValid.role, 'teacher');
  });
});

describe('exam-shuffle & gradebook-export', () => {
  it('deterministically shuffles questions and MCQ options per submissionId', () => {
    const questions = [
      { id: 'q1', question_type: 'mcq', options: ['Opt A', 'Opt B', 'Opt C', 'Opt D'] },
      { id: 'q2', question_type: 'mcq', options: ['Red', 'Green', 'Blue', 'Yellow'] },
      { id: 'q3', question_type: 'short_answer', options: null },
      { id: 'q4', question_type: 'coding', options: { language: 'javascript' } },
      { id: 'q5', question_type: 'mcq', options: ['One', 'Two', 'Three', 'Four'] },
    ];

    const runA1 = applyDeterministicExamShuffle(questions, {
      submissionId: 'sub-alpha',
      shuffleQuestions: true,
      shuffleOptions: true,
    });
    const runA2 = applyDeterministicExamShuffle(questions, {
      submissionId: 'sub-alpha',
      shuffleQuestions: true,
      shuffleOptions: true,
    });
    const runB = applyDeterministicExamShuffle(questions, {
      submissionId: 'sub-beta-99',
      shuffleQuestions: true,
      shuffleOptions: true,
    });

    // Exact repeatability across page refreshes for same submission_id
    assert.deepEqual(runA1, runA2);
    // Non-mutation of source questions/options
    assert.deepEqual(questions.map((q) => q.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
    assert.deepEqual(questions[0].options, ['Opt A', 'Opt B', 'Opt C', 'Opt D']);
    // Coding options object remains untouched
    const codingQ = runA1.find((q) => q.id === 'q4');
    assert.deepEqual(codingQ.options, { language: 'javascript' });
    // Distinct order for different submission_id
    assert.notDeepEqual(
      runA1.map((q) => q.id),
      runB.map((q) => q.id)
    );
  });

  it('escapes formula injection/RFC-4180 CSV cells and builds valid gradebook output', () => {
    assert.equal(escapeCsvCell('=cmd()'), "'=cmd()");
    assert.equal(escapeCsvCell('Ada, "Lovelace"'), '"Ada, ""Lovelace"""');
    assert.equal(
      getCandidateIntegrityScore([{ event_type: 'multiple_faces_detected' }, { event_type: 'tab_switch' }]),
      70
    );

    const csv = buildGradebookCsv({
      submissions: [
        {
          student: { full_name: '=SUM(A1:A2)', batch: 'Batch 1, AM' },
          status: 'submitted',
          score: 18,
          total_possible: 20,
          percentage: 90,
          warning_count: 1,
          cheat_logs: [{ event_type: 'tab_switch' }],
          submitted_at: '2026-12-05T10:00:00.000Z',
        },
      ],
    });

    assert.ok(csv.includes("'=SUM(A1:A2)"));
    assert.ok(csv.includes('"Batch 1, AM"'));
    assert.ok(csv.includes('90%'));
    assert.ok(csv.includes('95%'));
    assert.match(buildGradebookFilename('HTML & CSS Class Test'), /^html-css-class-test-gradebook-\d{4}-\d{2}-\d{2}\.csv$/);
  });
});

describe('evidence-storage & safe auto-purge', () => {
  it('validates JPEG snapshots, enforces 50 KB size cap, and blocks traversal paths', () => {
    const validJpeg = Buffer.alloc(128, 0xaa);
    validJpeg[0] = 0xff;
    validJpeg[1] = 0xd8;
    const validUrl = `data:image/jpeg;base64,${validJpeg.toString('base64')}`;
    const ok = parseEvidenceJpegDataUrl(validUrl);
    assert.equal(ok.valid, true);
    assert.equal(ok.buffer.length, 128);

    const pngUrl = `data:image/png;base64,${validJpeg.toString('base64')}`;
    assert.equal(parseEvidenceJpegDataUrl(pngUrl).valid, false);

    const fakeJpeg = Buffer.from('not-a-real-jpeg-file-with-valid-length-padding-bytes');
    assert.equal(
      parseEvidenceJpegDataUrl(`data:image/jpeg;base64,${fakeJpeg.toString('base64')}`).valid,
      false
    );

    const hugeJpeg = Buffer.alloc(52 * 1024, 0xbb);
    hugeJpeg[0] = 0xff;
    hugeJpeg[1] = 0xd8;
    assert.equal(
      parseEvidenceJpegDataUrl(`data:image/jpeg;base64,${hugeJpeg.toString('base64')}`).valid,
      false
    );

    assert.equal(
      isValidEvidenceStoragePath('sub-12345678/log-12345678.jpg'),
      true
    );
    assert.equal(isValidEvidenceStoragePath('../other/log-12345678.jpg'), false);
    assert.equal(isValidEvidenceStoragePath('/sub-12345678/log-12345678.jpg'), false);
    assert.equal(isValidEvidenceStoragePath('sub-12345678/nested/file.jpg'), false);
    assert.equal(isValidEvidenceStoragePath('sub-12345678/file.png'), false);
  });

  it('deletes only valid snapshot files inside target submission folder on reset', async () => {
    const removedBatches = [];
    const mockSupabase = {
      storage: {
        from(bucket) {
          assert.equal(bucket, EVIDENCE_BUCKET);
          return {
            async list(prefix) {
              assert.equal(prefix, 'sub-11112222');
              return {
                data: [
                  { name: 'snap-aaaa1111.jpg' },
                  { name: 'snap-bbbb2222.jpg' },
                  { name: '.emptyFolderPlaceholder' },
                ],
                error: null,
              };
            },
            async remove(paths) {
              removedBatches.push(paths);
              return { data: [], error: null };
            },
          };
        },
      },
    };

    const res = await deleteSubmissionEvidence(mockSupabase, 'sub-11112222');
    assert.equal(res.deletedCount, 2);
    assert.deepEqual(removedBatches, [
      ['sub-11112222/snap-aaaa1111.jpg', 'sub-11112222/snap-bbbb2222.jpg'],
    ]);

    const badPrefixRes = await deleteSubmissionEvidence(mockSupabase, '../bad');
    assert.equal(badPrefixRes.deletedCount, 0);
  });

  it('purges ONLY expired storage blobs and nulls evidence_url without deleting cheat_logs rows', async () => {
    const removedPaths = [];
    const updatedCalls = [];
    let deletedCheatLogs = false;

    const createCheatLogsBuilder = () => {
      const filters = {
        mode: 'select',
        payload: null,
        ids: null,
      };
      const builder = {
        select() {
          filters.mode = 'select';
          return builder;
        },
        update(payload) {
          filters.mode = 'update';
          filters.payload = payload;
          return builder;
        },
        delete() {
          deletedCheatLogs = true;
          return builder;
        },
        not() { return builder; },
        lt() { return builder; },
        order() { return builder; },
        limit() { return builder; },
        in(col, vals) {
          if (filters.mode === 'update') {
            filters.ids = vals;
            updatedCalls.push({ col, vals, payload: filters.payload });
            return Promise.resolve({ error: null });
          }
          return builder;
        },
        then(resolve) {
          if (filters.mode === 'select') {
            resolve({
              data: [
                { id: 'log-1', evidence_url: 'sub-aaaa1111/snap-11112222.jpg' },
                { id: 'log-2', evidence_url: '../tampered/path.jpg' },
                { id: 'log-3', evidence_url: 'sub-aaaa1111/snap-33334444.jpg' },
              ],
              error: null,
            });
          } else {
            resolve({ error: null });
          }
        },
      };
      return builder;
    };

    const mockSupabase = {
      from(table) {
        if (table === 'cheat_logs') return createCheatLogsBuilder();
        throw new Error(`Unexpected table mutation: ${table}`);
      },
      storage: {
        from(bucket) {
          assert.equal(bucket, EVIDENCE_BUCKET);
          return {
            async remove(paths) {
              removedPaths.push(...paths);
              return { data: [], error: null };
            },
          };
        },
      },
    };

    const res = await purgeExpiredEvidence({ adminSupabase: mockSupabase, olderThanDays: 30 });
    assert.equal(res.purgedCount, 2);
    assert.equal(res.skipped, 1);
    assert.equal(deletedCheatLogs, false);
    assert.deepEqual(removedPaths, [
      'sub-aaaa1111/snap-11112222.jpg',
      'sub-aaaa1111/snap-33334444.jpg',
    ]);
    assert.deepEqual(updatedCalls, [
      { col: 'id', vals: ['log-1', 'log-3'], payload: { evidence_url: null } },
    ]);
  });

  it('does not clear evidence_url if storage deletion errors and degrades cleanly if column is missing', async () => {
    let updatedDbOnStorageError = false;
    const mockStorageFail = {
      from() {
        return {
          select() { return this; },
          update() { updatedDbOnStorageError = true; return this; },
          not() { return this; },
          lt() { return this; },
          order() { return this; },
          limit() {
            return Promise.resolve({
              data: [{ id: 'log-9', evidence_url: 'sub-99998888/snap-77776666.jpg' }],
              error: null,
            });
          },
        };
      },
      storage: {
        from() {
          return {
            async remove() {
              return { error: { message: 'Temporary upstream 503' } };
            },
          };
        },
      },
    };

    const failRes = await purgeExpiredEvidence({ adminSupabase: mockStorageFail });
    assert.equal(failRes.purgedCount, 0);
    assert.equal(failRes.error, 'Temporary upstream 503');
    assert.equal(updatedDbOnStorageError, false);

    const mockMissingCol = {
      from() {
        return {
          select() { return this; },
          not() { return this; },
          lt() { return this; },
          order() { return this; },
          limit() {
            return Promise.resolve({
              data: null,
              error: { code: '42703', message: 'column cheat_logs.evidence_url does not exist' },
            });
          },
        };
      },
      storage: { from() { return {}; } },
    };

    const missingColRes = await purgeExpiredEvidence({ adminSupabase: mockMissingCol });
    assert.equal(missingColRes.purgedCount, 0);
    assert.equal(missingColRes.schemaMissing, true);
  });
});

describe('comprehensive regression fixes', () => {
  it('detects domain-specific JS and Python function names for code runner & Piston', () => {
    const jsCode = '// helper comment\nfunction multiplyAboveThreshold(nums, t) {\n  return nums.filter(x => x > t).reduce((a, b) => a * b, 1);\n}';
    assert.equal(detectJsEntryFunctionName(jsCode), 'multiplyAboveThreshold');
    const jsPiston = buildPistonExecutionRequest(jsCode, 'javascript', '[1, 5, 2], 2');
    assert.ok(jsPiston.files[0].content.includes('multiplyAboveThreshold'));

    const pyCode = 'def two_sum(nums, target):\n    return [0, 1]';
    assert.equal(detectPythonEntryFunctionName(pyCode), 'two_sum');
    const pyPiston = buildPistonExecutionRequest(pyCode, 'python', '[2, 7], 9');
    assert.ok(pyPiston.files[0].content.includes('__fn = two_sum'));
  });

  it('parses numbered plain-text questions, 2-option CSVs, and 0-indexed JSON answers accurately', () => {
    const plain = parsePlainText(
      '1. What is React?\nA) UI Library\nB) Database\nAnswer: A\n\n2. Define ACID.'
    );
    assert.equal(plain.length, 2);
    assert.equal(plain[0].question_text, 'What is React?');
    assert.deepEqual(plain[0].options, ['UI Library', 'Database']);
    assert.equal(plain[0].correct_answer, 'UI Library');
    assert.equal(plain[1].question_text, 'Define ACID.');

    const csv = parseCSV(
      'Question,Option_A,Option_B,Correct_Answer,Points\n"HTTP status 200 means?",OK,Not Found,OK,2'
    );
    assert.equal(csv.length, 1);
    assert.deepEqual(csv[0].options, ['OK', 'Not Found']);
    assert.equal(csv[0].correct_answer, 'OK');
    assert.equal(csv[0].points, 2);

    const json = parseJSON(JSON.stringify([
      { question: 'First option wins', options: ['Zero', 'One'], correct_answer: 0, subject: 'JavaScript' }
    ]));
    assert.equal(json.length, 1);
    assert.equal(json[0].correct_answer, 'Zero');
    assert.equal(json[0].subject, 'JavaScript');
  });

  it('shuffles stringified MCQ options and strips nested correct_answer on sanitize', () => {
    const raw = sanitizeQuestionForStudent({
      id: 'q-str',
      question_type: 'mcq',
      options: JSON.stringify(['Alpha', 'Beta', 'Gamma']),
      correct_answer: 'Alpha',
    });
    assert.deepEqual(raw.options, ['Alpha', 'Beta', 'Gamma']);
    const shuffled = applyDeterministicExamShuffle([raw], {
      submissionId: 'sub-xyz-999',
      shuffleQuestions: false,
      shuffleOptions: true,
    });
    assert.deepEqual(shuffled[0].options.slice().sort(), ['Alpha', 'Beta', 'Gamma']);
  });

  it('prevents teacher grading from overwriting live student_answer and ignores user_metadata role escalation', async () => {
    const updatedPayloads = [];
    const mockDb = {
      from() {
        return {
          select() { return this; },
          eq() { return Promise.resolve({ data: [{ id: 'ans-1', question_id: 'q-1' }], error: null }); },
          update(payload) {
            updatedPayloads.push(payload);
            return { eq: () => Promise.resolve({ error: null }) };
          },
          insert() {
            return Promise.resolve({ error: null });
          },
        };
      },
    };

    await saveAnswerBatch(
      mockDb,
      'sub-1',
      [{ submission_id: 'sub-1', question_id: 'q-1', student_answer: 'stale text', is_correct: true, points_earned: 5 }],
      ['is_correct', 'points_earned']
    );
    assert.equal(updatedPayloads.length, 1);
    assert.equal('student_answer' in updatedPayloads[0], false);
    assert.deepEqual(updatedPayloads[0], { is_correct: true, points_earned: 5 });

    const failingProfileAdmin = {
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          single() { return Promise.resolve({ data: null, error: { message: 'denied' } }); },
        };
      },
    };
    const resolvedRole = await getUserRole(failingProfileAdmin, {
      id: 'u-1',
      user_metadata: { role: 'admin' },
      app_metadata: {},
    });
    assert.equal(resolvedRole, 'student');
  });

  it('parses sparse CSV rows with empty middle/trailing columns without infinite loops', () => {
    const sparseCsv = [
      'question,option_a,option_b,option_c,option_d,answer,points',
      'Q1,,B,C,D,B,1',
      '"Explain ""DOM"", briefly",,,,,Document Object Model,',
    ].join('\n');
    const parsed = parseCSV(sparseCsv);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].question_text, 'Q1');
    assert.equal(parsed[0].question_type, 'mcq');
    assert.deepEqual(parsed[0].options, ['B', 'C', 'D']);
    assert.equal(parsed[0].correct_answer, 'B');
    assert.equal(parsed[0].points, 1);

    assert.equal(parsed[1].question_text, 'Explain "DOM", briefly');
    assert.equal(parsed[1].question_type, 'short_answer');
    assert.equal(parsed[1].options, null);
    assert.equal(parsed[1].correct_answer, 'Document Object Model');
    assert.equal(parsed[1].points, 1);
  });

  it('matches single-quoted array and string test case outputs cleanly', () => {
    assert.equal(areOutputsEqual('["banana","apple"]', "['banana', 'apple']"), true);
    assert.equal(areOutputsEqual('racecar', "'racecar'"), true);
    assert.equal(areOutputsEqual('{"ok":true}', "{'ok': true}"), true);
    assert.equal(areOutputsEqual('["apple","banana"]', "['banana', 'apple']"), false);
  });

  it('parses LeetCode-style JSON coding problems with solutionJS, category, fences, and rejects broken JSON instead of text fallback', () => {
    const wrappedJson = [
      '```json',
      '[',
      '  {',
      '    "id": 1,',
      '    "leetcodeNumber": 1,',
      '    "title": "Two Sum",',
      '    "difficulty": "Easy",',
      '    "category": "Arrays & Hashing",',
      '    "problem": "Given an array of integers nums and an integer target, return indices of the two numbers such that they add up to target.",',
      '    "solutionJS": "function twoSum(nums, target) {\\n  return [];\\n}",',
      '    "timeComplexity": "O(n)",',
      '    "spaceComplexity": "O(n)",',
      '  },',
      ']',
      '```',
    ].join('\n');

    const parsed = autoDetectAndParse(wrappedJson);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].question_type, 'coding');
    assert.equal(parsed[0].subject, 'Arrays & Hashing');
    assert.deepEqual(parsed[0].options, { language: 'javascript' });
    assert.match(parsed[0].question_text, /^Two Sum\n\nGiven an array of integers nums/);
    assert.match(parsed[0].correct_answer, /function twoSum\(nums, target\)/);
    assert.match(parsed[0].starter_code, /function twoSum\(nums, target\)/);
    assert.equal(parsed[0].points, 5);

    assert.throws(
      () => autoDetectAndParse('[ { "id": 1, "title": "Two Sum" '),
      /Invalid JSON format/
    );

    const googleAiCopyJson = [
      '[',
      '  {',
      '    "id": 16,',
      '    "leetcodeNumber": 20,',
      'Use code with caution.',
      '    "title": "Valid Parentheses",',
      '    "category": "Stack",',
      '    "problem": "Given a string s, determine if valid.",',
      '    "solutionJS": "function isValid(s) { return true; }"',
      '  },',
      '  {',
      '    "id": 17,',
      '    "title": "Min Stack",',
      '    "category": "Stack",',
      '    "problem": "Design a stack supporting getMin.",',
      '    "solutionJS": "class MinStack { constructor() {} }"',
      '  }',
      ']',
    ].join('\n');

    const cleanedParsed = autoDetectAndParse(googleAiCopyJson);
    assert.equal(cleanedParsed.length, 2);
    assert.equal(cleanedParsed[0].question_type, 'coding');
    assert.equal(cleanedParsed[0].subject, 'Stack');
    assert.match(cleanedParsed[1].starter_code, /^class MinStack \{/);
  });

  it('executes sync and async JavaScript test cases safely in local Node VM without external network', async () => {
    const code = `
      function twoSum(nums, target) {
        const map = new Map();
        for (let i = 0; i < nums.length; i++) {
          const diff = target - nums[i];
          if (map.has(diff)) return [map.get(diff), i];
          map.set(nums[i], i);
        }
        return [];
      }
    `;
    const res = await executeJavaScriptInVm(code, [
      { input: '[2, 7, 11, 15], 9', expected_output: '[0, 1]' },
      { input: '[3, 2, 4], 6', expected_output: '[1, 2]' },
    ]);
    assert.equal(res.passed, 2);
    assert.equal(res.total, 2);
    assert.equal(res.failed_tests.length, 0);

    // Async JS function support & malformed non-object test case filtering
    const asyncRes = await executeJavaScriptInVm(
      'async function solution(n) { return n * 3; }',
      [null, { input: '7', expected_output: '21' }]
    );
    assert.equal(asyncRes.passed, 1);

    // Timeout & sandbox isolation check (no access to Node process)
    const escapeAttempt = await executeJavaScriptInVm(
      'function solve() { return typeof process; }',
      [{ input: '', expected_output: 'undefined' }]
    );
    assert.equal(escapeAttempt.passed, 1);

    const infiniteLoop = await executeJavaScriptInVm('while (true) {}', [], { timeoutMs: 80 });
    assert.equal(infiniteLoop.passed, 0);
    assert.match(infiniteLoop.error, /timed out/i);
  });

  it('ignores indented Python class methods and skips empty-input wrapper invocation', () => {
    const pyClassCode = [
      'class MinStack:',
      '    def __init__(self):',
      '        self.items = []',
    ].join('\n');
    assert.equal(detectPythonEntryFunctionName(pyClassCode), null);

    const pyFnCode = 'def solution(arr, k=1):\n    return len(arr) + k\n';
    assert.equal(detectPythonEntryFunctionName(pyFnCode), 'solution');

    const compileOnlyReq = buildPistonExecutionRequest(pyFnCode, 'python', '');
    assert.equal(compileOnlyReq.files[0].content, pyFnCode);

    const testReq = buildPistonExecutionRequest(pyFnCode, 'python', '[1, 2, 3]');
    assert.match(testReq.files[0].content, /__req_pos/);
  });

  it('maps Wandbox compile and runtime payloads to Piston telemetry shape', () => {
    const okPiston = mapWandboxToPistonResponse({
      status: '0',
      compiler_error: '',
      program_output: '[0, 1]\n',
      program_error: '',
    }, 42);
    const details = extractPistonRunDetails(okPiston, 42);
    assert.equal(details.ok, true);
    assert.equal(details.output, '[0, 1]');
    assert.equal(details.runtimeMs, 42);

    const compileFailPiston = mapWandboxToPistonResponse({
      status: '1',
      compiler_error: 'error: expected ;',
      program_output: '',
      program_error: '',
    }, 15);
    const failDetails = extractPistonRunDetails(compileFailPiston, 15);
    assert.equal(failDetails.ok, false);
    assert.match(failDetails.error, /expected ;/);
  });

  it('detects centered desk-distance faces with warm wall edges while rejecting empty flat surfaces', () => {
    const proctor = new VisionProctor();
    const width = 160;
    const height = 120;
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

    // Centered face (~26x28px) with eye/shadow contrast plus a warm wood edge on far right
    const faceStats = proctor._analyzeFrameIntegrity(
      makeFrame((x, y) => {
        if (x >= 68 && x <= 90 && y >= 42 && y <= 68) {
          if (y >= 50 && y <= 53 && ((x >= 72 && x <= 76) || (x >= 82 && x <= 86))) {
            return [65, 45, 38]; // eye shadows
          }
          return (x + y) % 4 === 0 ? [155, 118, 96] : [188, 146, 120];
        }
        if (x > 142 && y > 80) return [192, 152, 124]; // warm wall strip on edge
        return [215, 222, 228];
      }),
      width,
      height
    );
    assert.equal(faceStats.isObstructed, false);
    const faces = proctor._fallbackDetectFace(faceStats);
    assert.equal(faces.length, 1);
    assert.ok(faces[0].x >= 40 && faces[0].x <= 95);

    // Uniform flat beige wall with zero facial feature contrast must return 0 faces
    const wallStats = proctor._analyzeFrameIntegrity(
      makeFrame(() => [190, 150, 122]),
      width,
      height
    );
    assert.deepEqual(proctor._fallbackDetectFace(wallStats), []);
  });

  it('blocks VM prototype-chain Function RCE escapes and terminates async microtask loops', async () => {
    const rceAttempt1 = await executeJavaScriptInVm(
      "function solve() { return Object.constructor('return typeof process')(); }",
      [{ input: '', expected_output: 'undefined' }]
    );
    assert.equal(rceAttempt1.passed, 0);
    assert.match(rceAttempt1.failed_tests[0].actual_output, /Error:/);

    const rceAttempt2 = await executeJavaScriptInVm(
      "function solve() { return console.log.constructor('return process')(); }",
      [{ input: '', expected_output: 'ok' }]
    );
    assert.equal(rceAttempt2.passed, 0);
    assert.match(rceAttempt2.failed_tests[0].actual_output, /Error:/);

    const asyncInfinite = await executeJavaScriptInVm(
      'async function solution() { while (true) { await Promise.resolve(); } }',
      [{ input: '', expected_output: '1' }],
      { timeoutMs: 80 }
    );
    assert.equal(asyncInfinite.passed, 0);
    assert.match(asyncInfinite.failed_tests[0].actual_output, /timed out/i);
  });

  it('handles Wandbox compiler warnings, Java comments/modifiers, and Python __future__/tuples cleanly', () => {
    const warningOnly = mapWandboxToPistonResponse({
      status: '0',
      compiler_error: '',
      compiler_message: 'warning: unused variable x [-Wunused-variable]',
      program_output: '42\n',
      program_error: '',
    }, 30);
    const warningDetails = extractPistonRunDetails(warningOnly, 30);
    assert.equal(warningDetails.ok, true);
    assert.equal(warningDetails.output, '42');

    const cleanedJava = stripTopLevelJavaPublic(
      '// public class FakeComment\npublic final class Solution {\n  public static class Node {}\n}'
    );
    assert.match(cleanedJava, /\/\/ public class FakeComment/);
    assert.match(cleanedJava, /\bfinal class Solution\b/);
    assert.match(cleanedJava, /\bpublic static class Node\b/);

    const pyWithDocstring = [
      'from __future__ import annotations',
      '"""',
      'def fake_helper(): pass',
      '"""',
      'def pair_sum(t):',
      '    return t[0] + t[1]',
    ].join('\n');
    assert.equal(detectPythonEntryFunctionName(pyWithDocstring), 'pair_sum');

    const pyReq = buildPistonExecutionRequest(pyWithDocstring, 'python', '(2, 3)', { isTestCase: true });
    assert.ok(pyReq.files[0].content.startsWith('from __future__ import annotations\nimport json, inspect'));
    assert.match(pyReq.files[0].content, /__is_multi = len\(__multi_arg\) > 1/);

    const zeroArgPy = buildPistonExecutionRequest('def greet(): return "hi"', 'python', '', { isTestCase: true });
    assert.match(zeroArgPy.files[0].content, /if __raw == '':\n\s+__res = __fn\(\)/);
  });

  it('safely defaults null, boolean, and empty evidence retention days to DEFAULT_RETENTION_DAYS', () => {
    assert.equal(resolveRetentionDays(null), DEFAULT_RETENTION_DAYS);
    assert.equal(resolveRetentionDays(undefined), DEFAULT_RETENTION_DAYS);
    assert.equal(resolveRetentionDays(''), DEFAULT_RETENTION_DAYS);
    assert.equal(resolveRetentionDays(false), DEFAULT_RETENTION_DAYS);
    assert.equal(resolveRetentionDays('invalid'), DEFAULT_RETENTION_DAYS);
    assert.equal(resolveRetentionDays(2), 7);
    assert.equal(resolveRetentionDays(45), 45);
  });

  it('resets absentStartTime when VisionProctor detects camera obstruction', async () => {
    const proctor = new VisionProctor();
    proctor.isRunning = true;
    proctor.absentStartTime = Date.now() - 4000;
    proctor.hasLoggedAbsent = true;
    proctor.canvas = { width: 8, height: 8 };
    const darkPixels = new Uint8ClampedArray(8 * 8 * 4).fill(5);
    proctor.ctx = {
      drawImage: () => {},
      getImageData: () => ({ data: darkPixels }),
    };
    proctor.videoTrack = { readyState: 'live', muted: false };
    proctor.videoElement = { readyState: 2 };

    await proctor._processFrame();
    assert.equal(proctor.absentStartTime, null);
    assert.equal(proctor.hasLoggedAbsent, false);
  });

  it('does not false-trigger camera_obstructed in well-lit warm/beige rooms with high contrast', async () => {
    const violations = [];
    const statuses = [];
    const proctor = new VisionProctor({
      obstructedThresholdSec: 0,
      onViolation: (type, details) => violations.push({ type, details }),
      onStatusUpdate: (s) => statuses.push(s),
    });
    const width = 160;
    const height = 120;
    const buf = new Uint8ClampedArray(width * height * 4);
    // Warm cream/beige walls + dark ceiling monitor/hoodie contrast (high lumaStdDev, high skinRatio, moderate edgeEnergy)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (y > 85 || (x > 95 && x < 140 && y < 35)) {
          // Dark jacket / monitor
          buf[i] = 28; buf[i + 1] = 26; buf[i + 2] = 25;
        } else {
          // Smooth warm cream wall matching YCbCr skin band with slight gradient
          buf[i] = 210; buf[i + 1] = 200; buf[i + 2] = 180;
        }
        buf[i + 3] = 255;
      }
    }

    const stats = proctor._analyzeFrameIntegrity(buf, width, height);
    assert.equal(stats.isObstructed, false);

    let mpCalled = false;
    proctor.isRunning = true;
    proctor.canvas = { width, height };
    proctor.ctx = {
      drawImage: () => {},
      getImageData: () => ({ data: buf }),
    };
    proctor.videoTrack = { readyState: 'live', muted: false };
    proctor.videoElement = { readyState: 2 };
    proctor.mpFaceDetector = {
      detect: () => {
        mpCalled = true;
        return { detections: [{ boundingBox: { originX: 60, originY: 38, width: 38, height: 42 } }] };
      },
      close: () => {},
    };

    await proctor._processFrame();
    assert.equal(mpCalled, true);
    assert.equal(violations.length, 0);
    assert.equal(statuses.at(-1).faceCount, 1);
    assert.equal(statuses.at(-1).isObstructed, undefined);
    assert.equal(statuses.at(-1).isFocused, true);
  });

  it('deduplicates nested/low-confidence BlazeFace boxes and requires sustained multi-face duration', async () => {
    const proctor = new VisionProctor({ multiFaceThresholdSec: 0.05 });

    // Real student face + enclosing low-confidence ghost box from BlazeFace (exact ev_azhar1 geometry)
    const dedupedGhost = proctor._deduplicateFaces([
      { x: 63, y: 63, width: 34, height: 34, score: 0.854 },
      { x: 0, y: 0, width: 98, height: 98, score: 0.508 },
      { x: 20, y: 40, width: 25, height: 25, score: 0.54 }, // hand artifact < 0.65
    ]);
    assert.equal(dedupedGhost.length, 1);
    assert.equal(dedupedGhost[0].x, 63);

    // Two distinct, high-confidence non-overlapping real faces are preserved
    const twoRealFaces = proctor._deduplicateFaces([
      { x: 60, y: 45, width: 34, height: 34, score: 0.91 },
      { x: 112, y: 38, width: 28, height: 28, score: 0.78 },
    ]);
    assert.equal(twoRealFaces.length, 2);

    // Transient 1-frame multi-face does not trigger violation immediately when threshold > 0
    const violations = [];
    const multiProctor = new VisionProctor({
      multiFaceThresholdSec: 1.6,
      onViolation: (type, details) => violations.push({ type, details }),
    });
    const width = 160;
    const height = 120;
    const buf = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const c = (((x >> 2) + (y >> 2)) % 2 === 0) ? 70 : 185;
        buf[i] = c; buf[i + 1] = c; buf[i + 2] = c; buf[i + 3] = 255;
      }
    }
    multiProctor.isRunning = true;
    multiProctor.canvas = { width, height };
    multiProctor.ctx = { drawImage: () => {}, getImageData: () => ({ data: buf }) };
    multiProctor.videoTrack = { readyState: 'live', muted: false };
    multiProctor.videoElement = { readyState: 2 };
    multiProctor.lastCentroid = { x: 0.95, y: 0.5, timestamp: Date.now() - 200 };
    multiProctor.hasInitializedSmoothing = true;
    multiProctor.mpFaceDetector = {
      detect: () => ({
        detections: [
          { boundingBox: { originX: 25, originY: 40, width: 30, height: 30 }, categories: [{ score: 0.9 }] },
          { boundingBox: { originX: 105, originY: 40, width: 30, height: 30 }, categories: [{ score: 0.85 }] },
        ],
      }),
      close: () => {},
    };

    await multiProctor._processFrame();
    assert.equal(violations.length, 0);
    assert.equal(multiProctor.lastCentroid, null);

    // Once sustained past threshold, multi-face violation fires cleanly
    multiProctor.multiFaceStartTime = Date.now() - 2000;
    await multiProctor._processFrame();
    assert.equal(violations.length, 1);
    assert.equal(violations[0].type, 'multiple_faces_detected');
  });

  it('detects centered sideways head turns and phone/hand landmark occlusions while passing frontal gaze', async () => {
    const violations = [];
    const statuses = [];
    const proctor = new VisionProctor({
      lookAwayThresholdSec: 0.05,
      onViolation: (type, details) => violations.push({ type, details }),
      onStatusUpdate: (s) => statuses.push(s),
    });

    // Frontal seated face landmarks (based on real BlazeFace output)
    const frontal = proctor._analyzeHeadPose({
      x: 70, y: 64, width: 35, height: 35, score: 0.85,
      keypoints: [
        { x: 0.509, y: 0.625 }, // rightEye
        { x: 0.601, y: 0.628 }, // leftEye
        { x: 0.556, y: 0.698 }, // nose
        { x: 0.554, y: 0.756 }, // mouth
        { x: 0.455, y: 0.644 }, // rightEar
        { x: 0.652, y: 0.649 }, // leftEar
      ],
    }, 160, 120);
    assert.equal(frontal.isFrontal, true);
    assert.equal(frontal.direction, 'center');

    // Centered head turned ~60 deg sideways (box still in center of webcam!)
    const sideways = proctor._analyzeHeadPose({
      x: 62, y: 44, width: 36, height: 36, score: 0.74,
      keypoints: [
        { x: 0.46, y: 0.49 },
        { x: 0.52, y: 0.49 },
        { x: 0.54, y: 0.56 }, // nose shifted past eye span
        { x: 0.53, y: 0.63 },
        { x: 0.39, y: 0.50 },
        { x: 0.55, y: 0.51 },
      ],
    }, 160, 120);
    assert.equal(sideways.isFrontal, false);
    assert.equal(sideways.isSevereYaw, true);

    // Partial face occluded by phone/hand (tc_phone geometry: earL crossed inside eyeL, low confidence)
    const occluded = proctor._analyzeHeadPose({
      x: 46, y: 48, width: 51, height: 51, score: 0.62,
      keypoints: [
        { x: 0.463, y: 0.498 },
        { x: 0.575, y: 0.564 },
        { x: 0.531, y: 0.627 },
        { x: 0.485, y: 0.716 },
        { x: 0.317, y: 0.494 },
        { x: 0.562, y: 0.623 },
      ],
    }, 160, 120);
    assert.equal(occluded.isFrontal, false);
    assert.equal(occluded.isOccluded, true);

    // End-to-end _processFrame with centered sideways profile triggers warning instead of Focused
    const width = 160;
    const height = 120;
    const buf = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const c = (((x >> 2) + (y >> 2)) % 2 === 0) ? 70 : 185;
        buf[i] = c; buf[i + 1] = c; buf[i + 2] = c; buf[i + 3] = 255;
      }
    }
    proctor.isRunning = true;
    proctor.canvas = { width, height };
    proctor.ctx = { drawImage: () => {}, getImageData: () => ({ data: buf }) };
    proctor.videoTrack = { readyState: 'live', muted: false };
    proctor.videoElement = { readyState: 2 };
    proctor.mpFaceDetector = {
      detect: () => ({
        detections: [{
          boundingBox: { originX: 62, originY: 44, width: 36, height: 36 },
          categories: [{ score: 0.74 }],
          keypoints: [
            { x: 0.46, y: 0.49 },
            { x: 0.52, y: 0.49 },
            { x: 0.54, y: 0.56 },
            { x: 0.53, y: 0.63 },
            { x: 0.39, y: 0.50 },
            { x: 0.55, y: 0.51 },
          ],
        }],
      }),
      close: () => {},
    };

    await proctor._processFrame();
    assert.equal(statuses.at(-1).isFocused, false);
    assert.match(statuses.at(-1).statusText, /Head Off-Center/i);

    proctor.headTurnStartTime = Date.now() - 200;
    await proctor._processFrame();
    assert.equal(violations.length, 1);
    assert.equal(violations[0].type, 'severe_head_turn_detected');
  });
});
