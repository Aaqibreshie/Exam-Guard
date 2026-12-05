export const EVIDENCE_BUCKET = 'proctor-evidence';

export const VISUAL_EVIDENCE_EVENTS = new Set([
  'multiple_faces_detected',
  'camera_obstructed',
  'student_absent',
  'severe_head_turn_detected',
  'repeated_offscreen_glance',
]);

export const MAX_EVIDENCE_PER_SUBMISSION = 5;
export const EVIDENCE_MIN_INTERVAL_MS = 25000;
export const MAX_EVIDENCE_BYTES = 50 * 1024;
export const DEFAULT_RETENTION_DAYS = 30;
