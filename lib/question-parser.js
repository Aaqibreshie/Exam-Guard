/**
 * Question Parser for ExamGuard
 * Supports: JSON, CSV, and Natural Text / AI-Generated quiz formats
 */

/**
 * Strip BOM / Markdown code fences and safely repair common non-strict JSON paste artifacts
 * (trailing commas, smart quotes, raw newlines inside string literals) before parsing.
 */
function stripCodeFences(raw) {
  let text = String(raw || '').replace(/^\uFEFF/, '').trim();
  const fenceMatch = text.match(/^```(?:json|javascript|js)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }
  return text;
}

function sanitizeJsonText(raw) {
  // Repair unescaped control chars inside strings, single-quoted wrappers where safe,
  // and trailing commas outside string literals.
  let out = '';
  let inString = false;
  let escapeNext = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escapeNext) {
      out += ch;
      escapeNext = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        out += ch;
        escapeNext = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = true;
    } else if (ch === '\u201C' || ch === '\u201D') {
      out += '"';
      inString = true;
    } else if (ch === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      if (i < raw.length) out += '\n';
    } else if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 1;
    } else if (i === 0 || raw[i - 1] === '\n') {
      const nextNl = raw.indexOf('\n', i);
      const lineSlice = (nextNl === -1 ? raw.slice(i) : raw.slice(i, nextNl)).trim();
      if (/^(?:Use code with caution\.?|Copy code)$/i.test(lineSlice)) {
        i = nextNl === -1 ? raw.length - 1 : nextNl;
        continue;
      }
      out += ch;
    } else {
      out += ch;
    }
  }

  // Remove trailing commas before closing brackets/braces outside strings
  let finalOut = '';
  inString = false;
  escapeNext = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (escapeNext) {
      finalOut += ch;
      escapeNext = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') escapeNext = true;
      else if (ch === '"') inString = false;
      finalOut += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      finalOut += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === ']' || out[j] === '}') {
        continue;
      }
    }
    finalOut += ch;
  }

  return finalOut;
}

function parseJsonWithRepair(content) {
  const cleaned = stripCodeFences(content);
  try {
    return JSON.parse(cleaned);
  } catch (strictErr) {
    try {
      const repaired = sanitizeJsonText(cleaned);
      return JSON.parse(repaired);
    } catch {
      throw strictErr;
    }
  }
}

function extractSolutionField(item) {
  const typedCandidates = [
    ['solutionJS', 'javascript'],
    ['solution_js', 'javascript'],
    ['solutionJavaScript', 'javascript'],
    ['solution_javascript', 'javascript'],
    ['solutionPython', 'python'],
    ['solutionPy', 'python'],
    ['solution_python', 'python'],
    ['solution_py', 'python'],
    ['solutionJava', 'java'],
    ['solution_java', 'java'],
    ['solutionCpp', 'cpp'],
    ['solution_cpp', 'cpp'],
    ['solutionC', 'c'],
    ['solution_c', 'c'],
    ['solutionRust', 'rust'],
    ['solution_rust', 'rust'],
  ];

  for (const [key, lang] of typedCandidates) {
    if (item[key] !== undefined && item[key] !== null && String(item[key]).trim() !== '') {
      return { code: String(item[key]).trim(), language: lang };
    }
  }

  const genericKeys = [
    'solution',
    'solution_code',
    'solutionCode',
    'reference_solution',
    'referenceSolution',
    'model_answer',
    'modelAnswer',
  ];
  for (const key of genericKeys) {
    if (item[key] !== undefined && item[key] !== null && String(item[key]).trim() !== '') {
      return { code: String(item[key]).trim(), language: null };
    }
  }

  return { code: null, language: null };
}

function deriveStarterStub(solutionCode, language) {
  if (!solutionCode) return null;
  const code = String(solutionCode);
  if (language === 'python' || /\bdef\s+[A-Za-z_]\w*\s*\(/.test(code)) {
    const pyMatch = code.match(/\bdef\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->[^:]+)?:/);
    if (pyMatch) {
      return `def ${pyMatch[1]}(${pyMatch[2]}):\n    # Write your solution here\n    pass\n`;
    }
  }
  const fnMatch = code.match(/\b(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)/);
  if (fnMatch) {
    return `function ${fnMatch[1]}(${fnMatch[2]}) {\n  // Write your solution here\n}\n`;
  }
  const classMatch = code.match(/\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\{/);
  if (classMatch) {
    return `class ${classMatch[1]} {\n  // Write your implementation here\n}\n`;
  }
  const arrowMatch = code.match(/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>/);
  if (arrowMatch) {
    return `function ${arrowMatch[1]}(${arrowMatch[2]}) {\n  // Write your solution here\n}\n`;
  }
  return null;
}

