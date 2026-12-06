'use client';

import { useState } from 'react';
import { AlertModal } from '@/components/Modal';

const FOOTER_TOPICS = {
  support: {
    title: 'ExamGuard Support',
    message: 'For proctoring issues, camera permission assistance, or submission disputes, contact your course instructor or platform administrator.',
  },
  docs: {
    title: 'Platform Documentation',
    message: 'Supported formats: JSON, CSV, and Plain Text imports; multi-language live coding (JavaScript, Python, Java, C++, C, Rust); dual-camera sidecar & anti-cheat telemetry.',
  },
  privacy: {
    title: 'Privacy & Proctoring Policy',
    message: 'Webcam analysis runs locally in your browser during active examinations. Violation events and optional sidecar snapshots are shared solely with your course instructor.',
  },
  terms: {
    title: 'Academic Integrity Terms',
    message: 'During monitored assessments, tab switching, copy/paste, devtools inspection, and obstructing the camera are automatically logged toward the configured warning limit.',
  },
};

export default function DashboardFooter() {
  const currentYear = new Date().getFullYear();
  const [activeTopic, setActiveTopic] = useState(null);

  return (
    <>
      <footer style={{
        marginTop: 'auto',
        padding: '28px 24px',
        background: 'transparent',
        borderTop: '1px solid #e2e8f0',
        color: '#64748b',
        fontSize: '0.875rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '16px'
      }}>
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '24px'
        }}>
          {/* Brand Area */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '24px',
              height: '24px',
              background: 'linear-gradient(135deg, #059669 0%, #10b981 100%)',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              boxShadow: '0 2px 8px rgba(16, 185, 129, 0.3)'
            }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
              </svg>
            </div>
            <span style={{ fontSize: '1.05rem', fontWeight: 800, letterSpacing: '-0.02em', color: '#0f172a' }}>
              Exam<span style={{ color: '#059669' }}>Guard</span>
            </span>
            <span style={{ margin: '0 8px', color: '#cbd5e1' }}>|</span>
            <span style={{ fontWeight: 500 }}>Secure Examination Platform</span>
          </div>

          {/* Info Links */}
          <div style={{ display: 'flex', gap: '20px', fontWeight: 500, flexWrap: 'wrap' }}>
            {[
              { key: 'support', label: 'Support' },
              { key: 'docs', label: 'Documentation' },
              { key: 'privacy', label: 'Privacy Policy' },
              { key: 'terms', label: 'Terms' },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTopic(FOOTER_TOPICS[item.key])}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  font: 'inherit',
                  color: '#64748b',
                  transition: 'color 0.2s',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.color = '#0f172a'; }}
                onMouseLeave={(e) => { e.currentTarget.style.color = '#64748b'; }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          paddingTop: '16px',
          borderTop: '1px dashed #e2e8f0'
        }}>
          <div>&copy; {currentYear} ExamGuard Inc. All rights reserved.</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%', background: '#10b981', boxShadow: '0 0 8px rgba(16, 185, 129, 0.6)' }}></span>
            <span style={{ fontWeight: 600, color: '#047857', fontSize: '0.8rem' }}>All Systems Operational</span>
          </div>
        </div>
      </footer>

      <AlertModal
        isOpen={Boolean(activeTopic)}
        title={activeTopic?.title || 'Information'}
        message={activeTopic?.message || ''}
        onClose={() => setActiveTopic(null)}
      />
    </>
  );
}
