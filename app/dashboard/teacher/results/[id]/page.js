'use client';

import React, { useState, useEffect, useRef, use, Fragment } from 'react';
import { createClient } from '@/lib/supabase/client';
import { getSubjectStyling } from '@/lib/subject-helpers';
import Link from 'next/link';
import TeacherGrader from '@/components/TeacherGrader';
import { AlertModal } from '@/components/Modal';
import {
  buildGradebookCsv,
  buildGradebookFilename,
  getCandidateIntegrityScore,
} from '@/lib/gradebook-export';

function LiveSidecarPreview({ examId, studentId }) {
  const supabase = createClient();
  const [frameUrl, setFrameUrl] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [status, setStatus] = useState('listening'); // 'listening' | 'connected' | 'disconnected'

  useEffect(() => {
    const channel = supabase.channel(`proctor-sidecar-${examId}--${studentId}`);
    channel
      .on('broadcast', { event: 'sidecar_connected' }, () => {
        setStatus('connected');
      })
      .on('broadcast', { event: 'sidecar_heartbeat' }, () => {
        setStatus('connected');
      })
      .on('broadcast', { event: 'sidecar_frame' }, ({ payload }) => {
        if (payload?.image) {
          setFrameUrl(payload.image);
          setLastUpdated(payload.timestamp || Date.now());
          setStatus('connected');
        }
      })
      .on('broadcast', { event: 'sidecar_disconnected' }, () => {
        setStatus('disconnected');
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, studentId]);

  return (
    <div style={{
      marginBottom: '20px',
      padding: '14px 16px',
      background: '#0f172a',
      borderRadius: '10px',
      border: '1px solid #1e293b',
      color: '#ffffff',
      display: 'flex',
      alignItems: 'center',
      gap: '16px',
      flexWrap: 'wrap'
    }}>
      <div style={{
        width: '180px',
        height: '135px',
        borderRadius: '8px',
        background: '#020617',
        border: '1px solid #334155',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        flexShrink: 0
      }}>
        {frameUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={frameUrl}
            alt="Live mobile desk proctor snapshot"
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <span style={{ fontSize: '0.75rem', color: '#94a3b8', textAlign: 'center', padding: '8px' }}>
            {status === 'disconnected' ? 'Sidecar offline' : 'Waiting for phone snapshot...'}
          </span>
        )}
      </div>

      <div style={{ flex: 1, minWidth: '200px' }}>
        <div style={{ fontSize: '0.85rem', fontWeight: 700, marginBottom: '4px', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <span>📱 Mobile Sidecar Desk View</span>
          <span style={{
            fontSize: '0.72rem',
            padding: '2px 8px',
            borderRadius: '12px',
            background: status === 'connected' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(245, 158, 11, 0.2)',
            color: status === 'connected' ? '#34d399' : '#fbbf24'
          }}>
            {status === 'connected' ? '● Live Stream' : status === 'disconnected' ? '○ Disconnected' : '◌ Standby'}
          </span>
        </div>
        <p style={{ margin: 0, fontSize: '0.8rem', color: '#cbd5e1' }}>
          Periodic low-res JPEG desk snapshots broadcast from the student&apos;s paired phone camera.
        </p>
        {lastUpdated && (
          <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '6px', fontFamily: 'monospace' }}>
            Last frame: {new Date(lastUpdated).toLocaleTimeString()}
          </div>
        )}
      </div>
    </div>
  );
}

export default function ExamResultsPage({ params }) {
  const { id } = use(params);
  const [supabase] = useState(() => createClient());

  const [exam, setExam] = useState(null);
  const [submissions, setSubmissions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [expandedSubId, setExpandedSubId] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'in_progress' | 'submitted' | 'expelled'
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [liveAlert, setLiveAlert] = useState(null);

  // Attempt Reopen / Reset Modal State
  const [attemptModalSub, setAttemptModalSub] = useState(null);
  const [attemptMode, setAttemptMode] = useState('reopen'); // 'reopen' | 'reset'
  const [extraMinutes, setExtraMinutes] = useState(15);
  const [resetWarnings, setResetWarnings] = useState(true);
  const [processingAttempt, setProcessingAttempt] = useState(false);
  const [feedbackModal, setFeedbackModal] = useState({ isOpen: false, title: '', message: '', isError: false });
  const [evidenceUrlsByLogId, setEvidenceUrlsByLogId] = useState({});
  const [previewEvidence, setPreviewEvidence] = useState(null);
  const [purgingEvidence, setPurgingEvidence] = useState(false);
  const fetchedEvidenceLogIdsRef = useRef(new Set());

  const submissionsRef = useRef([]);
  useEffect(() => {
    submissionsRef.current = submissions;
  }, [submissions]);

  useEffect(() => {
    if (!expandedSubId) return;
    const expandedSub = submissions.find((s) => s.id === expandedSubId);
    if (!expandedSub) return;

    const missingLogs = (expandedSub.cheat_logs || []).filter(
      (log) => log.evidence_url && !fetchedEvidenceLogIdsRef.current.has(log.id)
    );
    if (missingLogs.length === 0) return;

    let cancelled = false;

    (async () => {
      try {
        const res = await fetch(`/api/cheat-log?submission_id=${encodeURIComponent(expandedSubId)}`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        missingLogs.forEach((log) => fetchedEvidenceLogIdsRef.current.add(log.id));
        const urlUpdates = {};
        for (const item of data.logs || []) {
          if (item?.id && item.evidence_signed_url) {
            urlUpdates[item.id] = item.evidence_signed_url;
          }
        }
        if (Object.keys(urlUpdates).length > 0) {
          setEvidenceUrlsByLogId((prev) => ({ ...prev, ...urlUpdates }));
        }
      } catch (err) {
        console.error('Failed to load signed evidence URLs:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [expandedSubId, submissions]);

  useEffect(() => {
    fetchResults();

    // Real-time Postgres Changes subscription for submissions & cheat_logs
    const channel = supabase
      .channel(`teacher-live-monitor-${id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'submissions',
          filter: `exam_id=eq.${id}`
        },
        async (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            const newSub = payload.new;
            const { data: studentProfile } = await supabase
              .from('profiles')
              .select('full_name, batch')
              .eq('id', newSub.student_id)
              .single();

            setSubmissions(prev => {
              if (prev.some(s => s.id === newSub.id)) return prev;
              return [
                {
                  ...newSub,
                  student: studentProfile || { full_name: 'Candidate', batch: 'Batch 1 (Morning)' },
                  cheat_logs: []
                },
                ...prev
              ];
            });
          } else if (payload.eventType === 'UPDATE' && payload.new) {
            const updated = payload.new;
            setSubmissions(prev =>
              prev.map(s => (s.id === updated.id ? { ...s, ...updated } : s))
            );
          } else if (payload.eventType === 'DELETE' && payload.old) {
            setSubmissions(prev => prev.filter(s => s.id !== payload.old.id));
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'cheat_logs'
        },
        (payload) => {
          const newLog = payload.new;
          if (!newLog?.submission_id) return;

          const matchedSub = submissionsRef.current.find(s => s.id === newLog.submission_id);
          if (!matchedSub) return;

          setSubmissions(prev =>
            prev.map(sub => {
              if (sub.id !== newLog.submission_id) return sub;
              const existingLogs = sub.cheat_logs || [];
              if (existingLogs.some(l => l.id === newLog.id)) return sub;
              return {
                ...sub,
                cheat_logs: [newLog, ...existingLogs]
              };
            })
          );

          setLiveAlert({
            studentName: matchedSub.student?.full_name || 'Candidate',
            eventType: newLog.event_type,
            details: newLog.details,
            timestamp: newLog.created_at || new Date().toISOString()
          });
        }
      )
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });

    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function fetchResults() {
    try {
      const { data: examData, error: examError } = await supabase
        .from('exams')
        .select('*')
        .eq('id', id)
        .single();

      if (examError) throw examError;
      setExam(examData);

      const { data: subsData, error: subsError } = await supabase
        .from('submissions')
        .select(`
          *,
          student:profiles!submissions_student_id_fkey(full_name, batch),
          cheat_logs(*)
        `)
        .eq('exam_id', id)
        .order('started_at', { ascending: false });

      if (subsError) throw subsError;
      setSubmissions(subsData || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  const getLogIcon = (type) => {
    switch (type) {
      case 'severe_head_turn_detected':
      case 'face_away_detected': return '🔄';
      case 'repeated_offscreen_glance': return '👀';
      case 'sudden_movement_detected': return '⚡';
      case 'multiple_faces_detected': return '👥';
      case 'student_absent': return '🏃';
      case 'llm_burst_detected': return '⚡';
      case 'ai_paste_detected': return '📋';
      case 'dual_monitor_detected': return '🖥️';
      case 'tab_switch': return '📑';
      case 'window_blur': return '🪟';
      case 'fullscreen_exit': return '🔲';
      case 'sidecar_disconnected': return '📱';
      case 'camera_permission_denied': return '📷';
      case 'camera_obstructed': return '🙈';
      default: return '⚠️';
    }
  };

  const handleExportCsv = () => {
    const csvContent = buildGradebookCsv({ submissions: filteredSubmissions });
    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', buildGradebookFilename(exam?.title));
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handlePrintGradebook = () => {
    window.print();
  };

  const handlePurgeOldEvidence = async () => {
    if (purgingEvidence) return;
    setPurgingEvidence(true);
    try {
      const res = await fetch('/api/teacher/purge-evidence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exam_id: id, older_than_days: 30 }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to purge old snapshots');
      }

      if (data.purgedCount > 0) {
        fetchedEvidenceLogIdsRef.current.clear();
        setEvidenceUrlsByLogId({});
        await fetchResults();
        setFeedbackModal({
          isOpen: true,
          title: 'Old Evidence Purged Safely',
          message: `Removed ${data.purgedCount} stored proctoring snapshot(s) older than ${data.olderThanDays || 30} days. Audit logs, scores, and submissions remain intact.`,
          isError: false,
        });
      } else {
        setFeedbackModal({
          isOpen: true,
          title: 'Storage Clean — Nothing to Purge',
          message: `No proctoring snapshots older than ${data.olderThanDays || 30} days were found for this exam.`,
          isError: false,
        });
      }
    } catch (err) {
      setFeedbackModal({
        isOpen: true,
        title: 'Evidence Purge Failed',
        message: err.message,
        isError: true,
      });
    } finally {
      setPurgingEvidence(false);
    }
  };

  const openAttemptModal = (sub, mode = 'reopen') => {
    setAttemptModalSub(sub);
    setAttemptMode(mode);
    setExtraMinutes(Math.min(exam?.duration_minutes || 60, 15));
    setResetWarnings(true);
  };

  const handleAttemptAction = async (e) => {
    e.preventDefault();
    if (!attemptModalSub || processingAttempt) return;
    setProcessingAttempt(true);
    try {
      const res = await fetch('/api/teacher/reset-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission_id: attemptModalSub.id,
          mode: attemptMode,
          extra_minutes: extraMinutes,
          reset_warnings: resetWarnings,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update candidate attempt');

      if (attemptMode === 'reset') {
        setSubmissions((prev) => prev.filter((s) => s.id !== attemptModalSub.id));
        if (expandedSubId === attemptModalSub.id) setExpandedSubId(null);
      } else {
        await fetchResults();
      }

      setAttemptModalSub(null);
      setFeedbackModal({
        isOpen: true,
        title: attemptMode === 'reset' ? 'Attempt Reset Complete' : 'Attempt Reopened',
        message:
          data.end_window_warning ||
          (attemptMode === 'reset'
            ? 'The previous attempt was removed. The candidate can now start a clean retake.'
            : `The session has been reopened with ${data.granted_minutes} minute(s) remaining.`),
        isError: false,
      });
    } catch (err) {
      setFeedbackModal({
        isOpen: true,
        title: 'Action Failed',
        message: err.message,
        isError: true,
      });
    } finally {
      setProcessingAttempt(false);
    }
  };

  if (loading) {
    return (
      <div className="dashboard-container" style={{ textAlign: 'center', padding: '80px 20px' }}>
        <div className="spinner" style={{ margin: '0 auto 20px auto' }}></div>
        <p style={{ color: 'var(--text-secondary)' }}>Loading examination analytics & AI proctor audit logs...</p>
      </div>
    );
  }

  if (!exam) {
    return (
      <div className="dashboard-container" style={{ textAlign: 'center', padding: '60px 20px' }}>
        <h2>Exam Not Found</h2>
        <Link href="/dashboard/teacher" className="btn btn-primary btn-md">
          Back to Dashboard
        </Link>
      </div>
    );
  }

  const totalSubs = submissions.length;
  const activeCount = submissions.filter(s => s.status === 'in_progress').length;
  const completedSubs = submissions.filter(s => s.status !== 'in_progress');
  const avgScore = completedSubs.length > 0
    ? Math.round(completedSubs.reduce((acc, sub) => acc + (sub.percentage || 0), 0) / completedSubs.length)
    : 0;
  const totalViolations = submissions.reduce((acc, sub) => acc + (sub.cheat_logs?.length || 0), 0);

  const filteredSubmissions = submissions.filter(sub => {
    if (statusFilter === 'all') return true;
    return sub.status === statusFilter;
  });

  return (
    <div className="dashboard-container" style={{ maxWidth: '1240px' }}>
      <div className="no-print" style={{ marginBottom: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <Link href={`/dashboard/teacher/exam/${id}`} className="btn btn-ghost" style={{
          display: 'inline-flex', alignItems: 'center', gap: '8px',
          padding: '8px 16px', borderRadius: '8px',
          border: '1px solid #e2e8f0', color: '#64748b',
          fontWeight: 600, fontSize: '0.9rem',
          background: '#ffffff', boxShadow: '0 1px 2px rgba(0,0,0,0.02)'
        }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
          Back to Exam Paper & Candidate Settings
        </Link>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '5px 12px',
            borderRadius: '20px',
            fontSize: '0.78rem',
            fontWeight: 700,
            background: realtimeConnected ? '#ecfdf5' : '#f8fafc',
            color: realtimeConnected ? '#059669' : '#64748b',
            border: `1px solid ${realtimeConnected ? '#a7f3d0' : '#e2e8f0'}`
          }}>
            <span style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              background: realtimeConnected ? '#10b981' : '#94a3b8'
            }} />
            {realtimeConnected ? 'LIVE REALTIME MONITOR' : 'Connecting Realtime...'}
          </span>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredSubmissions.length === 0}
            className="btn btn-primary btn-sm"
            style={{ fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
            Export CSV ({filteredSubmissions.length})
          </button>

          <button
            type="button"
            onClick={handlePrintGradebook}
            className="btn btn-ghost btn-sm"
            style={{ border: '1px solid #e2e8f0', background: '#ffffff', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 6 2 18 2 18 9" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></svg>
            Print
          </button>

          <button
            type="button"
            onClick={handlePurgeOldEvidence}
            disabled={purgingEvidence}
            className="btn btn-ghost btn-sm"
            style={{ border: '1px solid #e2e8f0', background: '#ffffff', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            title="Safely delete only snapshot images older than 30 days (keeps all logs and grades)"
          >
            🧹 {purgingEvidence ? 'Purging...' : 'Purge (>30d)'}
          </button>

          <button
            type="button"
            onClick={fetchResults}
            className="btn btn-ghost btn-sm"
            style={{ border: '1px solid #e2e8f0', background: '#ffffff', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></svg>
            Sync
          </button>
        </div>
      </div>

      {/* Live Proctor Alert Banner */}
      {liveAlert && (
        <div style={{
          marginBottom: '20px',
          padding: '14px 18px',
          borderRadius: '12px',
          background: '#fff1f2',
          border: '1px solid #fecdd3',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '1.25rem' }}>{getLogIcon(liveAlert.eventType)}</span>
            <div>
              <strong style={{ color: '#be123c', fontSize: '0.9rem' }}>
                Live Violation: {liveAlert.studentName} — {liveAlert.eventType.replace(/_/g, ' ')}
              </strong>
              <p style={{ margin: 0, color: '#9f1239', fontSize: '0.8rem' }}>{liveAlert.details}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLiveAlert(null)}
            style={{ background: 'none', border: 'none', color: '#9f1239', cursor: 'pointer', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Header & Stats Banner */}
      <div className="glass-card-static" style={{ padding: '32px', marginBottom: '32px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '20px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px', flexWrap: 'wrap' }}>
              <span className="badge-subject" style={{ background: getSubjectStyling(exam.subject).bg, color: getSubjectStyling(exam.subject).color, borderColor: getSubjectStyling(exam.subject).border }}>{getSubjectStyling(exam.subject).label}</span>
              <span className="badge-status badge-published">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: '4px', display: 'inline-block', verticalAlign: 'text-top', marginTop: '2px' }}><circle cx="12" cy="12" r="10"></circle></svg> AI Proctor Monitored
              </span>
              {exam.require_phone_sidecar && (
                <span style={{ fontSize: '0.75rem', padding: '3px 8px', borderRadius: '12px', background: '#ecfdf5', color: '#059669', border: '1px solid #a7f3d0', fontWeight: 600 }}>
                  📱 Dual-Angle Sidecar Enforced
                </span>
              )}
            </div>
            <h1 style={{ fontSize: '1.85rem', fontWeight: 800, color: '#0f172a' }}>{exam.title?.replace(/^\[.*?\]\s*/i, '')}</h1>
            <p style={{ color: '#475569', fontSize: '0.9rem', marginTop: '4px' }}>
              Live candidate tracking, performance evaluation, and multi-sensor integrity audit
            </p>
          </div>

          <div style={{ display: 'flex', gap: '28px', flexWrap: 'wrap' }}>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.75rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Active Now</div>
              <div style={{ fontSize: '1.75rem', fontWeight: 800, color: activeCount > 0 ? '#2563eb' : '#64748b' }}>{activeCount}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.75rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Candidates</div>
              <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#0f172a' }}>{totalSubs}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.75rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Class Average</div>
              <div style={{ fontSize: '1.75rem', fontWeight: 800, color: '#059669' }}>{avgScore}%</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.75rem', color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Security Flags</div>
              <div style={{ fontSize: '1.75rem', fontWeight: 800, color: totalViolations > 0 ? '#e11d48' : '#059669' }}>{totalViolations}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Results Table */}
      <div className="glass-card-static" style={{ padding: '24px', overflowX: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>
              Candidate Performance & AI Proctor Timeline
            </h2>
            <span style={{ fontSize: '0.85rem', color: '#64748b' }}>
              Click any candidate row to inspect live answers, sidecar feed, and chronological integrity audit
            </span>
          </div>

          <div className="no-print" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {[
              { id: 'all', label: `All (${totalSubs})` },
              { id: 'in_progress', label: `Live (${activeCount})` },
              { id: 'submitted', label: `Submitted (${submissions.filter(s => s.status === 'submitted').length})` },
              { id: 'expelled', label: `Expelled (${submissions.filter(s => s.status === 'expelled').length})` }
            ].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`btn btn-sm ${statusFilter === tab.id ? 'btn-primary' : 'btn-ghost'}`}
                style={{ borderRadius: '20px', fontSize: '0.78rem' }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #eaecf0' }}>
              <th style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700 }}>Candidate</th>
              <th style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700, whiteSpace: 'nowrap' }}>Score</th>
              <th style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700, whiteSpace: 'nowrap' }}>Grade</th>
              <th style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700, whiteSpace: 'nowrap' }}>Status</th>
              <th style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700, whiteSpace: 'nowrap' }}>Integrity</th>
              <th style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700, whiteSpace: 'nowrap' }}>Proctor Flags</th>
              <th className="no-print" style={{ padding: '12px', color: '#64748b', fontSize: '0.78rem', textTransform: 'uppercase', fontWeight: 700, whiteSpace: 'nowrap' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredSubmissions.length === 0 ? (
              <tr>
                <td colSpan="7" style={{ padding: '50px', textAlign: 'center', color: '#64748b' }}>
                  <div style={{ marginBottom: '16px', display: 'flex', justifyContent: 'center' }}><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V8l-6-6z" /><path d="M14 3v5h5M16 13H8M16 17H8M10 9H8" /></svg></div>
                  No candidates match this filter yet.
                </td>
              </tr>
            ) : (
              filteredSubmissions.map(sub => {
                const isInProgress = sub.status === 'in_progress';
                const isExpelled = sub.status === 'expelled';
                const isPassed = (sub.percentage || 0) >= 50;
                const isExpanded = expandedSubId === sub.id;
                const logs = sub.cheat_logs || [];
                const integrityScore = getCandidateIntegrityScore(logs);

                return (
                  <Fragment key={sub.id}>
                    <tr
                      onClick={() => setExpandedSubId(isExpanded ? null : sub.id)}
                      style={{
                        borderBottom: '1px solid #eaecf0',
                        cursor: 'pointer',
                        background: isExpanded ? '#f8fafc' : 'transparent',
                        transition: 'background 0.15s'
                      }}
                    >
                      <td style={{ padding: '14px 12px' }}>
                        <div style={{ fontWeight: 700, color: '#0f172a' }}>
                          {sub.student?.full_name || 'Candidate'}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                          {sub.student?.batch || 'Batch 1 (Morning)'}
                        </div>
                      </td>

                      <td style={{ padding: '14px 12px', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {isInProgress ? 'In Progress' : `${sub.score} / ${sub.total_possible}`}
                      </td>

                      <td style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                        {isInProgress ? (
                          <span style={{ fontSize: '0.8rem', color: '#64748b', fontStyle: 'italic' }}>Pending</span>
                        ) : (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <strong style={{ color: isExpelled ? '#e11d48' : (isPassed ? '#059669' : '#d97706'), minWidth: '42px' }}>
                              {sub.percentage}%
                            </strong>
                            <div style={{ width: '50px', height: '6px', backgroundColor: '#e2e8f0', borderRadius: '9999px', overflow: 'hidden', flexShrink: 0 }}>
                              <div style={{
                                width: `${Math.min(100, sub.percentage || 0)}%`,
                                height: '100%',
                                backgroundColor: isExpelled ? '#e11d48' : (isPassed ? '#059669' : '#d97706')
                              }} />
                            </div>
                          </div>
                        )}
                      </td>

                      <td style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                        <span
                          className={`badge-status ${isExpelled ? 'badge-draft' : 'badge-published'}`}
                          style={{
                            background: isExpelled ? '#fff1f2' : isInProgress ? '#eff6ff' : logs.length > 0 ? '#fffbeb' : '#ecfdf5',
                            color: isExpelled ? '#e11d48' : isInProgress ? '#2563eb' : logs.length > 0 ? '#b45309' : '#059669',
                            borderColor: isExpelled ? '#fecdd3' : isInProgress ? '#bfdbfe' : logs.length > 0 ? '#fde68a' : '#a7f3d0',
                          }}
                        >
                          {isExpelled ? '✗ Expelled' : isInProgress ? '● Live Now' : logs.length > 0 ? '⚠️ Submitted' : '✓ Submitted'}
                        </span>
                      </td>

                      <td style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '4px 10px',
                          borderRadius: '12px',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          whiteSpace: 'nowrap',
                          background: integrityScore >= 80 ? '#ecfdf5' : integrityScore >= 50 ? '#fffbeb' : '#fff1f2',
                          color: integrityScore >= 80 ? '#059669' : integrityScore >= 50 ? '#d97706' : '#e11d48',
                          border: `1px solid ${integrityScore >= 80 ? '#a7f3d0' : integrityScore >= 50 ? '#fde68a' : '#fecdd3'}`
                        }}>
                          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
                          {integrityScore}%
                        </span>
                      </td>

                      <td style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          fontWeight: 600,
                          fontSize: '0.85rem',
                          color: logs.length > 0 ? '#e11d48' : '#64748b'
                        }}>
                          {logs.length} Flag{logs.length === 1 ? '' : 's'}
                        </span>
                      </td>

                      <td className="no-print" style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ fontSize: '0.78rem', padding: '6px 10px', borderRadius: '6px', border: '1px solid #e2e8f0', background: isExpanded ? '#f1f5f9' : '#ffffff', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600, whiteSpace: 'nowrap' }}
                          >
                            {isExpanded ? 'Hide ▲' : 'Inspect ▼'}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openAttemptModal(sub, isInProgress ? 'reset' : 'reopen');
                            }}
                            className="btn btn-ghost"
                            style={{ fontSize: '0.78rem', padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#ffffff', color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: 600, whiteSpace: 'nowrap' }}
                            title="Grant extra time or reset this candidate's attempt"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>
                            Reopen / Reset
                          </button>
                        </div>
                      </td>
                    </tr>

                    {/* Expandable Proctor Timeline + Live Sidecar + Live Grader Drawer */}
                    {isExpanded && (
                      <tr>
                        <td colSpan="7" style={{ padding: '20px 24px', background: '#f8fafc', borderBottom: '1px solid #eaecf0' }}>
                          {exam.require_phone_sidecar && isInProgress && (
                            <LiveSidecarPreview examId={exam.id} studentId={sub.student_id} />
                          )}

                          <div style={{ marginBottom: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                            <strong style={{ color: '#0f172a', fontSize: '0.9rem' }}>
                              🔍 Sensor & Anti-Cheat Audit Trail ({logs.length} events logged)
                            </strong>
                            <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
                              Session: {new Date(sub.started_at).toLocaleTimeString()} → {sub.submitted_at ? new Date(sub.submitted_at).toLocaleTimeString() : 'Active'}
                            </span>
                          </div>

                          {logs.length === 0 ? (
                            <div style={{ padding: '14px 16px', background: '#ffffff', borderRadius: '8px', border: '1px solid #bbf7d0', color: '#059669', fontSize: '0.85rem', fontWeight: 600 }}>
                              ✓ Clean Session: No face deviation, tab switches, or script injections detected so far.
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                              {logs.map(log => (
                                <div
                                  key={log.id}
                                  style={{
                                    padding: '10px 14px',
                                    borderRadius: '8px',
                                    background: '#ffffff',
                                    border: '1px solid #e2e8f0',
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    flexWrap: 'wrap',
                                    gap: '12px',
                                    fontSize: '0.85rem'
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: '1 1 220px' }}>
                                    <span style={{ fontSize: '1.1rem' }}>{getLogIcon(log.event_type)}</span>
                                    <div>
                                      <strong style={{ color: '#0f172a', textTransform: 'capitalize' }}>
                                        {log.event_type.replace(/_/g, ' ')}
                                      </strong>
                                      <p style={{ margin: 0, color: '#64748b', fontSize: '0.8rem' }}>
                                        {log.details}
                                      </p>
                                    </div>
                                  </div>

                                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                    {log.evidence_url && (
                                      evidenceUrlsByLogId[log.id] ? (
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setPreviewEvidence({
                                              url: evidenceUrlsByLogId[log.id],
                                              title: log.event_type.replace(/_/g, ' '),
                                              details: log.details,
                                              timestamp: new Date(log.created_at).toLocaleString(),
                                              studentName: sub.student?.full_name || 'Candidate',
                                            });
                                          }}
                                          style={{
                                            padding: 0,
                                            border: '1px solid #cbd5e1',
                                            borderRadius: '6px',
                                            overflow: 'hidden',
                                            background: '#0f172a',
                                            cursor: 'pointer',
                                            lineHeight: 0,
                                          }}
                                          title="Click to inspect captured proctoring frame"
                                        >
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img
                                            src={evidenceUrlsByLogId[log.id]}
                                            alt={`Proctor frame for ${log.event_type}`}
                                            width="64"
                                            height="48"
                                            style={{ objectFit: 'cover', display: 'block' }}
                                          />
                                        </button>
                                      ) : (
                                        <span style={{ fontSize: '0.72rem', color: '#64748b', background: '#f1f5f9', padding: '4px 8px', borderRadius: '6px' }}>
                                          📷 Snapshot saved
                                        </span>
                                      )
                                    )}
                                    <span style={{ color: '#64748b', fontSize: '0.75rem', fontFamily: 'monospace' }}>
                                      {new Date(log.created_at).toLocaleTimeString()}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div style={{ marginTop: '24px', borderTop: '1px solid #eaecf0', paddingTop: '20px' }}>
                            <TeacherGrader
                              submissionId={sub.id}
                              examId={exam.id}
                              onGradeUpdated={fetchResults}
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {attemptModalSub && (
        <div
          className="no-print"
          onClick={() => { if (!processingAttempt) setAttemptModalSub(null); }}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.7)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '16px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              padding: '28px',
              maxWidth: '480px',
              width: '100%',
              border: '1px solid #e2e8f0',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.15)',
            }}
          >
            <h3 style={{ fontSize: '1.2rem', fontWeight: 800, color: '#0f172a', marginBottom: '6px' }}>
              🔄 Manage Candidate Attempt
            </h3>
            <p style={{ color: '#475569', fontSize: '0.88rem', marginBottom: '18px' }}>
              Candidate: <strong>{attemptModalSub.student?.full_name || 'Candidate'}</strong>
            </p>

            <form onSubmit={handleAttemptAction}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: '10px', marginBottom: '18px' }}>
                <button
                  type="button"
                  onClick={() => setAttemptMode('reopen')}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: attemptMode === 'reopen' ? '2px solid #059669' : '1px solid #e2e8f0',
                    background: attemptMode === 'reopen' ? '#ecfdf5' : '#f8fafc',
                    color: attemptMode === 'reopen' ? '#047857' : '#334155',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  ⏱️ Reopen + Extra Time
                </button>
                <button
                  type="button"
                  onClick={() => setAttemptMode('reset')}
                  style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: attemptMode === 'reset' ? '2px solid #e11d48' : '1px solid #e2e8f0',
                    background: attemptMode === 'reset' ? '#fff1f2' : '#f8fafc',
                    color: attemptMode === 'reset' ? '#be123c' : '#334155',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  🗑️ Clean Retake Reset
                </button>
              </div>

              {attemptMode === 'reopen' ? (
                <div style={{ display: 'grid', gap: '12px', marginBottom: '20px' }}>
                  <div className="form-group">
                    <label className="form-label">Remaining / Extra Minutes Granted</label>
                    <input
                      type="number"
                      min="1"
                      max={exam?.duration_minutes || 180}
                      required
                      className="form-input"
                      value={extraMinutes}
                      onChange={(e) => setExtraMinutes(e.target.value)}
                    />
                    <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
                      Reopens this submission in progress with their saved answers intact (capped at {exam?.duration_minutes || 60}m exam duration).
                    </span>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.88rem', fontWeight: 600, color: '#0f172a', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={resetWarnings}
                      onChange={(e) => setResetWarnings(e.target.checked)}
                    />
                    Clear warning counter (0/{exam?.max_warnings ?? 3}) while keeping audit log
                  </label>
                </div>
              ) : (
                <div style={{ padding: '12px 14px', borderRadius: '10px', background: '#fff1f2', border: '1px solid #fecdd3', color: '#9f1239', fontSize: '0.85rem', marginBottom: '20px' }}>
                  This permanently deletes this submission, saved answers, and cheat logs so the candidate can start a brand-new attempt.
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setAttemptModalSub(null)}
                  disabled={processingAttempt}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  style={attemptMode === 'reset' ? { background: '#e11d48', borderColor: '#e11d48' } : {}}
                  disabled={processingAttempt}
                >
                  {processingAttempt ? 'Applying...' : attemptMode === 'reset' ? 'Confirm Reset' : 'Reopen Attempt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {previewEvidence && (
        <div
          className="no-print"
          onClick={() => setPreviewEvidence(null)}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.75)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            padding: '16px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#ffffff',
              borderRadius: '16px',
              padding: '20px',
              maxWidth: '520px',
              width: '100%',
              border: '1px solid #e2e8f0',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0f172a', textTransform: 'capitalize' }}>
                  📸 {previewEvidence.title}
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: '0.82rem', color: '#64748b' }}>
                  {previewEvidence.studentName} • {previewEvidence.timestamp}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewEvidence(null)}
                className="btn btn-ghost btn-sm"
                style={{ fontWeight: 700 }}
              >
                ✕ Close
              </button>
            </div>

            <div style={{ background: '#0f172a', borderRadius: '10px', overflow: 'hidden', marginBottom: '10px' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewEvidence.url}
                alt={previewEvidence.title}
                style={{ width: '100%', maxHeight: '340px', objectFit: 'contain', display: 'block' }}
              />
            </div>

            {previewEvidence.details && (
              <p style={{ margin: 0, fontSize: '0.84rem', color: '#475569' }}>
                {previewEvidence.details}
              </p>
            )}
          </div>
        </div>
      )}

      <AlertModal
        isOpen={feedbackModal.isOpen}
        title={feedbackModal.title}
        message={feedbackModal.message}
        isError={feedbackModal.isError}
        onClose={() => setFeedbackModal((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
