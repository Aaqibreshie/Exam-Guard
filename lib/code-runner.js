/**
 * ExamGuard Sandboxed In-Browser Code Execution Engine
 * Safe client-side JavaScript execution using Web Workers to prevent infinite loops from freezing the UI.
 */

const workerScript = `
  // Helper to safely format values to readable strings
  function formatOutput(val) {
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

  // Deep equality check between actual and expected
  function areEqual(actual, expected) {
    if (actual === expected) return true;
    const strActual = formatOutput(actual).trim();
    const strExpected = formatOutput(expected).trim();
    if (strActual === strExpected) return true;
    try {
      const parsedActual = typeof actual === 'string' ? JSON.parse(actual) : actual;
      const parsedExpected = typeof expected === 'string' ? JSON.parse(expected) : expected;
      return JSON.stringify(parsedActual) === JSON.stringify(parsedExpected);
    } catch {
      const tryLooseJson = (val) => {
        if (typeof val !== 'string') return val;
        const t = val.trim();
        if (!t.startsWith('[') && !t.startsWith('{')) return val;
        try {
          return JSON.parse(t.replace(/'([^'\\\\]*(\\\\.[^'\\\\]*)*)'/g, function(_, inner) {
            return '"' + inner.replace(/"/g, '\\\\"') + '"';
          }));
        } catch {
          return val;
        }
      };
      const looseA = tryLooseJson(actual);
      const looseB = tryLooseJson(expected);
      if (typeof looseA === 'object' || typeof looseB === 'object') {
        try {
          return JSON.stringify(looseA) === JSON.stringify(looseB);
        } catch {}
      }
      return strActual.replace(/^["']|["']$/g, '') === strExpected.replace(/^["']|["']$/g, '');
    }
  }

  self.onmessage = async function(e) {
    const { id, type, code, testCases } = e.data;
    
    if (type === 'EXECUTE') {
      const logs = [];
      const customConsole = {
        log: (...args) => logs.push(args.map(formatOutput).join(' ')),
        warn: (...args) => logs.push('[WARN] ' + args.map(formatOutput).join(' ')),
        error: (...args) => logs.push('[ERROR] ' + args.map(formatOutput).join(' ')),
        info: (...args) => logs.push(args.map(formatOutput).join(' '))
      };

      try {
        const runnerFn = new Function('console', "'use strict';\\n" + code);
        const result = runnerFn(customConsole);
        self.postMessage({ id, success: true, result: formatOutput(result), logs });
      } catch (err) {
        self.postMessage({ id, success: false, error: err.message || 'Execution error', logs });
      }
    } 
    else if (type === 'RUN_TESTS') {
      const cleanSrc = String(code || '').replace(/\\/\\*[\\s\\S]*?\\*\\//g, '').replace(/\\/\\/.*$/gm, '');
      let detectedFnName = null;
      const reserved = new Set(['if','for','while','switch','catch','return','function','class','else','try','finally','typeof','new','delete','void','throw','await','async','with','do']);
      const declMatch = /(?:^|[\\r\\n;])\\s*(?:async\\s+)?function\\s+([A-Za-z_$][A-Za-z0-9_$]*)\\s*\\(/.exec(cleanSrc);
      const varMatch = /(?:^|[\\r\\n;])\\s*(?:const|let|var)\\s+([A-Za-z_$][A-Za-z0-9_$]*)\\s*=\\s*(?:async\\s*)?(?:function\\s*\\(|\\([^)]*\\)\\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\\s*=>)/.exec(cleanSrc);
      const cand = [];
      if (declMatch && !reserved.has(declMatch[1])) cand.push({ name: declMatch[1], index: declMatch.index });
      if (varMatch && !reserved.has(varMatch[1])) cand.push({ name: varMatch[1], index: varMatch.index });
      cand.sort((a, b) => a.index - b.index);
      if (cand[0]) detectedFnName = cand[0].name;

      const results = [];
      let passedCount = 0;

      for (let i = 0; i < testCases.length; i++) {
        const tc = testCases[i];
        const rawInput = tc.input !== undefined ? String(tc.input).trim() : '';
        const rawExpected = tc.expected_output !== undefined ? tc.expected_output : (tc.expected !== undefined ? tc.expected : '');
        const description = tc.description || \`Test Case #\${i + 1}\`;
        const logs = [];

        const customConsole = {
          log: (...args) => logs.push(args.map(formatOutput).join(' ')),
          warn: (...args) => logs.push('[WARN] ' + args.map(formatOutput).join(' ')),
          error: (...args) => logs.push('[ERROR] ' + args.map(formatOutput).join(' ')),
          info: (...args) => logs.push(args.map(formatOutput).join(' '))
        };

        const startTime = performance.now();
        let actualOutput = null;
        let error = null;
        let passed = false;

        try {
          const fallbackBinding =
            detectedFnName && !['solution', 'main', 'solve'].includes(detectedFnName) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(detectedFnName)
              ? \`else if (typeof \${detectedFnName} === 'function') __entryFn = \${detectedFnName};\`
              : '';

          // Construct wrapped evaluation (supports both sync and async JS functions)
          const testWrapper = \`
            'use strict';
            return (async function() {
              \${code}
              
              let __entryFn = null;
              if (typeof solution === 'function') __entryFn = solution;
              else if (typeof main === 'function') __entryFn = main;
              else if (typeof solve === 'function') __entryFn = solve;
              \${fallbackBinding}

              let __argList = null;
              const __rawFallback = \${JSON.stringify(rawInput)};
              if (__rawFallback !== '') {
                try {
                  __argList = new Function('return [' + __rawFallback + ']')();
                } catch (_) {
                  __argList = null;
                }
              }

              if (__entryFn) {
                const fnArity = __entryFn.length;
                if (Array.isArray(__argList) && __argList.length > 1) {
                  return await __entryFn(...__argList);
                } else if (Array.isArray(__argList) && __argList.length === 1) {
                  const __singleArg = __argList[0];
                  if (fnArity > 1 && Array.isArray(__singleArg)) {
                    return await __entryFn(...__singleArg);
                  }
                  return await __entryFn(__singleArg);
                } else if (__rawFallback !== '') {
                  return await __entryFn(__rawFallback);
                } else {
                  return await __entryFn();
                }
              }
              
              return typeof result !== 'undefined' ? result : undefined;
            })();
          \`;

          const runnerFn = new Function('console', testWrapper);
          const res = await runnerFn(customConsole);
          actualOutput = res === undefined ? logs.join('\\n').trim() : res;
          passed = areEqual(actualOutput, rawExpected);
        } catch (err) {
          error = err.message || 'Runtime error during test execution';
          passed = false;
        }

        const timeMs = Math.round(performance.now() - startTime);
        if (passed) passedCount++;

        results.push({
          index: i + 1,
          description,
          input: rawInput,
          expected: formatOutput(rawExpected),
          actual: error ? null : formatOutput(actualOutput),
          passed,
          error,
          logs,
          timeMs,
          hidden: Boolean(tc.hidden)
        });
      }

      self.postMessage({ id, success: true, results, passedCount });
    }
  };
`;

