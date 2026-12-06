'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import ExamCard from '@/components/ExamCard';
import { getSubjectStyling } from '@/lib/subject-helpers';

export default function TeacherExamGrid({ exams = [] }) {
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'published' | 'draft'
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [sortBy, setSortBy] = useState('newest'); // 'newest' | 'submissions' | 'title'
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'table'
  const [hiddenIds, setHiddenIds] = useState(() => new Set());
  const [cloningId, setCloningId] = useState(null);
  const [actionError, setActionError] = useState('');

  const visibleExams = useMemo(
    () => exams.filter((e) => !hiddenIds.has(e.id)),
    [exams, hiddenIds]
  );

  const subjects = useMemo(() => {
    const set = new Set();
    visibleExams.forEach((e) => {
      if (e.subject) set.add(e.subject);
    });
    return Array.from(set);
  }, [visibleExams]);

  const effectiveSubjectFilter =
    subjectFilter === 'all' || subjects.includes(subjectFilter) ? subjectFilter : 'all';

  const publishedCount = useMemo(
    () => visibleExams.filter((e) => e.is_published).length,
    [visibleExams]
  );
  const draftCount = visibleExams.length - publishedCount;

  const filteredExams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = visibleExams.filter((exam) => {
      if (statusFilter === 'published' && !exam.is_published) return false;
      if (statusFilter === 'draft' && exam.is_published) return false;
      if (effectiveSubjectFilter !== 'all' && exam.subject !== effectiveSubjectFilter) return false;
      if (q) {
        const hay = `${exam.title || ''} ${exam.description || ''} ${exam.subject || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === 'submissions') {
      return [...list].sort((a, b) => {
        const diff = (b.submission_count || 0) - (a.submission_count || 0);
        if (diff !== 0) return diff;
        return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
      });
    }
    if (sortBy === 'title') {
      return [...list].sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    }
    return [...list].sort(
      (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );
  }, [visibleExams, searchQuery, statusFilter, effectiveSubjectFilter, sortBy]);

  const handleDeletedExam = (examId) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      next.add(examId);
      return next;
    });
    router.refresh();
  };

  const handleQuickClone = async (examId) => {
    if (cloningId) return;
    setCloningId(examId);
    setActionError('');
    try {
      const res = await fetch('/api/exams/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exam_id: examId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to duplicate exam');
      router.push(`/dashboard/teacher/exam/${data.exam.id}`);
    } catch (err) {
      setActionError(err.message || 'Failed to duplicate exam');
      setCloningId(null);
    }
  };

  return (
    <section>
      <div
        style={{
          marginBottom: '18px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>
            Your Examinations
          </h2>
          <span
            style={{
              fontSize: '0.8rem',
              fontWeight: 700,
              color: '#475569',
              background: '#f1f5f9',
              border: '1px solid #e2e8f0',
              padding: '3px 10px',
              borderRadius: '999px',
            }}
          >
            {filteredExams.length === visibleExams.length
              ? `${visibleExams.length} Total`
              : `${filteredExams.length} of ${visibleExams.length}`}
          </span>
        </div>

        {visibleExams.length > 0 && (
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', background: '#f1f5f9', padding: '4px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              {[
                { key: 'all', label: `All (${visibleExams.length})` },
                { key: 'published', label: `Published (${publishedCount})` },
                { key: 'draft', label: `Drafts (${draftCount})` },
              ].map((tab) => {
                const active = statusFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setStatusFilter(tab.key)}
                    style={{
                      border: 'none',
                      background: active ? '#ffffff' : 'transparent',
                      color: active ? '#0f172a' : '#64748b',
                      fontWeight: active ? 700 : 600,
                      fontSize: '0.8rem',
                      padding: '6px 11px',
                      borderRadius: '7px',
                      cursor: 'pointer',
                      boxShadow: active ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {subjects.length > 1 && (
              <select
                value={effectiveSubjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                className="form-select"
                style={{ padding: '7px 36px 7px 12px', fontSize: '0.82rem', width: 'auto', minWidth: '132px', backgroundColor: '#ffffff' }}
              >
                <option value="all">All Subjects</option>
                {subjects.map((sub) => (
                  <option key={sub} value={sub}>{sub}</option>
                ))}
              </select>
            )}

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="form-select"
              style={{ padding: '7px 36px 7px 12px', fontSize: '0.82rem', width: 'auto', minWidth: '148px', backgroundColor: '#ffffff' }}
              aria-label="Sort examinations"
            >
              <option value="newest">Sort: Newest</option>
              <option value="submissions">Sort: Most Submissions</option>
              <option value="title">Sort: Title A–Z</option>
            </select>

            <input
              type="text"
              placeholder="Search exams..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="form-input"
              style={{ padding: '7px 12px', fontSize: '0.84rem', flex: '1 1 160px', minWidth: '150px', maxWidth: '210px', background: '#ffffff' }}
            />

            {/* Grid / Table View Toggle */}
            <div style={{ display: 'flex', background: '#f1f5f9', padding: '3px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                title="Grid View"
                style={{
                  border: 'none',
                  background: viewMode === 'grid' ? '#ffffff' : 'transparent',
                  color: viewMode === 'grid' ? '#0f172a' : '#64748b',
                  padding: '5px 8px',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  boxShadow: viewMode === 'grid' ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                title="Compact Table View"
                style={{
                  border: 'none',
                  background: viewMode === 'table' ? '#ffffff' : 'transparent',
                  color: viewMode === 'table' ? '#0f172a' : '#64748b',
                  padding: '5px 8px',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  boxShadow: viewMode === 'table' ? '0 1px 2px rgba(0,0,0,0.08)' : 'none',
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
              </button>
            </div>
          </div>
        )}
      </div>

      {actionError && (
        <div style={{
          marginBottom: '16px',
          padding: '10px 14px',
          borderRadius: '10px',
          background: '#fff1f2',
          border: '1px solid #fecdd3',
          color: '#be123c',
          fontSize: '0.84rem',
          fontWeight: 600,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }}>
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError('')}
            style={{ border: 'none', background: 'none', color: '#be123c', fontWeight: 700, cursor: 'pointer' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {visibleExams.length === 0 ? (
        <div className="glass-card-static" style={{ textAlign: 'center', padding: '60px 20px', borderRadius: '20px' }}>
          <div style={{ fontSize: '3rem', marginBottom: '16px' }}>📝</div>
          <h3 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', marginBottom: '8px' }}>
            No Exams Created Yet
          </h3>
          <p style={{ color: '#64748b', marginBottom: '24px', maxWidth: '420px', margin: '0 auto 24px' }}>
            Create your first coding, theory, or hybrid examination paper to evaluate students.
          </p>
          <Link href="/dashboard/teacher/create-exam" className="btn btn-primary btn-md">
            Create Your First Exam →
          </Link>
        </div>
      ) : filteredExams.length === 0 ? (
        <div className="glass-card-static" style={{ textAlign: 'center', padding: '44px 20px', borderRadius: '16px' }}>
          <p style={{ color: '#475569', fontWeight: 600, marginBottom: '12px' }}>
            No examinations match the current filters.
          </p>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('all');
              setSubjectFilter('all');
            }}
          >
            Reset Filters
          </button>
        </div>
      ) : viewMode === 'table' ? (
        <div className="glass-card-static" style={{ padding: 0, overflowX: 'auto', border: '1px solid #e2e8f0' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.88rem' }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                <th style={{ padding: '12px 16px' }}>Examination</th>
                <th style={{ padding: '12px 12px' }}>Subject</th>
                <th style={{ padding: '12px 12px' }}>Status</th>
                <th style={{ padding: '12px 12px' }}>Specs</th>
                <th style={{ padding: '12px 12px' }}>Submissions</th>
                <th style={{ padding: '12px 16px', textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredExams.map((exam) => {
                const subStyle = getSubjectStyling(exam.subject);
                const cleanTitle = exam.title?.replace(/^\[(Coding Practical|Hybrid Assessment|Theory MCQ)\]\s*/i, '');
                return (
                  <tr key={exam.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '14px 16px', maxWidth: '340px' }}>
                      <Link href={`/dashboard/teacher/exam/${exam.id}`} style={{ fontWeight: 700, color: '#0f172a', display: 'block', marginBottom: '2px' }}>
                        {cleanTitle}
                      </Link>
                      <span style={{ fontSize: '0.78rem', color: '#64748b', display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                        {exam.description || 'No description'}
                      </span>
                    </td>
                    <td style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                      <span className="badge-subject" style={{ background: subStyle.bg, color: subStyle.color, borderColor: subStyle.border }}>
                        {subStyle.label}
                      </span>
                    </td>
                    <td style={{ padding: '14px 12px', whiteSpace: 'nowrap' }}>
                      <span className={`badge-status ${exam.is_published ? 'badge-published' : 'badge-draft'}`}>
                        {exam.is_published ? 'Published' : 'Draft'}
                      </span>
                    </td>
                    <td style={{ padding: '14px 12px', whiteSpace: 'nowrap', color: '#475569', fontSize: '0.82rem' }}>
                      {exam.duration_minutes}m • {exam.total_marks} pts
                    </td>
                    <td style={{ padding: '14px 12px', whiteSpace: 'nowrap', fontWeight: 700, color: '#0f172a' }}>
                      {exam.submission_count || 0}
                    </td>
                    <td style={{ padding: '14px 16px', whiteSpace: 'nowrap', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                        <Link
                          href={`/dashboard/teacher/results/${exam.id}`}
                          className="btn btn-sm"
                          style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', padding: '4px 10px', fontSize: '0.76rem', fontWeight: 700, borderRadius: '6px' }}
                        >
                          Results →
                        </Link>
                        <Link
                          href={`/dashboard/teacher/exam/${exam.id}`}
                          className="btn btn-ghost btn-sm"
                          style={{ border: '1px solid #e2e8f0', padding: '4px 10px', fontSize: '0.76rem', fontWeight: 600, borderRadius: '6px' }}
                        >
                          Edit
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleQuickClone(exam.id)}
                          disabled={cloningId === exam.id}
                          className="btn btn-ghost btn-sm"
                          style={{ border: '1px solid #e2e8f0', padding: '4px 10px', fontSize: '0.76rem', fontWeight: 600, borderRadius: '6px' }}
                        >
                          {cloningId === exam.id ? '...' : 'Copy'}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="exam-grid">
          {filteredExams.map((exam) => (
            <ExamCard
              key={exam.id}
              exam={exam}
              role="teacher"
              href={`/dashboard/teacher/exam/${exam.id}`}
              onDeleted={handleDeletedExam}
            />
          ))}
        </div>
      )}
    </section>
  );
}