export function parseJSON(content) {
  try {
    const data = parseJsonWithRepair(content);
    let list = [];
    
    // Auto-extract arrays of questions from arbitrary JSON formats
    if (Array.isArray(data)) {
      list = data;
    } else if (typeof data === 'object' && data !== null) {
      // If it has 'questions', use that
      if (Array.isArray(data.questions)) {
        list = data.questions;
      } else {
        // Otherwise, extract ANY arrays found in the root object (like data.mcqs, data.coding_problems)
        for (const key in data) {
          if (Array.isArray(data[key])) {
            list = list.concat(data[key]);
          }
        }
        // If no arrays found, just treat the object itself as a single question
        if (list.length === 0) list = [data];
      }
    }
    
    return list.map((item, index) => {
      if (!item || typeof item !== 'object') return null;

      const titleStr = typeof item.title === 'string' ? item.title.trim() : '';
      const bodyRaw = item.question || item.question_text || item.text || item.problem || item.prompt || item.description || '';
      const bodyStr = typeof bodyRaw === 'string' ? bodyRaw.trim() : '';
      let qText = bodyStr || titleStr;
      if (titleStr && bodyStr && !bodyStr.toLowerCase().startsWith(titleStr.toLowerCase())) {
        qText = `${titleStr}\n\n${bodyStr}`;
      }

      const extractedSolution = extractSolutionField(item);
      const explicitStarter = item.starter_code || item.starterCode || item.options?.starter_code || null;
      const explicitTests = item.test_cases || item.testCases || item.options?.test_cases || null;

      let qType = String(item.type || item.question_type || (item.options && !item.options.language ? 'mcq' : 'short_answer')).toLowerCase();
      
      let parsedOptions = null;
      let correct =
        item.correct_answer !== undefined && item.correct_answer !== null && item.correct_answer !== ''
          ? item.correct_answer
          : (item.answer !== undefined && item.answer !== null && item.answer !== ''
            ? item.answer
            : (item.correctAnswer !== undefined && item.correctAnswer !== null && item.correctAnswer !== ''
              ? item.correctAnswer
              : (item.correct !== undefined && item.correct !== null && item.correct !== ''
                ? item.correct
                : (extractedSolution.code || ''))));

      const isCodingObj =
        qType === 'coding' ||
        qType === 'project' ||
        Boolean(
          item.language ||
          explicitStarter ||
          explicitTests ||
          item.problem ||
          extractedSolution.code ||
          item.leetcodeNumber !== undefined ||
          item.timeComplexity ||
          item.spaceComplexity ||
          item.options?.is_coding ||
          item.options?.language ||
          item.options?.starter_code
        );

      const resolvedLanguage =
        item.language ||
        item.options?.language ||
        extractedSolution.language ||
        (isCodingObj && /\bdef\s+[A-Za-z_]\w*\s*\(/.test(String(explicitStarter || extractedSolution.code || '')) ? 'python' : null) ||
        (isCodingObj ? 'javascript' : null);

      if (isCodingObj) {
        qType = qType === 'project' ? 'project' : 'coding';
        parsedOptions = resolvedLanguage ? { language: String(resolvedLanguage).toLowerCase() } : null;
      } else if (Array.isArray(item.options)) {
        parsedOptions = item.options.map(String);
      } else if (item.options && typeof item.options === 'object') {
        // e.g. {"A": "Option 1", "B": "Option 2"}
        parsedOptions = Object.values(item.options).map(String);
        
        // If the correct answer is a key like "A", "B", map it to the value
        if (typeof correct === 'string' && item.options[correct] !== undefined) {
          correct = item.options[correct];
        }
      }

      // If correct answer is an index (0, 1, 2...)
      if (Array.isArray(parsedOptions) && typeof correct === 'number' && parsedOptions[correct] !== undefined) {
        correct = parsedOptions[correct];
      }

      const rawSubject = item.subject || item.category || item.topic || item.tag || null;
      const starterCode = explicitStarter || (isCodingObj ? deriveStarterStub(extractedSolution.code, resolvedLanguage) : null);

      return {
        question_text: String(qText || '').trim(),
        question_type: ['mcq', 'short_answer', 'project', 'coding'].includes(qType) ? qType : (Array.isArray(parsedOptions) ? 'mcq' : 'short_answer'),
        options: parsedOptions,
        correct_answer: correct !== '' && correct !== null && correct !== undefined ? String(correct).trim() : null,
        subject: rawSubject ? String(rawSubject).trim() : null,
        points: parseInt(item.points || item.marks, 10) || (isCodingObj ? 5 : 1),
        order_index: index,
        starter_code: starterCode,
        test_cases: Array.isArray(explicitTests) ? explicitTests : null
      };
    }).filter(q => q && q.question_text && q.question_text.length > 0);
  } catch (err) {
    throw new Error(`Invalid JSON format: ${err.message}`);
  }
}

export function parseCSV(content) {
  const lines = content.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length === 0) return [];

  // Parse CSV row cleanly (handles quoted fields, escaped quotes, consecutive commas, and trailing empty cells)
  const parseRow = (row) => {
    const result = [];
    let current = '';
    let inQuotes = false;

    for (let idx = 0; idx < row.length; idx++) {
      const ch = row[idx];
      if (ch === '"') {
        if (inQuotes && row[idx + 1] === '"') {
          current += '"';
          idx++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = parseRow(lines[0]).map(h => h.toLowerCase().replace(/[\s_]+/g, ''));
  const hasHeaders = headers.includes('question') || headers.includes('questiontext') || headers.includes('prompt');
  
  const findCol = (...aliases) => {
    for (const alias of aliases) {
      const idx = headers.indexOf(alias);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const colQuestion = findCol('question', 'questiontext', 'prompt');
  const colType = findCol('type', 'questiontype');
  const colOptA = findCol('optiona');
  const colOptB = findCol('optionb');
  const colOptC = findCol('optionc');
  const colOptD = findCol('optiond');
  const colAnswer = findCol('correctanswer', 'answer', 'correct');
  const colPoints = findCol('points', 'marks', 'score');

  const startIndex = hasHeaders ? 1 : 0;
  const questions = [];

  for (let i = startIndex; i < lines.length; i++) {
    const cells = parseRow(lines[i]);
    if (cells.length < 2) continue;

    if (hasHeaders) {
      const qText = (colQuestion !== -1 ? cells[colQuestion] : cells[0]) || '';
      const rawType = (colType !== -1 ? cells[colType] : '') || '';
      const optA = colOptA !== -1 ? (cells[colOptA] || '') : '';
      const optB = colOptB !== -1 ? (cells[colOptB] || '') : '';
      const optC = colOptC !== -1 ? (cells[colOptC] || '') : '';
      const optD = colOptD !== -1 ? (cells[colOptD] || '') : '';
      const options = [optA, optB, optC, optD].filter(Boolean);
      const correct = colAnswer !== -1 ? (cells[colAnswer] || '') : (options[0] || '');
      const points = (colPoints !== -1 ? parseInt(cells[colPoints], 10) : NaN) || 1;
      const inferredType = rawType ? rawType.toLowerCase() : (options.length > 1 ? 'mcq' : 'short_answer');

      questions.push({
        question_text: qText,
        question_type: ['mcq', 'short_answer', 'project', 'coding'].includes(inferredType)
          ? inferredType
          : (options.length > 1 ? 'mcq' : 'short_answer'),
        options: options.length > 1 ? options : null,
        correct_answer: correct,
        points,
        order_index: questions.length
      });
    } else {
      // Default CSV format: Question, Option A, Option B, Option C, Option D, Correct Answer, Points
      const qText = cells[0];
      if (!qText) continue;

      if (cells.length >= 6) {
        const options = [cells[1], cells[2], cells[3], cells[4]].filter(Boolean);
        const correct = cells[5] || options[0];
        const points = parseInt(cells[6]) || 1;

        questions.push({
          question_text: qText,
          question_type: 'mcq',
          options,
          correct_answer: correct,
          points,
          order_index: questions.length
        });
      } else {
        // Short Answer format: Question, Correct Answer, Points
        const correct = cells[1] || '';
        const points = parseInt(cells[2]) || 1;

        questions.push({
          question_text: qText,
          question_type: 'short_answer',
          options: null,
          correct_answer: correct,
          points,
          order_index: questions.length
        });
      }
    }
  }

  return questions.filter(q => q.question_text?.length > 0);
}

export function parsePlainText(content) {
  const blocks = content.split(/\n\s*\n/).map(b => b.trim()).filter(Boolean);
  const questions = [];

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    let qText = '';
    const options = [];
    let correct_answer = null;
    let points = 1;
    let type = 'short_answer';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Match Answer line (e.g. Answer: B or Correct: MongoDB)
      const ansMatch = line.match(/^(?:Answer|Correct|Key|Correct Answer):\s*(.+)$/i);
      if (ansMatch) {
        correct_answer = ansMatch[1].trim();
        continue;
      }

      // Match Points line (e.g. Points: 2 or Marks: 5)
      const ptsMatch = line.match(/^(?:Points|Marks|Score):\s*(\d+)$/i);
      if (ptsMatch) {
        points = parseInt(ptsMatch[1]) || 1;
        continue;
      }

      // Only treat numbered lines as options AFTER question text has started; always allow lettered options (A) / [A])
      const letterOptMatch = line.match(/^(?:[A-Da-d][\.\)\:\]\-]|\[[A-Da-d]\])\s*(.+)$/);
      const numOptMatch = qText ? line.match(/^[1-9][\.\)\:\]\-]\s*(.+)$/) : null;
      const optMatch = letterOptMatch || numOptMatch;
      if (optMatch) {
        options.push(optMatch[1].trim());
        type = 'mcq';
        continue;
      }

      // Question line (e.g. 1. What is... or just text)
      if (!qText) {
        qText = line.replace(/^\d+[\.\)\:\-]\s*/, '').trim();
      } else {
        qText += ' ' + line;
      }
    }

    if (options.length > 1) {
      type = 'mcq';
      // If correct answer is a letter like 'A' or 'B'
      if (correct_answer && /^[A-Da-d]$/.test(correct_answer)) {
        const charCode = correct_answer.toUpperCase().charCodeAt(0) - 65;
        if (options[charCode]) {
          correct_answer = options[charCode];
        }
      }
    }

    if (qText) {
      questions.push({
        question_text: qText,
        question_type: type,
        options: options.length > 1 ? options : null,
        correct_answer: correct_answer || (options.length > 0 ? options[0] : ''),
        points,
        order_index: questions.length
      });
    }
  }

  return questions;
}

/**
 * Auto-detect and parse format (JSON, CSV, or Text)
 */
export function autoDetectAndParse(content) {
  const trimmed = stripCodeFences(content);
  if (!trimmed) return [];

  // If the user clearly pasted JSON, never silently degrade into a 1-row plain-text blob on syntax errors
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return parseJSON(trimmed);
  }

  // Try CSV if commas and header keywords exist
  const firstLine = trimmed.split('\n')[0] || '';
  if (firstLine.includes(',') && (firstLine.includes('question') || firstLine.split(',').length >= 3)) {
    try {
      const csvRes = parseCSV(trimmed);
      if (csvRes.length > 0) return csvRes;
    } catch {
      // Fallback to text
    }
  }

  // Parse as structured plain text
  return parsePlainText(trimmed);
}
