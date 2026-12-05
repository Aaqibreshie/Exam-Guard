/**
 * Persists a batch of student/graded answers for a submission using a single-query
 * `.upsert(..., { onConflict: 'submission_id,question_id' })` when the DB constraint exists,
 * falling back cleanly to split insert/update if migrating an older schema.
 */
export async function saveAnswerBatch(adminSupabase, submissionId, rows, updateFields = ['student_answer']) {
  if (!rows || rows.length === 0) return;

  const canDirectUpsert = Array.isArray(updateFields) && updateFields.includes('student_answer');
  if (canDirectUpsert) {
    const { error: upsertErr } = await adminSupabase
      .from('answers')
      .upsert(rows, { onConflict: 'submission_id,question_id' });

    if (!upsertErr) return;

    // Fallback only if live DB does not yet have UNIQUE (submission_id, question_id)
    if (upsertErr.code !== '42P10') {
      throw upsertErr;
    }
  }

  const { data: existingAnswers, error: lookupErr } = await adminSupabase
    .from('answers')
    .select('id, question_id')
    .eq('submission_id', submissionId);

  if (lookupErr) throw lookupErr;

  const existingMap = new Map();
  (existingAnswers || []).forEach(ans => existingMap.set(ans.question_id, ans.id));

  const toUpdate = [];
  const toInsert = [];

  for (const row of rows) {
    const existingId = existingMap.get(row.question_id);
    if (existingId) {
      const updatePayload = {};
      for (const field of updateFields) {
        if (row[field] !== undefined) {
          updatePayload[field] = row[field];
        }
      }
      toUpdate.push({ id: existingId, data: updatePayload });
    } else {
      toInsert.push(row);
    }
  }

  const promises = [];
  if (toInsert.length > 0) {
    promises.push(adminSupabase.from('answers').insert(toInsert));
  }
  for (const item of toUpdate) {
    promises.push(adminSupabase.from('answers').update(item.data).eq('id', item.id));
  }

  const results = await Promise.all(promises);
  const dbFailure = results.find(r => r && r.error);
  if (dbFailure?.error) {
    throw dbFailure.error;
  }
}
