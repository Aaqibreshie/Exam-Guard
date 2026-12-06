'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { getSubjectStyling } from '@/lib/subject-helpers';
import { AlertModal, ConfirmModal } from '@/components/Modal';

export default function ExamCard({ exam, role, href, onDeleted }) {
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const subjectStyle = getSubjectStyling(exam.subject);

  const handleCloneClick = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (cloning) return;
    setCloning(true);
    try {
      const res = await fetch('/api/exams/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exam_id: exam.id }),
      });
      const data = await res.json();
      if (!res.ok || !data.exam) {
        throw new Error(data.error || 'Failed to duplicate exam');
      }
      router.push(`/dashboard/teacher/exam/${data.exam.id}`);
    } catch (err) {
      setErrorMsg(`Failed to duplicate exam: ${err.message}`);
      setCloning(false);
    }
  };

  const handleDeleteClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setShowDeleteModal(true);
  };

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      const { error } = await supabase
        .from('exams')
        .update({ 
          is_published: false,
          title: exam.title?.startsWith('[Archived]') ? exam.title : `[Archived] ${exam.title}`
        })
        .eq('id', exam.id);

      if (error) throw error;
      setShowDeleteModal(false);
      if (onDeleted) {
        onDeleted(exam.id);
      } else {
        router.refresh();
      }
    } catch (err) {
      setErrorMsg(`Failed to remove exam: ${err.message}`);
      setShowDeleteModal(false);
    } finally {
      setDeleting(false);
    }
  };

  const questionTypes = Array.isArray(exam.questions)
    ? exam.questions.map((q) => q?.question_type).filter(Boolean)
    : [];
  const hasCodingQ = questionTypes.some((t) => t === 'coding' || t === 'project');
  const hasTheoryQ = questionTypes.some((t) => t === 'mcq' || t === 'short_answer');

  const isHybrid = questionTypes.length > 0
    ? (hasCodingQ && hasTheoryQ)
    : (exam.title?.toLowerCase().includes('hybrid') || exam.description?.toLowerCase().includes('hybrid'));
  const isCoding = questionTypes.length > 0
    ? (hasCodingQ && !hasTheoryQ)
    : (!isHybrid && (exam.title?.toLowerCase().includes('coding') || exam.description?.toLowerCase().includes('coding')));
  const displayTitle = exam.title?.replace(/^\[(Coding Practical|Hybrid Assessment|Theory MCQ)\]\s*/i, '');

  return (
    <>
    <div
      role="link"
      tabIndex={0}
      onClick={() => router.push(href)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          router.push(href);
        }
      }}
      className="glass-card"
      style={{ height: '100%', position: 'relative', cursor: 'pointer' }}
    >
        <div className="exam-card-inner" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          <div className="exam-card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
            <div style={{ display: 'flex', gap: '5px', alignItems: 'center', minWidth: 0, flexWrap: 'nowrap' }}>
              <span className="badge-subject" style={{
                background: subjectStyle.bg,
                color: subjectStyle.color,
                borderColor: subjectStyle.border,
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}>
                {subjectStyle.label}
              </span>

              <span
                className={`badge-status ${exam.is_published ? 'badge-published' : 'badge-draft'}`}
                style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {exam.is_published ? (
                  <>
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /></svg>
                    Published
                  </>
                ) : (
                  <>
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /></svg>
                    Draft
                  </>
                )}
              </span>
            </div>

            {role === 'teacher' && (
              <div style={{ display: 'flex', gap: '5px', alignItems: 'center', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={handleCloneClick}
                  disabled={cloning}
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    color: '#475569',
                    padding: '4px 7px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontSize: '0.73rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                  title="Duplicate exam as a fresh draft"
                >
                  {cloning ? '...' : <><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg> Copy</>}
                </button>
                <button
                  type="button"
                  onClick={handleDeleteClick}
                  disabled={deleting}
                  style={{
                    background: '#fff1f2',
                    border: '1px solid #fecdd3',
                    color: '#e11d48',
                    padding: '4px 8px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontSize: '0.73rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                  title="Archive this exam"
                >
                  {deleting ? '...' : <><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path></svg> Delete</>}
                </button>
              </div>
            )}
          </div>

          <h3 className="exam-title">{displayTitle}</h3>
          <p className="exam-description">
            {exam.description || 'No description provided for this exam.'}
          </p>

          <div style={{ marginTop: 'auto', paddingTop: '8px' }}>
            <div style={{ marginBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div>
                {isCoding ? (
                  <span style={{
                    padding: '3px 9px',
                    borderRadius: '12px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    background: '#ecfdf5',
                    color: '#059669',
                    border: '1px solid #a7f3d0',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>
                    Live Coding
                  </span>
                ) : isHybrid ? (
                  <span style={{
                    padding: '3px 9px',
                    borderRadius: '12px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    background: '#eff6ff',
                    color: '#2563eb',
                    border: '1px solid #bfdbfe',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>
                    Theory + Code
                  </span>
                ) : (
                  <span style={{
                    padding: '3px 9px',
                    borderRadius: '12px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    background: '#f8fafc',
                    color: '#475569',
                    border: '1px solid #e2e8f0',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/></svg>
                    Theory MCQ
                  </span>
                )}
              </div>

              {role === 'teacher' && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    router.push(`/dashboard/teacher/results/${exam.id}`);
                  }}
                  style={{
                    padding: '3px 9px',
                    borderRadius: '12px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    background: exam.is_published || (exam.submission_count || 0) > 0 ? '#ecfdf5' : '#f8fafc',
                    color: exam.is_published || (exam.submission_count || 0) > 0 ? '#047857' : '#64748b',
                    border: `1px solid ${exam.is_published || (exam.submission_count || 0) > 0 ? '#a7f3d0' : '#e2e8f0'}`,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                  title="Open live results, proctor logs, and grading"
                >
                  Results{(exam.submission_count || 0) > 0 ? ` (${exam.submission_count})` : ''} →
                </button>
              )}
            </div>

            <div className="exam-meta">
              <div className="exam-meta-item">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                <span>{exam.duration_minutes}m</span>
              </div>
              <div className="exam-meta-item">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="6"></circle><circle cx="12" cy="12" r="2"></circle></svg>
                <span>{exam.total_marks} pts</span>
              </div>
              {exam.max_warnings !== null && exam.max_warnings !== undefined && (
                <div className="exam-meta-item">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
                  <span>Max {exam.max_warnings} warnings</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

    <ConfirmModal
      isOpen={showDeleteModal}
      title="Archive Examination"
      message={`Are you sure you want to remove "${displayTitle}"?\n\nThis will remove the exam from active listings while safely preserving historical student submissions and answer keys in student records.`}
      confirmText="Yes, Archive Exam"
      cancelText="Cancel"
      isDanger={true}
      isLoading={deleting}
      onCancel={() => { if (!deleting) setShowDeleteModal(false); }}
      onConfirm={confirmDelete}
    />

    {errorMsg && (
      <AlertModal 
        isOpen={!!errorMsg}
        title="Error"
        message={errorMsg}
        isError={true}
        onClose={() => setErrorMsg('')}
      />
    )}
    </>
  );
}
