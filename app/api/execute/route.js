import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  areOutputsEqual,
  buildPistonExecutionRequest,
  executePistonWithRetry,
  extractPistonRunDetails,
  getNormalizedExpected,
  PISTON_LANGUAGES,
  runPistonTestCasesPaced
} from '@/lib/code-harness';
import { executeJavaScriptInVm } from '@/lib/js-vm-runner';

export async function POST(req) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    let body;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400 });
    }
    const { language, code, test_cases } = body;

    if (typeof language !== 'string' || typeof code !== 'string' || !language.trim() || !code.trim()) {
      return NextResponse.json({ error: 'Valid string language and code are required' }, { status: 400 });
    }

    const langKey = String(language).toLowerCase();
    if (!PISTON_LANGUAGES[langKey]) {
      return NextResponse.json({ error: `Language ${language} is not supported yet.` }, { status: 400 });
    }

    if (test_cases !== undefined && test_cases !== null && !Array.isArray(test_cases)) {
      return NextResponse.json({ error: 'test_cases must be an array' }, { status: 400 });
    }

    if (Array.isArray(test_cases) && test_cases.length > 25) {
      return NextResponse.json({ error: 'Maximum 25 test cases allowed per execution request' }, { status: 400 });
    }

    if (Array.isArray(test_cases) && test_cases.some((tc) => !tc || typeof tc !== 'object' || Array.isArray(tc))) {
      return NextResponse.json({ error: 'Each test case must be an object' }, { status: 400 });
    }

    // Execute JavaScript locally in an isolated Node VM (instant, zero external API dependency)
    if (langKey === 'javascript') {
      const vmResult = await executeJavaScriptInVm(code, test_cases || []);
      return NextResponse.json(vmResult);
    }

    // If no test cases, run code once and return measured Piston runtime/memory
    if (!test_cases || test_cases.length === 0) {
      const execPayload = buildPistonExecutionRequest(code, langKey, '', { isTestCase: false });
      const { data, elapsedMs } = await executePistonWithRetry(execPayload);
      const details = extractPistonRunDetails(data, elapsedMs);

      return NextResponse.json({
        output: details.output,
        error: details.ok ? null : details.error,
        passed: details.ok ? 1 : 0,
        total: 1,
        runtime_ms: details.runtimeMs,
        memory_mb: details.memoryMb
      });
    }

    // Execute test cases with pacing + retry to avoid Piston 429 rate limiting
    const pacedRuns = await runPistonTestCasesPaced(
      test_cases,
      (tc) => {
        const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
        return buildPistonExecutionRequest(code, langKey, rawInput, { isTestCase: true });
      }
    );

    const runResults = pacedRuns.map(({ tc, index, data, elapsedMs }) => {
      const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
      const expectedRaw = getNormalizedExpected(tc);
      const expectedStr =
        typeof expectedRaw === 'object' && expectedRaw !== null
          ? JSON.stringify(expectedRaw)
          : String(expectedRaw ?? '').trim();

      const details = extractPistonRunDetails(data, elapsedMs);
      const isPass = details.ok && areOutputsEqual(details.output, expectedRaw);

      return {
        index: index + 1,
        description: tc.description || `Test Case #${index + 1}`,
        input: rawInput,
        expected: expectedStr,
        actual: details.ok ? details.output : null,
        passed: isPass,
        error: details.ok ? null : details.error,
        logs: [],
        timeMs: details.runtimeMs,
        memoryMb: details.memoryMb,
        hidden: Boolean(tc.hidden)
      };
    });

    let passed = 0;
    let totalRuntimeMs = 0;
    let maxMemoryMb = null;
    const failed_tests = [];

    for (const r of runResults) {
      totalRuntimeMs += r.timeMs || 0;
      if (typeof r.memoryMb === 'number') {
        maxMemoryMb = maxMemoryMb === null ? r.memoryMb : Math.max(maxMemoryMb, r.memoryMb);
      }
      if (r.passed) {
        passed++;
      } else {
        failed_tests.push({
          input: r.input,
          expected_output: r.expected,
          actual_output: r.error ? `Error: ${r.error}` : (r.actual ?? '')
        });
      }
    }

    return NextResponse.json({
      passed,
      total: test_cases.length,
      failed_tests,
      results: runResults,
      runtime_ms: Math.round(totalRuntimeMs),
      memory_mb: maxMemoryMb
    });
  } catch (error) {
    console.error('Execution Error:', error);
    return NextResponse.json({ error: error.message || 'Failed to execute code securely.' }, { status: 500 });
  }
}
