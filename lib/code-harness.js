/**
 * Shared multi-language Piston configuration, starter templates, test-case normalization,
 * and execution harness helpers for ExamGuard.
 */

export const PISTON_LANGUAGES = {
  javascript: { lang: 'javascript', version: '18.15.0' },
  python: { lang: 'python', version: '3.10.0' },
  java: { lang: 'java', version: '15.0.2' },
  cpp: { lang: 'cpp', version: '10.2.0' },
  c: { lang: 'c', version: '10.2.0' },
  rust: { lang: 'rust', version: '1.68.2' }
};

export const LANGUAGE_STARTER_TEMPLATES = {
  javascript: "function solution(arr) {\n  // Write your code here\n  return arr;\n}",
  python: "def solution(arr):\n    # Write your code here\n    return arr",
  java: "import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        if (sc.hasNextLine()) {\n            String line = sc.nextLine();\n            System.out.println(line);\n        }\n    }\n}",
  cpp: "#include <iostream>\n#include <string>\nusing namespace std;\n\nint main() {\n    string line;\n    if (getline(cin, line)) {\n        cout << line << endl;\n    }\n    return 0;\n}",
  c: "#include <stdio.h>\n\nint main() {\n    char buf[1024];\n    if (fgets(buf, sizeof(buf), stdin)) {\n        printf(\"%s\", buf);\n    }\n    return 0;\n}",
  rust: "use std::io::{self, Read};\n\nfn main() {\n    let mut input = String::new();\n    io::stdin().read_to_string(&mut input).unwrap();\n    print!(\"{}\", input.trim());\n}"
};

export const LANGUAGE_SAMPLE_TEST_CASES = {
  javascript: [
    { input: '[1, 2, 3]', expected_output: '[3, 2, 1]', description: 'Sample Test Case 1', hidden: false }
  ],
  python: [
    { input: '[1, 2, 3]', expected_output: '[3, 2, 1]', description: 'Sample Test Case 1', hidden: false }
  ],
  java: [
    { input: 'hello world', expected_output: 'hello world', description: 'Standard Input Case 1', hidden: false }
  ],
  cpp: [
    { input: 'hello world', expected_output: 'hello world', description: 'Standard Input Case 1', hidden: false }
  ],
  c: [
    { input: 'hello world', expected_output: 'hello world', description: 'Standard Input Case 1', hidden: false }
  ],
  rust: [
    { input: 'hello world', expected_output: 'hello world', description: 'Standard Input Case 1', hidden: false }
  ]
};

export function getNormalizedExpected(tc) {
  if (!tc || typeof tc !== 'object') return '';
  if (tc.expected_output !== undefined) return tc.expected_output;
  if (tc.expected !== undefined) return tc.expected;
  return '';
}

export function normalizeStdin(rawInput) {
  if (rawInput === undefined || rawInput === null) return '';
  return String(rawInput).replace(/\\n/g, '\n');
}

