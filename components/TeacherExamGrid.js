'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import ExamCard from '@/components/ExamCard';

export default function TeacherExamGrid({ exams = [] }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'published' | 'draft'
  const [subjectFilter, setSubjectFilter] = useState('all');

  const subjects = useMemo(() => {
    const set = new Set();
    exams.forEach((e) => {
      if (e.subject) set.add(e.subject);
    });
    return Array.from(set);
  }, [exams]);

  const publishedCount = useMemo(
    () => exams.filter((e) => e.is_published).length,
    [exams]
  );
  const draftCount = exams.length - publishedCount;

  const filteredExams = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return exams.filter((exam) => {
      if (statusFilter === 'published' && !exam.is_published) return false;
      if (statusFilter === 'draft' && exam.is_published) return false;
      if (subjectFilter !== 'all' && exam.subject !== subjectFilter) return false;
      if (q) {
        const hay = `${exam.title || ''} ${exam.description || ''} ${exam.subject || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [exams, searchQuery, statusFilter, subjectFilter]);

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
            {filteredExams.length === exams.length
              ? `${exams.length} Total`
              : `${filteredExams.length} of ${exams.length}`}
          </span>
        </div>

        {exams.length > 0 && (
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', background: '#f1f5f9', padding: '4px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              {[
                { key: 'all', label: `All (${exams.length})` },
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
                      padding: '6px 12px',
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
                value={subjectFilter}
                onChange={(e) => setSubjectFilter(e.target.value)}
                className="form-select"
                style={{ padding: '7px 40px 7px 14px', fontSize: '0.82rem', width: 'auto', minWidth: '140px', backgroundColor: '#ffffff' }}
              >
                <option value="all">All Subjects</option>
                {subjects.map((sub) => (
                  <option key={sub} value={sub}>{sub}</option>
                ))}
              </select>
            )}

            <input
              type="text"
              placeholder="Search exams..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="form-input"
              style={{ padding: '7px 12px', fontSize: '0.85rem', flex: '1 1 180px', minWidth: '160px', maxWidth: '240px', background: '#ffffff' }}
            />
          </div>
        )}
      </div>

      <div className="exam-grid">
        {exams.length === 0 ? (
          <div className="glass-card-static" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '60px 20px', borderRadius: '20px' }}>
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
          <div className="glass-card-static" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '44px 20px', borderRadius: '16px' }}>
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
        ) : (
          filteredExams.map((exam) => (
            <ExamCard
              key={exam.id}
              exam={exam}
              role="teacher"
              href={`/dashboard/teacher/exam/${exam.id}`}
            />
          ))
        )}
      </div>
    </section>
  );
}
