import {
  EVIDENCE_BUCKET,
  VISUAL_EVIDENCE_EVENTS,
  MAX_EVIDENCE_PER_SUBMISSION,
  EVIDENCE_MIN_INTERVAL_MS,
  MAX_EVIDENCE_BYTES,
  DEFAULT_RETENTION_DAYS,
} from './evidence-constants.js';

export {
  EVIDENCE_BUCKET,
  VISUAL_EVIDENCE_EVENTS,
  MAX_EVIDENCE_PER_SUBMISSION,
  EVIDENCE_MIN_INTERVAL_MS,
  MAX_EVIDENCE_BYTES,
  DEFAULT_RETENTION_DAYS,
};

const AUTO_PURGE_INTERVAL_MS = 12 * 60 * 60 * 1000;

let bucketReadyUntil = 0;
let lastAutoPurgeAt = 0;

export function resolveRetentionDays(rawDays) {
  if (
    rawDays === null ||
    rawDays === undefined ||
    typeof rawDays === 'boolean' ||
    String(rawDays).trim() === ''
  ) {
    return DEFAULT_RETENTION_DAYS;
  }
  const parsed = Number(rawDays);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_RETENTION_DAYS;
  }
  return Math.max(7, Math.min(3650, Math.floor(parsed)));
}

export function isMissingColumnError(error, columnName = 'evidence_url') {
  if (!error) return false;
  const code = String(error.code || '');
  const message = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    (message.includes(columnName) &&
      (message.includes('does not exist') ||
        message.includes('schema cache') ||
        message.includes('Could not find')))
  );
}

export function isValidEvidenceStoragePath(storagePath) {
  if (typeof storagePath !== 'string') return false;
  if (!storagePath || storagePath.startsWith('/') || storagePath.includes('..')) {
    return false;
  }
  return /^[a-zA-Z0-9-]{8,64}\/[a-zA-Z0-9-]{8,64}\.jpg$/.test(storagePath);
}

export function parseEvidenceJpegDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') {
    return { valid: false, buffer: null, error: 'Missing JPEG data URL' };
  }
  const match = dataUrl.trim().match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return { valid: false, buffer: null, error: 'Only base64 JPEG snapshots are accepted' };
  }

  const base64Body = match[1].replace(/\s+/g, '');
  if (!base64Body) {
    return { valid: false, buffer: null, error: 'Empty image payload' };
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length < 32 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return { valid: false, buffer: null, error: 'Invalid JPEG binary header' };
  }
  if (buffer.length > MAX_EVIDENCE_BYTES) {
    return { valid: false, buffer: null, error: 'Snapshot exceeds 50 KB size limit' };
  }

  return { valid: true, buffer, error: null };
}