export function areOutputsEqual(actualStr, expectedRaw) {
  const actualTrim = String(actualStr ?? '').replace(/\r\n/g, '\n').trim();
  const expectedStr =
    typeof expectedRaw === 'object' && expectedRaw !== null
      ? JSON.stringify(expectedRaw)
      : String(expectedRaw ?? '').replace(/\r\n/g, '\n').trim();

  if (actualTrim === expectedStr) return true;
  try {
    const parsedActual = JSON.parse(actualTrim);
    const parsedExpected = typeof expectedRaw === 'string' ? JSON.parse(expectedRaw) : expectedRaw;
    return JSON.stringify(parsedActual) === JSON.stringify(parsedExpected);
  } catch {
    const parseLoose = (val) => {
      if (typeof val !== 'string') return val;
      const t = val.trim();
      if (!t.startsWith('[') && !t.startsWith('{')) return val;
      try {
        return JSON.parse(t.replace(/'([^'\\]*(\\.[^'\\]*)*)'/g, (_, inner) => `"${inner.replace(/"/g, '\\"')}"`));
      } catch {
        return val;
      }
    };
    const looseActual = parseLoose(actualTrim);
    const looseExpected = parseLoose(expectedRaw);
    if (typeof looseActual === 'object' || typeof looseExpected === 'object') {
      try {
        return JSON.stringify(looseActual) === JSON.stringify(looseExpected);
      } catch {}
    }
    return actualTrim.replace(/^["']|["']$/g, '') === expectedStr.replace(/^["']|["']$/g, '');
  }
}

const JS_RESERVED_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'class', 'else', 'try', 'finally', 'typeof', 'new', 'delete', 'void', 'throw', 'await', 'async', 'with', 'do'
]);

/**
 * Detects the primary entry-point function name in user JavaScript code.
 * Prioritizes standard `solution`, `main`, `solve`, then falls back to the first top-level declaration.
 */
export function detectJsEntryFunctionName(code) {
  const src = String(code || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  for (const preferred of ['solution', 'main', 'solve']) {
    const fnRe = new RegExp(`(?:^|[\\r\\n;])\\s*(?:export\\s+)?(?:async\\s+)?function\\s+${preferred}\\s*\\(`);
    const varRe = new RegExp(`(?:^|[\\r\\n;])\\s*(?:export\\s+)?(?:const|let|var)\\s+${preferred}\\s*=`);
    if (fnRe.test(src) || varRe.test(src)) return preferred;
  }

  const candidates = [];
  const fnDeclRegex = /(?:^|[\r\n;])\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;
  let match;
  while ((match = fnDeclRegex.exec(src)) !== null) {
    if (!JS_RESERVED_WORDS.has(match[1])) {
      candidates.push({ name: match[1], index: match.index });
    }
  }

  const varFnRegex = /(?:^|[\r\n;])\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:function\s*\(|\([^)]*\)\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)/g;
  while ((match = varFnRegex.exec(src)) !== null) {
    if (!JS_RESERVED_WORDS.has(match[1])) {
      candidates.push({ name: match[1], index: match.index });
    }
  }

  candidates.sort((a, b) => a.index - b.index);
  return candidates[0]?.name || null;
}

/**
 * Detects the primary entry-point function name in user Python code.
 */
export function detectPythonEntryFunctionName(code) {
  const src = String(code || '')
    .replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '')
    .replace(/#.*$/gm, '');
  const defs = [];
  const pyDefRegex = /^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm;
  let match;
  while ((match = pyDefRegex.exec(src)) !== null) {
    defs.push(match[1]);
  }
  if (defs.includes('solution')) return 'solution';
  if (defs.includes('solve')) return 'solve';
  return defs[0] || null;
}

function splitPythonFutureImports(code) {
  const lines = String(code || '').split(/\r?\n/);
  const futureLines = [];
  const bodyLines = [];
  for (const line of lines) {
    if (/^\s*from\s+__future__\s+import\s+/.test(line)) {
      futureLines.push(line.trim());
    } else {
      bodyLines.push(line);
    }
  }
  return {
    futureBlock: futureLines.length ? futureLines.join('\n') + '\n' : '',
    bodyCode: bodyLines.join('\n'),
  };
}

/**
 * Builds the source file(s) and stdin for Piston v2 test execution across supported languages.
 */
export function buildPistonExecutionRequest(code, language, rawInput = '', options = {}) {
  const lang = String(language || 'javascript').toLowerCase();
  const pistonLang = PISTON_LANGUAGES[lang] || PISTON_LANGUAGES.javascript;
  const trimmedInput = rawInput !== undefined && rawInput !== null ? String(rawInput).trim() : '';
  const isTestCase = typeof options?.isTestCase === 'boolean' ? options.isTestCase : trimmedInput !== '';

  if (lang === 'javascript') {
    const detectedJsFn = detectJsEntryFunctionName(code);
    const detectedFallbackLine =
      detectedJsFn && !['solution', 'main', 'solve'].includes(detectedJsFn) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(detectedJsFn)
        ? `\nelse if (typeof ${detectedJsFn} === 'function') __entryFn = ${detectedJsFn};`
        : '';

    const wrapped = `'use strict';
${code}

let __entryFn = null;
if (typeof solution === 'function') __entryFn = solution;
else if (typeof main === 'function') __entryFn = main;
else if (typeof solve === 'function') __entryFn = solve;${detectedFallbackLine}

let __argList = null;
const __rawFallback = ${JSON.stringify(trimmedInput)};
if (__rawFallback !== '') {
  try {
    __argList = new Function('return [' + __rawFallback + ']')();
  } catch (_) {
    __argList = null;
  }
}

let __res;
if (__entryFn) {
  if (Array.isArray(__argList) && __argList.length > 1) {
    __res = __entryFn(...__argList);
  } else if (Array.isArray(__argList) && __argList.length === 1) {
    const __singleArg = __argList[0];
    if (__entryFn.length > 1 && Array.isArray(__singleArg)) {
      __res = __entryFn(...__singleArg);
    } else {
      __res = __entryFn(__singleArg);
    }
  } else if (__rawFallback !== '') {
    __res = __entryFn(__rawFallback);
  } else {
    __res = __entryFn();
  }
} else if (typeof result !== 'undefined') {
  __res = result;
}

const __emit = (__val) => {
  if (__val !== undefined) {
    if (typeof __val === 'object' && __val !== null) {
      console.log(JSON.stringify(__val));
    } else {
      console.log(String(__val));
    }
  }
};

if (__res && (typeof __res === 'object' || typeof __res === 'function') && typeof __res.then === 'function') {
  __res.then(__emit, (err) => {
    console.error(err && err.message ? err.message : String(err));
    if (typeof process !== 'undefined') process.exit(1);
  });
} else {
  __emit(__res);
}`;
    return {
      language: pistonLang.lang,
      version: pistonLang.version,
      files: [{ name: 'main.js', content: wrapped }],
      stdin: ''
    };
  }

  if (lang === 'python') {
    const detectedPyFn = detectPythonEntryFunctionName(code);
    const usesStdin = /\binput\s*\(|sys\.stdin/.test(code);

    if (detectedPyFn && !usesStdin && isTestCase) {
      const { futureBlock, bodyCode } = splitPythonFutureImports(code);
      const wrapped = `${futureBlock}import json, inspect
${bodyCode}

__fn = ${detectedPyFn}
__raw = ${JSON.stringify(trimmedInput)}
__res = None
try:
    __params = list(inspect.signature(__fn).parameters.values())
    __req_pos = sum(1 for p in __params if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD) and p.default is inspect._empty)
    __has_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in __params)
except Exception:
    __req_pos = 1
    __has_varargs = False

if __raw == '':
    __res = __fn() if __req_pos == 0 else __fn('')
else:
    __is_multi = False
    try:
        __multi_arg = eval('(' + __raw + ',)', {'__builtins__': {}, 'true': True, 'false': False, 'null': None})
        __is_multi = len(__multi_arg) > 1
        __arg = __multi_arg[0] if len(__multi_arg) == 1 else __multi_arg
    except Exception:
        __arg = __raw
    if __is_multi or (isinstance(__arg, (tuple, list)) and (__req_pos > 1 or __has_varargs)):
        __res = __fn(*__arg)
    else:
        __res = __fn(__arg)

if isinstance(__res, bool):
    print('true' if __res else 'false')
elif isinstance(__res, (dict, list)):
    print(json.dumps(__res))
elif __res is not None:
    print(__res)`;
      return {
        language: pistonLang.lang,
        version: pistonLang.version,
        files: [{ name: 'main.py', content: wrapped }],
        stdin: ''
      };
    }

    return {
      language: pistonLang.lang,
      version: pistonLang.version,
      files: [{ name: 'main.py', content: code }],
      stdin: normalizeStdin(rawInput)
    };
  }

  if (lang === 'java') {
    const fileName = /\bpublic\s+class\s+([A-Za-z_]\w*)/.test(code)
      ? `${code.match(/\bpublic\s+class\s+([A-Za-z_]\w*)/)[1]}.java`
      : 'Main.java';
    return {
      language: pistonLang.lang,
      version: pistonLang.version,
      files: [{ name: fileName, content: code }],
      stdin: normalizeStdin(rawInput)
    };
  }

  const ext = lang === 'cpp' ? 'cpp' : lang === 'c' ? 'c' : 'rs';
  return {
    language: pistonLang.lang,
    version: pistonLang.version,
    files: [{ name: `main.${ext}`, content: code }],
    stdin: normalizeStdin(rawInput)
  };
}

/**
 * Normalizes Piston v2 run/compile telemetry without fabricating runtime or memory numbers.
 */
export function extractPistonRunDetails(data, measuredWallMs) {
  const compileCode = data?.compile?.code;
  const compileStderr = (data?.compile?.stderr || data?.compile?.output || '').trim();
  if (typeof compileCode === 'number' && compileCode !== 0) {
    return {
      ok: false,
      output: '',
      error: compileStderr || 'Compilation error',
      runtimeMs: Math.max(1, Math.round(measuredWallMs || 0)),
      memoryMb: null
    };
  }

  const runCode = data?.run?.code;
  const stdout = data?.run?.stdout ?? data?.run?.output ?? data?.output ?? '';
  const stderr = (data?.run?.stderr || '').trim();

  const rawCpu = typeof data?.run?.cpu_time === 'number' ? data.run.cpu_time : null;
  const rawWall = typeof data?.run?.wall_time === 'number' ? data.run.wall_time : null;
  const runtimeMs = rawCpu !== null
    ? Math.max(1, Math.round(rawCpu))
    : rawWall !== null
      ? Math.max(1, Math.round(rawWall))
      : Math.max(1, Math.round(measuredWallMs || 0));

  const rawMemBytes = typeof data?.run?.memory === 'number' && data.run.memory > 0 ? data.run.memory : null;
  const memoryMb = rawMemBytes !== null ? Number((rawMemBytes / (1024 * 1024)).toFixed(1)) : null;

  const hasRunError = typeof runCode === 'number' && runCode !== 0;

  return {
    ok: !hasRunError,
    output: String(stdout || '').trim(),
    error: hasRunError ? (stderr || String(stdout || '').trim() || `Exited with status ${runCode}`) : (stderr || null),
    runtimeMs,
    memoryMb
  };
}

const delayMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const WANDBOX_COMPILERS = {
  javascript: 'nodejs-20.17.0',
  python: 'cpython-3.15.2',
  java: 'openjdk-jdk-22+36',
  cpp: 'gcc-13.2.0',
  c: 'gcc-13.2.0-c',
  rust: 'rust-1.100.0',
};

export function stripTopLevelJavaPublic(code) {
  const src = String(code || '');
  let depth = 0;
  let i = 0;
  let out = '';

  while (i < src.length) {
    const ch = src[i];
    // Preserve strings and comments intact
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i + 2);
      const next = end === -1 ? src.length : end + 1;
      out += src.slice(i, next);
      i = next;
      continue;
    }

    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const next = end === -1 ? src.length : end + 2;
      out += src.slice(i, next);
      i = next;
      continue;
    }

    if (ch === '{') {
      depth++;
      out += ch;
      i++;
      continue;
    }

    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      out += ch;
      i++;
      continue;
    }

    if (depth === 0) {
      const rest = src.slice(i);
      const pubMatch = rest.match(/^public\s+((?:(?:abstract|final|sealed|non-sealed)\s+)*(?:class|interface|enum|record)\b)/);
      if (pubMatch && (i === 0 || !/[A-Za-z0-9_$]/.test(src[i - 1]))) {
        out += pubMatch[1];
        i += pubMatch[0].length;
        continue;
      }
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Translates Wandbox compile.json response payload into Piston v2 response format
 * so all downstream telemetry and comparison helpers behave uniformly.
 */
export function mapWandboxToPistonResponse(wb, elapsedMs = 0) {
  const rawCompilerError = String(wb?.compiler_error || '').trim();
  const rawCompilerMsg = String(wb?.compiler_message || '').trim();
  const stdout = String(wb?.program_output || '');
  const stderr = String(wb?.program_error || '');
  const hasStatus = wb?.status !== undefined && wb?.status !== null && wb?.status !== '';
  const parsedStatus = hasStatus && Number.isFinite(Number(wb.status)) ? Number(wb.status) : null;

  // Treat warnings in compiler_message as non-fatal when exit status is 0 and no compiler_error occurred
  const compileFailed = Boolean(rawCompilerError) || (Boolean(rawCompilerMsg) && parsedStatus !== 0 && !stdout && !stderr);
  const compileOutput = rawCompilerError || rawCompilerMsg;
  const exitCode = parsedStatus !== null ? parsedStatus : (compileFailed ? 1 : 0);

  return {
    compile: compileFailed
      ? { code: 1, stderr: compileOutput, output: compileOutput }
      : { code: 0, stderr: rawCompilerMsg, output: rawCompilerMsg },
    run: {
      code: exitCode,
      stdout,
      stderr,
      output: stdout + stderr,
      wall_time: elapsedMs,
    },
  };
}

async function executeViaWandbox(execPayload, { timeoutMs = 10000 } = {}) {
  const langKey = String(execPayload?.language || '').toLowerCase();
  const compiler = WANDBOX_COMPILERS[langKey];
  if (!compiler) {
    throw new Error(`No fallback compiler available for ${langKey || 'unknown language'}`);
  }

  let sourceCode = String(execPayload?.files?.[0]?.content || '');
  // Wandbox compiles Java inside prog.java, so top-level `public class ...` would fail filename matching
  if (langKey === 'java') {
    sourceCode = stripTopLevelJavaPublic(sourceCode);
  }

  const start = Date.now();
  const response = await fetch('https://wandbox.org/api/compile.json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      compiler,
      code: sourceCode,
      stdin: String(execPayload?.stdin || ''),
    }),
  });
  const elapsedMs = Date.now() - start;

  if (!response.ok) {
    throw new Error(`Execution service returned HTTP ${response.status}`);
  }

  const wb = await response.json();
  return {
    data: mapWandboxToPistonResponse(wb, elapsedMs),
    elapsedMs,
  };
}