function runInWorker(type, payload, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    // Determine if we're in a browser environment
    if (typeof window === 'undefined') {
      reject(new Error('Web Workers are not available in this environment.'));
      return;
    }

    const blob = new Blob([workerScript], { type: 'application/javascript' });
    const workerUrl = URL.createObjectURL(blob);
    const worker = new Worker(workerUrl);
    
    const id = Date.now().toString() + Math.random().toString();
    const startTime = performance.now();

    const timeout = setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(workerUrl);
      reject(new Error(`Execution timed out (${timeoutMs}ms limit exceeded). Check for infinite loops.`));
    }, timeoutMs);

    worker.onmessage = (e) => {
      if (e.data.id === id) {
        clearTimeout(timeout);
        worker.terminate();
        URL.revokeObjectURL(workerUrl);
        
        const executionTimeMs = Math.round(performance.now() - startTime);
        resolve({ ...e.data, executionTimeMs });
      }
    };

    worker.onerror = (err) => {
      clearTimeout(timeout);
      worker.terminate();
      URL.revokeObjectURL(workerUrl);
      const executionTimeMs = Math.round(performance.now() - startTime);
      reject(new Error(err.message || 'Worker execution error'));
    };

    worker.postMessage({ id, type, ...payload });
  });
}

/**
 * Execute standalone code snippet and capture console logs
 */
export async function executeCode(code, timeoutMs = 3000) {
  try {
    const res = await runInWorker('EXECUTE', { code }, timeoutMs);
    return res;
  } catch (err) {
    return {
      success: false,
      error: err.message || 'Execution error',
      logs: [],
      executionTimeMs: timeoutMs
    };
  }
}

