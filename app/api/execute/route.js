import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  areOutputsEqual,
  buildPistonExecutionRequest,
  extractPistonRunDetails,
  getNormalizedExpected,
  PISTON_LANGUAGES
} from '@/lib/code-harness';

export async function POST(req) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { language, code, test_cases } = await req.json();

    if (!language || !code) {
      return NextResponse.json({ error: 'Language and code are required' }, { status: 400 });
    }

    const langKey = String(language).toLowerCase();
    if (!PISTON_LANGUAGES[langKey]) {
      return NextResponse.json({ error: `Language ${language} is not supported yet.` }, { status: 400 });
    }

    // If no test cases, run code once and return measured Piston runtime/memory
    if (!test_cases || test_cases.length === 0) {
      const execPayload = buildPistonExecutionRequest(code, langKey, '');
      const start = Date.now();
      const response = await fetch('https://emkc.org/api/v2/piston/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(execPayload)
      });

      const elapsedMs = Date.now() - start;
      if (!response.ok) {
        return NextResponse.json({ error: `Execution service error (HTTP ${response.status})` }, { status: 502 });
      }

      const data = await response.json();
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

    // Execute all test cases in parallel with unified language harnesses
    const runResults = await Promise.all(
      test_cases.map(async (tc, i) => {
        const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
        const expectedRaw = getNormalizedExpected(tc);
        const expectedStr =
          typeof expectedRaw === 'object' && expectedRaw !== null
            ? JSON.stringify(expectedRaw)
            : String(expectedRaw ?? '').trim();

        const execPayload = buildPistonExecutionRequest(code, langKey, rawInput);
        const start = Date.now();
        const response = await fetch('https://emkc.org/api/v2/piston/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(execPayload)
        });
        const elapsedMs = Date.now() - start;

        if (!response.ok) {
          throw new Error(`Execution service returned HTTP ${response.status}`);
        }

        const data = await response.json();
        const details = extractPistonRunDetails(data, elapsedMs);
        const isPass = details.ok && areOutputsEqual(details.output, expectedRaw);

        return {
          index: i + 1,
          description: tc.description || `Test Case #${i + 1}`,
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
      })
    );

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
