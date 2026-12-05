/**
 * Deterministic PRNG & Fisher-Yates helpers for exam question & MCQ option shuffling.
 * Seeding by submission_id guarantees two adjacent students get distinct orders while
 * a refreshing student preserves the exact same order across reloads.
 */

function fnv1aHash(str) {
  let hash = 2166136261;
  const text = String(str || '');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createMulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(items, seedString) {
  if (!Array.isArray(items) || items.length <= 1) {
    return Array.isArray(items) ? [...items] : [];
  }
  const copy = [...items];
  const rand = createMulberry32(fnv1aHash(seedString));
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function applyDeterministicExamShuffle(
  questions = [],
  { submissionId, shuffleQuestions = false, shuffleOptions = false } = {}
) {
  if (!Array.isArray(questions) || questions.length === 0 || !submissionId) {
    return questions;
  }
  if (!shuffleQuestions && !shuffleOptions) {
    return questions;
  }

  let result = questions.map((q) => {
    if (!shuffleOptions || q?.question_type !== 'mcq') {
      return q;
    }
    let opts = q.options;
    if (typeof opts === 'string') {
      try {
        opts = JSON.parse(opts);
      } catch {
        return q;
      }
    }
    if (!Array.isArray(opts) || opts.length <= 1) {
      return q;
    }
    return {
      ...q,
      options: seededShuffle(opts, `${submissionId}:options:${q.id}`),
    };
  });

  if (shuffleQuestions && result.length > 1) {
    result = seededShuffle(result, `${submissionId}:questions`);
  }

  return result;
}
