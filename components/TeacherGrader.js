'use client';

import React, { useState, useEffect, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import { AlertModal } from '@/components/Modal';

export default function TeacherGrader({ submissionId, examId, onGradeUpdated }) {
  const [loading, setLoading] = useState(true);
  const [alertConfig, setAlertConfig] = useState({ isOpen: false, title: '', message: '', isError: false });
  const showAlert = (message, title = 'Notification', isError = false) => setAlertConfig({ isOpen: true, title, message, isError });
  const [breakdown, setBreakdown] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const dirtyIdsRef = useRef(new Set());
  const supabase = createClient();

  useEffect(() => {
    dirtyIdsRef.current.clear();
    fetchReviewData(false, true);

    const channel = supabase
      .channel(`teacher-grader-answers-${submissionId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'answers',
          filter: `submission_id=eq.${submissionId}`
        },
        () => {
          fetchReviewData(true, false);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submissionId]);

  async function fetchReviewData(silent = false, forceReplace = false) {
    try {
      if (!silent) setLoading(true);
      setError(null);
      const res = await fetch(`/api/student/review?submission_id=${submissionId}`);
      if (!res.ok) throw new Error('Failed to fetch submission details');
      const data = await res.json();
      const incoming = data.breakdown || [];
      if (forceReplace) {
        dirtyIdsRef.current.clear();
        setBreakdown(incoming);
      } else {
        setBreakdown(prev => {
          if (!prev.length || dirtyIdsRef.current.size === 0) return incoming;
          const prevById = new Map(prev.map(item => [item.id, item]));
          return incoming.map(item => {
            if (!dirtyIdsRef.current.has(item.id)) return item;
            const localEdit = prevById.get(item.id);
            return localEdit
              ? { ...item, points_earned: localEdit.points_earned, is_correct: localEdit.is_correct }
              : item;
          });
        });
      }
    } catch (err) {
      console.error(err);
      if (!silent) setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  }

  const handlePointChange = (qId, newPoints) => {
    dirtyIdsRef.current.add(qId);
    setBreakdown(prev => prev.map(q => {
      if (q.id === qId) {
        const rawStr = String(newPoints ?? '');
        if (rawStr === '') {
          return { ...q, points_earned: '' };
        }
        const maxPts = Math.max(1, parseInt(q.points, 10) || 1);
        const parsed = parseInt(rawStr, 10);
        const clamped = Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(maxPts, parsed));
        return {
          ...q,
          points_earned: clamped,
          is_correct: clamped >= maxPts,
        };
      }
      return q;
    }));
  };

  const handlePointBlur = (qId) => {
    setBreakdown(prev => prev.map(q => {
      if (q.id === qId && q.points_earned === '') {
        return { ...q, points_earned: 0, is_correct: false };
      }
      return q;
    }));
  };

  const handleCorrectToggle = (qId, isCorrect) => {
    dirtyIdsRef.current.add(qId);
    setBreakdown(prev => prev.map(q => {
      if (q.id === qId) {
        return { 
          ...q, 
          is_correct: isCorrect,
          points_earned: isCorrect ? q.points : (isCorrect === false ? 0 : q.points_earned)
        };
      }
      return q;
    }));
  };

  const saveGrades = async () => {
    try {
      setSaving(true);
      const normalizedBreakdown = breakdown.map(q => {
        const maxPts = Math.max(1, parseInt(q.points, 10) || 1);
        const parsed = parseInt(q.points_earned, 10);
        const clamped = Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(maxPts, parsed));
        return {
          ...q,
          points_earned: clamped,
          is_correct: typeof q.is_correct === 'boolean' ? q.is_correct : (clamped > 0 ? clamped >= maxPts : null),
        };
      });
      
      const response = await fetch('/api/teacher/grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission_id: submissionId,
          breakdown: normalizedBreakdown
        })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to save grades on the server');
      }

      dirtyIdsRef.current.clear();
      setBreakdown(normalizedBreakdown);
      if (onGradeUpdated) {
        onGradeUpdated();
      }
      
      showAlert('Grades saved successfully!', 'Success');
    } catch (err) {
      console.error(err);
      showAlert('Error saving grades: ' + err.message, 'Error', true);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ padding: '20px', textAlign: 'center', color: '#64748b' }}>
        <div className="spinner" style={{ margin: '0 auto 10px auto', width: '20px', height: '20px' }}></div>
        Loading submission details...
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: '20px', textAlign: 'center', color: '#e11d48' }}>
        ⚠️ {error}
      </div>
    );
  }

  return (
    <div style={{ padding: '16px 24px', background: '#ffffff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
        <strong style={{ color: '#0f172a', fontSize: '1rem' }}>
          📝 Live Answers & Manual Grading
        </strong>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => fetchReviewData(true, true)}
            className="btn btn-ghost btn-sm"
            style={{ border: '1px solid #cbd5e1' }}
          >
            ↻ Refresh Answers
          </button>
          <button 
            onClick={saveGrades} 
            disabled={saving}
            className="btn btn-primary btn-sm"
          >
            {saving ? 'Saving...' : 'Save & Recalculate Grades'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        {breakdown.map((q, idx) => {
          const hasAnswered = q.student_answer && String(q.student_answer).trim() !== '';
          const numericPts = Number(q.points_earned) || 0;
          const isPartial = q.is_correct === false && numericPts > 0;
          const isPending = q.is_correct === null && numericPts === 0;

          return (
            <div
              key={q.id}
              style={{
                padding: '16px 20px',
                borderRadius: '12px',
                background: isPending ? '#fffbeb' : '#f8fafc',
                border: `1px solid ${isPending ? '#fde68a' : '#e2e8f0'}`,
                borderLeft: `4px solid ${q.is_correct === true ? '#059669' : isPartial ? '#2563eb' : q.is_correct === false ? '#e11d48' : '#d97706'}`
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontWeight: 700, fontSize: '0.85rem', color: '#0f172a' }}>
                    Q{idx + 1}.
                  </span>
                  <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '10px', background: '#e2e8f0', color: '#475569', textTransform: 'uppercase', fontWeight: 600 }}>
                    {q.question_type}
                  </span>
                  {isPending && (
                    <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '10px', background: '#fef3c7', color: '#d97706', fontWeight: 700 }}>
                      ⏳ Needs Grading
                    </span>
                  )}
                  {isPartial && (
                    <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '10px', background: '#dbeafe', color: '#1d4ed8', fontWeight: 700 }}>
                      Partial (+{numericPts}/{q.points || 1})
                    </span>
                  )}
                </div>
                
                {/* Grading Controls */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', background: '#ffffff', padding: '6px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', boxShadow: '0 1px 2px rgba(0,0,0,0.05)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <label style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>Points:</label>
                    <input 
                      type="number" 
                      min="0"
                      step="1"
                      max={q.points || 1}
                      value={q.points_earned !== undefined && q.points_earned !== null ? q.points_earned : 0}
                      onChange={(e) => handlePointChange(q.id, e.target.value)}
                      onBlur={() => handlePointBlur(q.id)}
                      style={{ width: '50px', padding: '4px 6px', fontSize: '0.85rem', border: '1px solid #cbd5e1', borderRadius: '4px', textAlign: 'center' }}
                    />
                    <span style={{ fontSize: '0.75rem', color: '#64748b' }}>/ {q.points || 1}</span>
                  </div>
                  
                  <div style={{ width: '1px', height: '20px', background: '#e2e8f0' }}></div>
                  
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button 
                      onClick={() => handleCorrectToggle(q.id, true)}
                      style={{ 
                        padding: '4px 8px', 
                        fontSize: '0.75rem', 
                        fontWeight: 700, 
                        borderRadius: '4px', 
                        cursor: 'pointer',
                        background: q.is_correct === true ? '#10b981' : '#f1f5f9',
                        color: q.is_correct === true ? '#ffffff' : '#64748b',
                        border: `1px solid ${q.is_correct === true ? '#059669' : '#cbd5e1'}`
                      }}
                    >
                      ✓ Correct
                    </button>
                    <button 
                      onClick={() => handleCorrectToggle(q.id, false)}
                      style={{ 
                        padding: '4px 8px', 
                        fontSize: '0.75rem', 
                        fontWeight: 700, 
                        borderRadius: '4px', 
                        cursor: 'pointer',
                        background: q.is_correct === false ? '#ef4444' : '#f1f5f9',
                        color: q.is_correct === false ? '#ffffff' : '#64748b',
                        border: `1px solid ${q.is_correct === false ? '#dc2626' : '#cbd5e1'}`
                      }}
                    >
                      ✗ Incorrect
                    </button>
                  </div>
                </div>
              </div>

              <p style={{ margin: '0 0 12px 0', fontSize: '0.9rem', color: '#0f172a', fontWeight: 600 }}>
                {q.question_text}
              </p>

              {/* Student Answer */}
              <div style={{ marginBottom: '12px' }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginBottom: '4px' }}>Student&apos;s Answer:</div>
                {hasAnswered ? (
                  q.question_type === 'coding' || q.question_type === 'project' ? (
                    <pre style={{ margin: 0, padding: '12px', background: '#040711', borderRadius: '8px', fontSize: '0.85rem', color: '#38bdf8', fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowX: 'auto' }}>
                      {q.student_answer}
                    </pre>
                  ) : (
                    <div style={{ padding: '10px 12px', background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '0.9rem', color: '#0f172a' }}>
                      {q.student_answer}
                    </div>
                  )
                ) : (
                  <div style={{ color: '#991b1b', fontSize: '0.85rem', fontStyle: 'italic' }}>
                    (No answer submitted)
                  </div>
                )}
              </div>

              {/* Reference Answer */}
              {q.correct_answer && (
                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#15803d', textTransform: 'uppercase', marginBottom: '4px' }}>Reference Answer:</div>
                  {q.question_type === 'coding' || q.question_type === 'project' ? (
                    <pre style={{ margin: 0, padding: '12px', background: '#f0fdf4', borderRadius: '8px', border: '1px solid #bbf7d0', fontSize: '0.85rem', color: '#166534', fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowX: 'auto' }}>
                      {q.correct_answer}
                    </pre>
                  ) : (
                    <div style={{ padding: '10px 12px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', fontSize: '0.9rem', color: '#166534' }}>
                      {q.correct_answer}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <AlertModal 
        isOpen={alertConfig.isOpen}
        title={alertConfig.title}
        message={alertConfig.message}
        isError={alertConfig.isError}
        onClose={() => setAlertConfig({ ...alertConfig, isOpen: false })}
      />
    </div>
  );
}
