import { Worker } from 'node:worker_threads';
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

const WORKER_SCRIPT = `'use strict';
const { parentPort } = require('node:worker_threads');
const vm = require('node:vm');

function createIsolatedVm(logs, argsJson) {
  const ctx = vm.createContext({}, {
    codeGeneration: { strings: false, wasm: false },
  });

  ctx.__egHostEmit = (level, text) => {
    if (logs.length >= 500) return;
    const s = String(text ?? '');
    if (level === 'warn') logs.push('[WARN] ' + s);
    else if (level === 'error') logs.push('[ERROR] ' + s);
    else logs.push(s);
  };

  if (argsJson !== undefined) {
    ctx.__egHostArgsJson = String(argsJson);
  }

  const helpers = vm.runInContext(\`'use strict';
(function() {
  const emit = globalThis.__egHostEmit;
  delete globalThis.__egHostEmit;
  const _JSONParse = JSON.parse;
  const _JSONStringify = JSON.stringify;
  const _String = String;
  const _ArrayIsArray = Array.isArray;
  let _argsJson = null;
  if (typeof globalThis.__egHostArgsJson === 'string') {
    _argsJson = globalThis.__egHostArgsJson;
    delete globalThis.__egHostArgsJson;
  }

  const formatVal = (val) => {
    if (val === undefined) return 'undefined';
    if (val === null) return 'null';
    if (typeof val === 'object') {
      try { return _JSONStringify(val); } catch { return _String(val); }
    }
    return _String(val);
  };

  const formatArgs = (args) => {
    const out = [];
    for (let i = 0; i < args.length; i++) out.push(formatVal(args[i]));
    return out.join(' ');
  };

  globalThis.console = Object.freeze({
    log: (...a) => { try { emit('log', formatArgs(a)); } catch {} },
    warn: (...a) => { try { emit('warn', formatArgs(a)); } catch {} },
    error: (...a) => { try { emit('error', formatArgs(a)); } catch {} },
    info: (...a) => { try { emit('log', formatArgs(a)); } catch {} },
  });

  if (_argsJson !== null) {
    Object.defineProperty(globalThis, '__egTakeArgs', {
      value: () => {
        if (_argsJson === null) return [];
        const parsed = _JSONParse(_argsJson);
        _argsJson = null;
        return _ArrayIsArray(parsed) ? parsed : [];
      },
      enumerable: false,
      writable: false,
      configurable: true,
    });
  }

  return {
    formatResult: (val) => (val === undefined ? null : formatVal(val)),
  };
})();\`, ctx, { timeout: 500 });

  return { ctx, formatResult: helpers.formatResult };
}

parentPort.on('message', async (job) => {
  const { runId, mode, source, fallbackCheck, argsJson, timeoutMs } = job;
  const logs = [];
  const start = performance.now();

  try {
    const { ctx, formatResult } = createIsolatedVm(logs, mode === 'test' ? argsJson : undefined);

    const script = mode === 'raw'
      ? \`'use strict';\\n\${source}\`
      : \`'use strict';
\${source}

let __entryFn = null;
if (typeof solution === 'function') __entryFn = solution;
else if (typeof main === 'function') __entryFn = main;
else if (typeof solve === 'function') __entryFn = solve;\${fallbackCheck}

const __egArgs = typeof globalThis.__egTakeArgs === 'function' ? globalThis.__egTakeArgs() : [];
try { delete globalThis.__egTakeArgs; } catch {}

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
__res;\`;

    const rawVal = vm.runInContext(script, ctx, { timeout: timeoutMs });
    let resolvedVal = rawVal;
    if (
      rawVal &&
      (typeof rawVal === 'object' || typeof rawVal === 'function') &&
      typeof rawVal.then === 'function'
    ) {
      resolvedVal = await Promise.race([
        rawVal,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(\`Execution timed out (\${timeoutMs}ms)\`)), timeoutMs)
        ),
      ]);
    }

    const formatted = formatResult(resolvedVal);
    const runtimeMs = Math.max(1, Math.round(performance.now() - start));
    parentPort.postMessage({
      runId,
      ok: true,
      hasValue: formatted !== null,
      formattedValue: formatted,
      logs,
      runtimeMs,
    });
  } catch (err) {
    const runtimeMs = Math.max(1, Math.round(performance.now() - start));
    parentPort.postMessage({
      runId,
      ok: false,
      error: err && err.message ? String(err.message) : 'JavaScript execution failed',
      logs,
      runtimeMs,
    });
  }
});
`;