/**
 * Calls configured Piston v2 execute endpoint (with 429/503 retry), automatically falling back
 * to Wandbox when public emkc.org rejects unauthenticated calls with HTTP 401/403.
 */
export async function executePistonWithRetry(execPayload, { timeoutMs = 8000 } = {}) {
  const customUrl = typeof process !== 'undefined' ? process.env?.PISTON_API_URL : undefined;
  const apiKey = typeof process !== 'undefined' ? process.env?.PISTON_API_KEY : undefined;
  const endpoint = customUrl || 'https://emkc.org/api/v2/piston/execute';

  // Skip dead public anonymous emkc.org round-trip when neither custom Piston URL nor key is set
  if (!customUrl && !apiKey) {
    return executeViaWandbox(execPayload, { timeoutMs: Math.max(timeoutMs, 10000) });
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const attempt = async () => {
    const start = Date.now();
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(execPayload),
    });
    return { response, elapsedMs: Date.now() - start };
  };

  try {
    let { response, elapsedMs } = await attempt();
    if (response.status === 429 || response.status === 503) {
      await delayMs(350);
      ({ response, elapsedMs } = await attempt());
    }

    if (response.status === 401 || response.status === 403 || !response.ok) {
      try {
        return await executeViaWandbox(execPayload, { timeoutMs: Math.max(timeoutMs, 10000) });
      } catch {
        throw new Error(`Execution service returned HTTP ${response.status}`);
      }
    }

    const data = await response.json();
    return { data, elapsedMs };
  } catch (err) {
    if (String(err?.message || '').startsWith('Execution service returned HTTP')) {
      throw err;
    }
    return executeViaWandbox(execPayload, { timeoutMs: Math.max(timeoutMs, 10000) });
  }
}

/**
 * Evaluates multiple test cases sequentially with mild pacing to respect Piston's 5 req/sec limit.
 */
export async function runPistonTestCasesPaced(testCases, buildPayloadFn, { spacingMs = 210 } = {}) {
  const results = [];
  for (let i = 0; i < testCases.length; i++) {
    if (i > 0 && spacingMs > 0) {
      await delayMs(spacingMs);
    }
    const tc = testCases[i];
    const execPayload = buildPayloadFn(tc, i);
    const { data, elapsedMs } = await executePistonWithRetry(execPayload);
    results.push({ tc, index: i, data, elapsedMs });
  }
  return results;
}