/**
 * Run test cases against user code
 * @param {string} code - The student's code
 * @param {Array} testCases - Array of { input, expected_output, description, hidden }
 */

export async function runTestCases(code, testCases = [], language = 'javascript') {
  const safeTests = Array.isArray(testCases) ? testCases : [];

  // Use fast local Web Worker for JavaScript
  if (language === 'javascript') {
    if (safeTests.length === 0) {
      try {
        const raw = await runInWorker('EXECUTE', { code }, 3000);
        return {
          totalTests: 1,
          passedTests: raw.success ? 1 : 0,
          failedTests: raw.success ? 0 : 1,
          passPercentage: raw.success ? 100 : 0,
          results: [],
          rawExecution: raw,
        };
      } catch (err) {
        return {
          totalTests: 1,
          passedTests: 0,
          failedTests: 1,
          passPercentage: 0,
          results: [],
          rawExecution: {
            success: false,
            result: null,
            error: err.message || 'Execution timed out or failed',
            logs: [],
          },
        };
      }
    }

    try {
      const result = await runInWorker('RUN_TESTS', { code, testCases: safeTests }, 3000);
      const passedCount = result.passedCount || 0;
      const passPercentage = safeTests.length > 0 ? Math.round((passedCount / safeTests.length) * 100) : 100;
      
      return {
        totalTests: safeTests.length,
        passedTests: passedCount,
        failedTests: safeTests.length - passedCount,
        passPercentage,
        results: result.results || []
      };
    } catch (err) {
      return {
        totalTests: safeTests.length,
        passedTests: 0,
        failedTests: safeTests.length,
        passPercentage: 0,
        results: safeTests.map((tc, i) => {
          const expectedVal = tc.expected_output !== undefined ? tc.expected_output : (tc.expected !== undefined ? tc.expected : '');
          return {
            index: i + 1,
            description: tc.description || `Test Case #${i + 1}`,
            input: tc.input !== undefined ? String(tc.input) : '',
            expected: typeof expectedVal === 'object' ? JSON.stringify(expectedVal) : String(expectedVal),
            actual: null,
            passed: false,
            error: err.message || 'Execution error',
            logs: [],
            timeMs: 3000,
            hidden: Boolean(tc.hidden)
          };
        })
      };
    }
  }

  // Use unified Piston API endpoint for Python, Java, C++, C, Rust in a single batch call
  try {
    const response = await fetch('/api/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language, code, test_cases: safeTests })
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'API Execution Error');
    }

    const passedCount = data.passed || 0;
    const totalTests = data.total ?? safeTests.length;
    const passPercentage = totalTests > 0 ? Math.round((passedCount / totalTests) * 100) : 100;

    return {
      totalTests,
      passedTests: passedCount,
      failedTests: totalTests - passedCount,
      passPercentage,
      runtimeMs: data.runtime_ms ?? null,
      memoryMb: data.memory_mb ?? null,
      results: Array.isArray(data.results) ? data.results : [],
      rawExecution: safeTests.length === 0
        ? {
            success: passedCount === 1,
            result: data.output,
            error: data.error || null,
            logs: data.output ? [data.output] : []
          }
        : null
    };
  } catch (err) {
    console.error('Remote execution error:', err);
    if (safeTests.length === 0) {
      return {
        totalTests: 1,
        passedTests: 0,
        failedTests: 1,
        passPercentage: 0,
        results: [],
        rawExecution: {
          success: false,
          result: null,
          error: err.message || 'Server execution failed',
          logs: [],
        },
      };
    }
    return {
      totalTests: safeTests.length,
      passedTests: 0,
      failedTests: safeTests.length,
      passPercentage: 0,
      results: safeTests.map((tc, i) => {
        const expectedVal = tc.expected_output !== undefined ? tc.expected_output : (tc.expected !== undefined ? tc.expected : '');
        return {
          index: i + 1,
          description: tc.description || `Test Case #${i + 1}`,
          input: tc.input !== undefined ? String(tc.input) : '',
          expected: typeof expectedVal === 'object' ? JSON.stringify(expectedVal) : String(expectedVal),
          actual: null,
          passed: false,
          error: err.message || 'Server execution failed',
          logs: [],
          timeMs: 0,
          hidden: Boolean(tc.hidden)
        };
      })
    };
  }
}