class VmWorkerPool {
  constructor() {
    this.worker = null;
  }

  runJob(job, timeoutMs) {
    return new Promise((resolve) => {
      if (!this.worker) {
        this.worker = new Worker(WORKER_SCRIPT, {
          eval: true,
          resourceLimits: { maxOldGenerationSizeMb: 64 },
        });
      }

      const activeWorker = this.worker;
      let settled = false;

      const cleanup = () => {
        activeWorker.off('message', onMessage);
        activeWorker.off('error', onError);
        activeWorker.off('exit', onExit);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        if (this.worker === activeWorker) this.worker = null;
        activeWorker.terminate().catch(() => {});
        resolve({
          ok: false,
          error: `Script execution timed out after ${timeoutMs}ms`,
          logs: [],
          runtimeMs: timeoutMs,
        });
      }, timeoutMs + 120);

      const onMessage = (msg) => {
        if (!msg || msg.runId !== job.runId || settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(msg);
      };

      const onError = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        if (this.worker === activeWorker) this.worker = null;
        activeWorker.terminate().catch(() => {});
        resolve({
          ok: false,
          error: err && err.message ? String(err.message) : 'Sandbox worker error',
          logs: [],
          runtimeMs: timeoutMs,
        });
      };

      const onExit = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        if (this.worker === activeWorker) this.worker = null;
        resolve({
          ok: false,
          error: code === 0 ? 'Sandbox terminated' : `Sandbox terminated cleanly after resource limit or timeout (code ${code})`,
          logs: [],
          runtimeMs: timeoutMs,
        });
      };

      activeWorker.on('message', onMessage);
      activeWorker.on('error', onError);
      activeWorker.on('exit', onExit);
      activeWorker.postMessage(job);
    });
  }

  dispose() {
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      w.terminate().catch(() => {});
    }
  }
}

/**
 * Executes JavaScript code locally inside an isolated Worker + Node VM sandbox
 * with strict timeout termination (protects against prototype-chain RCE and async loops).
 */
export async function executeJavaScriptInVm(code, testCases = [], { timeoutMs = 2500 } = {}) {
  const source = String(code || '');
  const safeTests = Array.isArray(testCases) ? testCases : [];
  const detectedFnName = detectJsEntryFunctionName(source);
  const clampedTimeout = Math.max(20, Math.min(Number(timeoutMs) || 2500, 15000));
  const pool = new VmWorkerPool();

  try {
    if (safeTests.length === 0) {
      const res = await pool.runJob(
        {
          runId: 1,
          mode: 'raw',
          source,
          fallbackCheck: '',
          timeoutMs: clampedTimeout,
        },
        clampedTimeout
      );

      if (!res.ok) {
        return {
          output: (res.logs || []).join('\n').trim(),
          error: res.error || 'JavaScript execution failed',
          passed: 0,
          total: 1,
          failed_tests: [],
          results: [],
          runtime_ms: res.runtimeMs || clampedTimeout,
          memory_mb: null,
        };
      }

      const stdoutParts = [...(res.logs || [])];
      if (res.hasValue && res.formattedValue !== null) {
        stdoutParts.push(res.formattedValue);
      }

      return {
        output: stdoutParts.join('\n').trim(),
        error: null,
        passed: 1,
        total: 1,
        failed_tests: [],
        results: [],
        runtime_ms: res.runtimeMs || 1,
        memory_mb: null,
      };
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
      const argsJson = JSON.stringify(args);

      const res = await pool.runJob(
        {
          runId: i + 1,
          mode: 'test',
          source,
          fallbackCheck,
          argsJson,
          timeoutMs: clampedTimeout,
        },
        clampedTimeout
      );

      totalRuntimeMs += res.runtimeMs || 1;
      const logs = Array.isArray(res.logs) ? res.logs : [];
      const errMsg = res.ok ? null : (res.error || 'Runtime error during test execution');
      const actualStr = errMsg
        ? null
        : (!res.hasValue || res.formattedValue === null ? logs.join('\n').trim() : res.formattedValue);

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
        timeMs: res.runtimeMs || 1,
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
  } finally {
    pool.dispose();
  }
}
