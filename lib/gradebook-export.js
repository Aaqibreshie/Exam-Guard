/**
 * RFC-4180 CSV gradebook builder with spreadsheet formula-injection protection.
 */

export function escapeCsvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function getCandidateIntegrityScore(cheatLogs = []) {
  let score = 100;
  for (const log of cheatLogs) {
    if (
      log.event_type === 'multiple_faces_detected' ||
      log.event_type === 'llm_burst_detected' ||
      log.event_type === 'ai_paste_detected' ||
      log.event_type === 'camera_permission_denied' ||
      log.event_type === 'camera_obstructed'
    ) {
      score -= 25;
    } else if (
      log.event_type === 'severe_head_turn_detected' ||
      log.event_type === 'repeated_offscreen_glance' ||
      log.event_type === 'face_away_detected' ||
      log.event_type === 'student_absent' ||
      log.event_type === 'dual_monitor_detected'
    ) {
      score -= 15;
    } else {
      score -= 5;
    }
  }
  return Math.max(0, score);
}

export function buildGradebookCsv({ submissions = [] } = {}) {
  const headers = [
    'Candidate Name',
    'Batch',
    'Status',
    'Score',
    'Total Possible',
    'Percentage',
    'Warnings Count',
    'Proctor Flags',
    'Integrity Score',
    'Submitted At',
  ];

  const lines = [headers.map(escapeCsvCell).join(',')];

  for (const sub of submissions) {
    const logs = Array.isArray(sub.cheat_logs) ? sub.cheat_logs : [];
    const integrity = getCandidateIntegrityScore(logs);
    const flagSummary = logs.length > 0
      ? logs.map((l) => l.event_type).join('; ')
      : 'Clean';
    const isInProgress = sub.status === 'in_progress';

    const row = [
      sub.student?.full_name || 'Candidate',
      sub.student?.batch || 'Batch 1 (Morning)',
      sub.status || 'unknown',
      isInProgress ? '' : (sub.score ?? 0),
      isInProgress ? '' : (sub.total_possible ?? 0),
      isInProgress ? '' : `${sub.percentage ?? 0}%`,
      sub.warning_count ?? 0,
      `${logs.length} (${flagSummary})`,
      `${integrity}%`,
      sub.submitted_at ? new Date(sub.submitted_at).toISOString() : 'In Progress',
    ];
    lines.push(row.map(escapeCsvCell).join(','));
  }

  return lines.join('\r\n');
}

export function buildGradebookFilename(examTitle = 'exam-gradebook') {
  const cleanSlug = String(examTitle || 'exam-gradebook')
    .replace(/^\[.*?\]\s*/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'exam-gradebook';
  const dateTag = new Date().toISOString().slice(0, 10);
  return `${cleanSlug}-gradebook-${dateTag}.csv`;
}