export async function ensureEvidenceBucket(adminSupabase) {
  if (!adminSupabase?.storage) return false;
  const now = Date.now();
  if (now < bucketReadyUntil) return true;

  try {
    const { data, error } = await adminSupabase.storage.getBucket(EVIDENCE_BUCKET);
    if (data && !error) {
      bucketReadyUntil = now + 10 * 60 * 1000;
      return true;
    }

    const { error: createError } = await adminSupabase.storage.createBucket(EVIDENCE_BUCKET, {
      public: false,
      fileSizeLimit: 65536,
      allowedMimeTypes: ['image/jpeg'],
    });

    if (!createError || /already exists|duplicate/i.test(createError.message || '')) {
      bucketReadyUntil = now + 10 * 60 * 1000;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function deleteSubmissionEvidence(adminSupabase, submissionId) {
  if (!adminSupabase?.storage || typeof submissionId !== 'string') {
    return { deletedCount: 0 };
  }
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(submissionId)) {
    return { deletedCount: 0 };
  }

  try {
    const { data: files, error: listError } = await adminSupabase.storage
      .from(EVIDENCE_BUCKET)
      .list(submissionId, { limit: 100 });

    if (listError || !Array.isArray(files) || files.length === 0) {
      return { deletedCount: 0 };
    }

    const paths = files
      .map((file) => `${submissionId}/${file?.name || ''}`)
      .filter((storagePath) => isValidEvidenceStoragePath(storagePath));

    if (paths.length === 0) {
      return { deletedCount: 0 };
    }

    const { error: removeError } = await adminSupabase.storage
      .from(EVIDENCE_BUCKET)
      .remove(paths);

    if (removeError) {
      return { deletedCount: 0, error: removeError.message };
    }
    return { deletedCount: paths.length };
  } catch (err) {
    return { deletedCount: 0, error: err?.message || 'Storage cleanup error' };
  }
}

export async function purgeExpiredEvidence({
  adminSupabase,
  examId = null,
  examIds = null,
  olderThanDays = DEFAULT_RETENTION_DAYS,
  limit = 50,
} = {}) {
  if (!adminSupabase) {
    return { purgedCount: 0, skipped: 0, error: 'Missing Supabase admin client' };
  }

  const safeDays = Math.max(1, Number(olderThanDays) || DEFAULT_RETENTION_DAYS);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const cutoffIso = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();

  try {
    let scopedSubmissionIds = null;
    const targetExamIds = Array.isArray(examIds)
      ? examIds.filter(Boolean)
      : examId
        ? [examId]
        : null;

    if (targetExamIds) {
      if (targetExamIds.length === 0) {
        return { purgedCount: 0, skipped: 0 };
      }
      const { data: subs, error: subErr } = await adminSupabase
        .from('submissions')
        .select('id')
        .in('exam_id', targetExamIds);

      if (subErr) {
        return { purgedCount: 0, skipped: 0, error: subErr.message };
      }
      scopedSubmissionIds = (subs || []).map((s) => s.id).filter(Boolean);
      if (scopedSubmissionIds.length === 0) {
        return { purgedCount: 0, skipped: 0 };
      }
    }

    let rows = [];
    if (scopedSubmissionIds) {
      for (let i = 0; i < scopedSubmissionIds.length && rows.length < safeLimit; i += 80) {
        const subBatch = scopedSubmissionIds.slice(i, i + 80);
        const remaining = safeLimit - rows.length;
        const { data: batchRows, error: queryErr } = await adminSupabase
          .from('cheat_logs')
          .select('id, evidence_url')
          .in('submission_id', subBatch)
          .not('evidence_url', 'is', null)
          .lt('created_at', cutoffIso)
          .order('created_at', { ascending: true })
          .limit(remaining);

        if (queryErr) {
          if (isMissingColumnError(queryErr)) {
            return { purgedCount: 0, skipped: 0, schemaMissing: true };
          }
          return { purgedCount: 0, skipped: 0, error: queryErr.message };
        }
        if (Array.isArray(batchRows) && batchRows.length > 0) {
          rows.push(...batchRows);
        }
      }
    } else {
      const { data: expiredLogs, error: queryErr } = await adminSupabase
        .from('cheat_logs')
        .select('id, evidence_url')
        .not('evidence_url', 'is', null)
        .lt('created_at', cutoffIso)
        .order('created_at', { ascending: true })
        .limit(safeLimit);

      if (queryErr) {
        if (isMissingColumnError(queryErr)) {
          return { purgedCount: 0, skipped: 0, schemaMissing: true };
        }
        return { purgedCount: 0, skipped: 0, error: queryErr.message };
      }
      rows = Array.isArray(expiredLogs) ? expiredLogs : [];
    }
    if (rows.length === 0) {
      return { purgedCount: 0, skipped: 0 };
    }

    const validRows = rows.filter((row) => isValidEvidenceStoragePath(row.evidence_url));
    const skipped = rows.length - validRows.length;

    if (validRows.length === 0) {
      return { purgedCount: 0, skipped };
    }

    const storagePaths = validRows.map((row) => row.evidence_url);
    const logIds = validRows.map((row) => row.id);

    if (adminSupabase.storage) {
      const { error: removeErr } = await adminSupabase.storage
        .from(EVIDENCE_BUCKET)
        .remove(storagePaths);

      if (removeErr && !/bucket not found|not found/i.test(removeErr.message || '')) {
        return { purgedCount: 0, skipped: rows.length, error: removeErr.message };
      }
    }

    // Clear ONLY evidence_url while preserving cheat_logs text, submissions, answers, and exams intact.
    const { error: updateErr } = await adminSupabase
      .from('cheat_logs')
      .update({ evidence_url: null })
      .in('id', logIds);

    if (updateErr) {
      if (isMissingColumnError(updateErr)) {
        return { purgedCount: 0, skipped: rows.length, schemaMissing: true };
      }
      return { purgedCount: 0, skipped: rows.length, error: updateErr.message };
    }

    return { purgedCount: validRows.length, skipped };
  } catch (err) {
    return { purgedCount: 0, skipped: 0, error: err?.message || 'Unexpected purge failure' };
  }
}

export async function maybeAutoPurgeExpiredEvidence(adminSupabase) {
  const now = Date.now();
  if (now - lastAutoPurgeAt < AUTO_PURGE_INTERVAL_MS) {
    return null;
  }
  lastAutoPurgeAt = now;
  try {
    return await purgeExpiredEvidence({
      adminSupabase,
      olderThanDays: DEFAULT_RETENTION_DAYS,
      limit: 50,
    });
  } catch {
    return null;
  }
}
