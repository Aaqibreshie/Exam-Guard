import vm from 'node:vm';
import {
  areOutputsEqual,
  detectJsEntryFunctionName,
  getNormalizedExpected,
} from './code-harness.js';

/**
 * Safely converts single-quoted JS-style literals to JSON syntax outside existing double quotes.
 */
function convertSingleQuotesToJson(raw) {
  let out = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      if (inSingle && ch === "'") {
        out += "'";
      } else if (inDouble || inSingle) {
        out += '\\' + ch;
      } else {
        out += ch;
      }
      escaped = false;
      continue;
    }

    if (ch === '\\' && (inDouble || inSingle)) {
      escaped = true;
      continue;
    }

    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      out += '"';
      continue;
    }

    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      out += '"';
      continue;
    }

    if (inSingle && ch === '"') {
      out += '\\"';
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Safely parses test-case input argument strings into a positional JS argument array
 * without calling eval or new Function on untrusted test data.
 */
export function parseJsTestInputArgs(rawInput) {
  const trimmed = rawInput !== undefined && rawInput !== null ? String(rawInput).trim() : '';
  if (!trimmed) return [];

  try {
    const parsed = JSON.parse(`[${trimmed}]`);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Try converting JS single-quoted string/array literals
  }

  try {
    const normalized = convertSingleQuotesToJson(trimmed);
    const parsed = JSON.parse(`[${normalized}]`);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Fallback to passing the raw string directly
  }

  return [trimmed];
}

function formatJsValue(val) {
  if (val === undefined) return 'undefined';
  if (val === null) return 'null';
  if (typeof val === 'object') {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  return String(val);
}

function buildSandbox(logs) {
  const safeConsole = {
    log: (...args) => logs.push(args.map(formatJsValue).join(' ')),
    warn: (...args) => logs.push('[WARN] ' + args.map(formatJsValue).join(' ')),
    error: (...args) => logs.push('[ERROR] ' + args.map(formatJsValue).join(' ')),
    info: (...args) => logs.push(args.map(formatJsValue).join(' ')),
  };

  return vm.createContext(
    {
      console: safeConsole,
      JSON,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      Set,
      Map,
      RegExp,
      Date,
      Infinity,
      NaN,
      undefined,
      parseInt,
      parseFloat,
      isNaN,
      isFinite,
      encodeURIComponent,
      decodeURIComponent,
      Error,
      TypeError,
      RangeError,
      SyntaxError,
    },
    {
      codeGeneration: {
        strings: false,
        wasm: false,
      },
    }
  );
}

/**
 * Executes JavaScript code locally inside an isolated Node VM sandbox with timeout protection.
 */
export async function executeJavaScriptInVm(code, testCases = [], { timeoutMs = 2500 } = {}) {
  const source = String(code || '');
  const safeTests = Array.isArray(testCases) ? testCases : [];
  const detectedFnName = detectJsEntryFunctionName(source);

  const resolveMaybePromise = async (val) => {
    if (val && (typeof val === 'object' || typeof val === 'function') && typeof val.then === 'function') {
      return Promise.race([
        val,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`Async execution timed out (${timeoutMs}ms)`)), timeoutMs)
        ),
      ]);
    }
    return val;
  };

  if (safeTests.length === 0) {
    const logs = [];
    const start = performance.now();
    try {
      const context = buildSandbox(logs);
      const rawVal = vm.runInContext(`'use strict';\n${source}`, context, { timeout: timeoutMs });
      const val = await resolveMaybePromise(rawVal);
      const runtimeMs = Math.max(1, Math.round(performance.now() - start));
      const stdoutParts = [...logs];
      if (val !== undefined) stdoutParts.push(formatJsValue(val));
      return {
        output: stdoutParts.join('\n').trim(),
        error: null,
        passed: 1,
        total: 1,
        failed_tests: [],
        results: [],
        runtime_ms: runtimeMs,
        memory_mb: null,
      };
    } catch (err) {
      const runtimeMs = Math.max(1, Math.round(performance.now() - start));
      return {
        output: logs.join('\n').trim(),
        error: err.message || 'JavaScript execution failed',
        passed: 0,
        total: 1,
        failed_tests: [],
        results: [],
        runtime_ms: runtimeMs,
        memory_mb: null,
      };
    }
  }

  const runResults = [];
  const failed_tests = [];
  let passed = 0;
  let totalRuntimeMs = 0;

  const fallbackCheck =
    detectedFnName && !['solution', 'main', 'solve'].includes(detectedFnName) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(detectedFnName)
      ? `\nelse if (typeof ${detectedFnName} === 'function') __entryFn = ${detectedFnName};`
      : '';

  for (let i = 0; i < safeTests.length; i++) {
    const tc = safeTests[i];
    if (!tc || typeof tc !== 'object') continue;
    const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
    const expectedRaw = getNormalizedExpected(tc);
    const expectedStr =
      typeof expectedRaw === 'object' && expectedRaw !== null
        ? JSON.stringify(expectedRaw)
        : String(expectedRaw ?? '').trim();

    const args = parseJsTestInputArgs(rawInput);
    const logs = [];
    const context = buildSandbox(logs);
    context.__egArgs = args;

    const wrapped = `'use strict';
${source}

let __entryFn = null;
if (typeof solution === 'function') __entryFn = solution;
else if (typeof main === 'function') __entryFn = main;
else if (typeof solve === 'function') __entryFn = solve;${fallbackCheck}

let __res;
if (__entryFn) {
  if (__egArgs.length > 1) {
    __res = __entryFn(...__egArgs);
  } else if (__egArgs.length === 1) {
    const __singleArg = __egArgs[0];
    if (__entryFn.length > 1 && Array.isArray(__singleArg)) {
      __res = __entryFn(...__singleArg);
    } else {
      __res = __entryFn(__singleArg);
    }
  } else {
    __res = __entryFn();
  }
} else if (typeof result !== 'undefined') {
  __res = result;
}
__res;`;

    const start = performance.now();
    let actualVal;
    let errMsg = null;

    try {
      const rawRes = vm.runInContext(wrapped, context, { timeout: timeoutMs });
      actualVal = await resolveMaybePromise(rawRes);
    } catch (err) {
      errMsg = err.message || 'Runtime error during test execution';
    }

    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    totalRuntimeMs += elapsedMs;

    const actualStr = errMsg ? null : (actualVal === undefined ? logs.join('\n').trim() : formatJsValue(actualVal));
    const isPass = !errMsg && areOutputsEqual(actualStr ?? '', expectedRaw);

    if (isPass) {
      passed++;
    } else {
      failed_tests.push({
        input: rawInput,
        expected_output: expectedStr,
        actual_output: errMsg ? `Error: ${errMsg}` : (actualStr ?? ''),
      });
    }

    runResults.push({
      index: i + 1,
      description: tc.description || `Test Case #${i + 1}`,
      input: rawInput,
      expected: expectedStr,
      actual: actualStr,
      passed: isPass,
      error: errMsg,
      logs,
      timeMs: elapsedMs,
      memoryMb: null,
      hidden: Boolean(tc.hidden),
    });
  }

  return {
    passed,
    total: safeTests.length,
    failed_tests,
    results: runResults,
    runtime_ms: Math.round(totalRuntimeMs),
    memory_mb: null,
  };
}
