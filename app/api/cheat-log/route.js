import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient, getUserRole, isAdminRole, isInstructorRole, parseJsonObject } from '@/lib/server-auth';
import {
  EVIDENCE_BUCKET,
  VISUAL_EVIDENCE_EVENTS,
  MAX_EVIDENCE_PER_SUBMISSION,
  ensureEvidenceBucket,
  isMissingColumnError,
  isValidEvidenceStoragePath,
  maybeAutoPurgeExpiredEvidence,
  parseEvidenceJpegDataUrl,
} from '@/lib/evidence-storage';

const SEVERE_EVENTS = new Set([
  'tab_switch',
  'window_blur',
  'copy_paste',
  'ai_paste_detected',
  'llm_burst_detected',
  'dual_monitor_detected',
  'fullscreen_exit',
  'multiple_faces_detected',
  'student_absent',
  'severe_head_turn_detected',
  'repeated_offscreen_glance',
  'sudden_movement_detected',
  'sidecar_disconnected',
  'camera_permission_denied',
  'camera_obstructed'
]);

export async function POST(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { body, error: bodyError } = await parseJsonObject(request);
    if (bodyError) {
      return NextResponse.json({ error: bodyError }, { status: 400 });
    }
    const adminSupabase = getAdminClient();
    const { submission_id, event_type, details, increment_warning, evidence_image } = body;

    if (!submission_id || !event_type) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const { data: submission } = await adminSupabase
      .from('submissions')
      .select('student_id, warning_count, status')
      .eq('id', submission_id)
      .single();

    if (!submission || submission.student_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (submission.status !== 'in_progress') {
      return NextResponse.json({ success: true, warning_count: submission.warning_count || 0 });
    }

    let evidencePath = null;
    if (
      evidence_image &&
      VISUAL_EVIDENCE_EVENTS.has(event_type) &&
      /^[a-zA-Z0-9-]{8,64}$/.test(String(submission_id))
    ) {
      const parsed = parseEvidenceJpegDataUrl(evidence_image);
      if (parsed.valid) {
        try {
          const { data: existingEvidence, error: countErr } = await adminSupabase
            .from('cheat_logs')
            .select('id, created_at')
            .eq('submission_id', submission_id)
            .not('evidence_url', 'is', null)
            .order('created_at', { ascending: false })
            .limit(MAX_EVIDENCE_PER_SUBMISSION);

          if (!countErr && Array.isArray(existingEvidence) && existingEvidence.length < MAX_EVIDENCE_PER_SUBMISSION) {
            const latestCreatedAt = existingEvidence[0]?.created_at
              ? new Date(existingEvidence[0].created_at).getTime()
              : 0;
            const withinRateWindow = latestCreatedAt > 0 && Date.now() - latestCreatedAt < 20000;

            if (!withinRateWindow && (await ensureEvidenceBucket(adminSupabase))) {
              const candidatePath = `${submission_id}/${randomUUID()}.jpg`;
              const { error: uploadErr } = await adminSupabase.storage
                .from(EVIDENCE_BUCKET)
                .upload(candidatePath, parsed.buffer, {
                  contentType: 'image/jpeg',
                  upsert: false,
                });

              if (!uploadErr) {
                evidencePath = candidatePath;
              }
            }
          }
        } catch {
          // Never block text cheat logging if evidence storage or schema column is unavailable.
          evidencePath = null;
        }
      }
    }

    const insertPayload = { submission_id, event_type, details };
    if (evidencePath) {
      insertPayload.evidence_url = evidencePath;
    }

    let { error: logError } = await adminSupabase
      .from('cheat_logs')
      .insert(insertPayload);

    if (logError && evidencePath && isMissingColumnError(logError)) {
      await adminSupabase.storage?.from(EVIDENCE_BUCKET).remove([evidencePath]).catch(() => {});
      evidencePath = null;
      ({ error: logError } = await adminSupabase
        .from('cheat_logs')
        .insert({ submission_id, event_type, details }));
    }

    if (logError) {
      if (evidencePath) {
        await adminSupabase.storage?.from(EVIDENCE_BUCKET).remove([evidencePath]).catch(() => {});
      }
      throw logError;
    }

    if (evidencePath) {
      await maybeAutoPurgeExpiredEvidence(adminSupabase);
    }

    const shouldIncrement = SEVERE_EVENTS.has(event_type) ? true : Boolean(increment_warning);

    let rawWarningCount = submission.warning_count;
    let newWarningCount = rawWarningCount || 0;
    if (shouldIncrement) {
      let currentCount = newWarningCount;
      let casSucceeded = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        const nextVal = currentCount + 1;
        let casQuery = adminSupabase
          .from('submissions')
          .update({ warning_count: nextVal })
          .eq('id', submission_id)
          .eq('status', 'in_progress');

        casQuery = (rawWarningCount === null || rawWarningCount === undefined)
          ? casQuery.is('warning_count', null)
          : casQuery.eq('warning_count', rawWarningCount);

        const { data: casUpdated, error: casErr } = await casQuery
          .select('warning_count')
          .maybeSingle();

        if (!casErr && casUpdated) {
          newWarningCount = casUpdated.warning_count;
          casSucceeded = true;
          break;
        }

        const { data: latestSub } = await adminSupabase
          .from('submissions')
          .select('warning_count, status')
          .eq('id', submission_id)
          .single();

        if (!latestSub) break;
        rawWarningCount = latestSub.warning_count;
        currentCount = rawWarningCount || 0;
        newWarningCount = currentCount;
        if (latestSub.status !== 'in_progress') {
          casSucceeded = true;
          break;
        }
      }
      if (!casSucceeded) {
        return NextResponse.json(
          { error: 'Concurrent warning update conflict; please retry.' },
          { status: 409 }
        );
      }
    }

    return NextResponse.json({ success: true, warning_count: newWarningCount });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function GET(request) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const adminSupabase = getAdminClient();
    const role = await getUserRole(adminSupabase, user);

    if (!isInstructorRole(role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const submission_id = searchParams.get('submission_id');

    if (!submission_id) return NextResponse.json({ error: 'submission_id required' }, { status: 400 });

    const { data: subRow } = await adminSupabase
      .from('submissions')
      .select('exam_id')
      .eq('id', submission_id)
      .single();

    if (!subRow) {
      return NextResponse.json({ error: 'Submission not found' }, { status: 404 });
    }

    if (!isAdminRole(role)) {
      const { data: examRow } = await adminSupabase
        .from('exams')
        .select('created_by')
        .eq('id', subRow.exam_id)
        .single();

      if (!examRow || examRow.created_by !== user.id) {
        return NextResponse.json({ error: 'Forbidden: You do not own this exam' }, { status: 403 });
      }
    }

    const { data: logs, error } = await adminSupabase
      .from('cheat_logs')
      .select('*')
      .eq('submission_id', submission_id)
      .order('created_at', { ascending: false });

    if (error) throw error;

    const evidencePaths = [...new Set(
      (logs || [])
        .map((log) => log.evidence_url)
        .filter((storagePath) => isValidEvidenceStoragePath(storagePath))
    )];

    const signedUrlMap = new Map();
    if (evidencePaths.length > 0 && adminSupabase.storage) {
      try {
        const { data: signedItems } = await adminSupabase.storage
          .from(EVIDENCE_BUCKET)
          .createSignedUrls(evidencePaths, 900);

        for (const item of signedItems || []) {
          if (item?.path && item?.signedUrl) {
            signedUrlMap.set(item.path, item.signedUrl);
          }
        }
      } catch {
        // Return logs cleanly even if evidence bucket is unavailable.
      }
    }

    const enrichedLogs = (logs || []).map((log) => ({
      ...log,
      evidence_signed_url: log.evidence_url ? signedUrlMap.get(log.evidence_url) || null : null,
    }));

    return NextResponse.json({ logs: enrichedLogs });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
