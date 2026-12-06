import Link from 'next/link';

export default function Home() {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: '#ffffff' }}>
      {/* Top Navigation */}
      <header style={{ 
        position: 'sticky', 
        top: 0, 
        zIndex: 50, 
        background: '#ffffff', 
        borderBottom: '1px solid #eaecf0',
        boxShadow: '0 1px 3px rgba(0,0,0,0.02)'
      }}>
        <div style={{ 
          maxWidth: '1200px', 
          margin: '0 auto', 
          padding: '16px 24px', 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between' 
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '32px' }}>
            <Link href="/" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span style={{ 
                fontSize: '1.25rem', 
                background: '#ecfdf5', 
                border: '1px solid #a7f3d0',
                padding: '4px 8px', 
                borderRadius: '8px', 
                color: '#059669',
                display: 'flex' 
              }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
              </span>
              <span style={{ fontSize: '1.35rem', fontWeight: 800, letterSpacing: '-0.02em', color: '#0f172a' }}>
                Exam<span style={{ color: '#059669' }}>Guard</span>
              </span>
            </Link>
          </div>

          <nav className="landing-nav-links" aria-label="Landing Navigation">
            <a href="#features" className="landing-nav-link">Features</a>
            <a href="#proctor-preview" className="landing-nav-link">AI Proctoring</a>
            <a href="#workflow" className="landing-nav-link">Workflow</a>
          </nav>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <Link href="/login" className="btn btn-ghost btn-sm" style={{ fontWeight: 600 }}>
              Login
            </Link>
            <Link href="/signup" className="btn btn-primary btn-sm" style={{ fontWeight: 600 }}>
              Sign up
            </Link>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="landing-page" style={{ flex: 1 }}>
        {/* Hero Section */}
        <section className="hero-section">
          <div className="hero-badge">
            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
            </span>
            <span>The world&apos;s most secure online exam system</span>
          </div>

          <h1 className="hero-title">
            The Ultimate Platform for <br />
            <span style={{ color: '#059669' }}>AI-Proctored Online Exams</span>
          </h1>

          <p className="hero-subtitle">
            Empower educators and hiring managers with AI-proctored online testing, 
            keystroke telemetry, automated grading, and multi-sensor cheating prevention.
          </p>

          <div className="hero-actions">
            <Link href="/signup" className="btn btn-primary btn-lg" style={{ fontSize: '1.05rem', padding: '14px 32px' }}>
              Get started free →
            </Link>
            <Link href="/login" className="btn btn-ghost btn-lg" style={{ fontSize: '1.05rem', padding: '14px 32px' }}>
              Candidate Login
            </Link>
          </div>

          {/* Capability Strip */}
          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            alignItems: 'center',
            gap: '10px 22px',
            fontSize: '0.84rem',
            fontWeight: 600,
            color: '#475569',
            marginBottom: '44px'
          }}>
            {[
              'Multi-Language Code Execution',
              'Dual-Cam Sidecar',
              'Integrity Timeline',
              'Automated Grading',
            ].map((item) => (
              <span key={item} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#10b981' }} />
                {item}
              </span>
            ))}
          </div>

          {/* Product UI Preview Frame */}
          <div
            id="proctor-preview"
            style={{
              width: '100%',
              maxWidth: '1060px',
              marginBottom: '56px',
              background: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '18px',
              boxShadow: '0 20px 40px -15px rgba(15, 23, 42, 0.08)',
              overflow: 'hidden',
              textAlign: 'left',
            }}
          >
            {/* Browser Top Chrome */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 18px',
              background: '#f8fafc',
              borderBottom: '1px solid #e2e8f0',
              gap: '12px',
              flexWrap: 'wrap',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#fca5a5' }} />
                <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#fcd34d' }} />
                <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: '#6ee7b7' }} />
                <span style={{
                  marginLeft: '10px',
                  fontSize: '0.76rem',
                  fontWeight: 600,
                  color: '#64748b',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: '6px',
                  padding: '3px 12px',
                }}>
                  examguard.app/dashboard/student/exam/live
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  color: '#047857',
                  background: '#ecfdf5',
                  border: '1px solid #a7f3d0',
                  padding: '4px 10px',
                  borderRadius: '999px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}>
                  <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#10b981' }} />
                  Webcam Focused
                </span>
                <span style={{
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  color: '#0369a1',
                  background: '#f0f9ff',
                  border: '1px solid #bae6fd',
                  padding: '4px 10px',
                  borderRadius: '999px',
                }}>
                  Sidecar Linked
                </span>
                <span style={{
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  color: '#065f46',
                  background: '#d1fae5',
                  padding: '4px 10px',
                  borderRadius: '999px',
                }}>
                  4/4 Test Cases Passed
                </span>
              </div>
            </div>

            {/* Split Workspace Preview */}
            <div className="landing-preview-grid" style={{ padding: '20px', background: '#ffffff' }}>
              {/* Left: Monaco IDE Mockup */}
              <div style={{
                background: '#0f172a',
                borderRadius: '12px',
                border: '1px solid #1e293b',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}>
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 14px',
                  background: '#1e293b',
                  borderBottom: '1px solid #334155',
                  fontSize: '0.76rem',
                  color: '#cbd5e1',
                  fontWeight: 600,
                }}>
                  <span>solution.js • JavaScript (Node.js)</span>
                  <span style={{ color: '#34d399', fontWeight: 700 }}>● Auto-Saved</span>
                </div>
                <pre style={{
                  margin: 0,
                  padding: '16px',
                  fontSize: '0.8rem',
                  lineHeight: 1.65,
                  color: '#e2e8f0',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  overflowX: 'auto',
                }}>{`function twoSum(nums, target) {
  const seen = new Map();
  for (let i = 0; i < nums.length; i++) {
    const need = target - nums[i];
    if (seen.has(need)) return [seen.get(need), i];
    seen.set(nums[i], i);
  }
}`}</pre>
                <div style={{
                  marginTop: 'auto',
                  padding: '10px 14px',
                  background: 'rgba(16, 185, 129, 0.12)',
                  borderTop: '1px solid rgba(16, 185, 129, 0.25)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: '0.78rem',
                  color: '#6ee7b7',
                  fontWeight: 700,
                }}>
                  <span>✓ All Visible &amp; Hidden Assertions Verified</span>
                  <span style={{ color: '#94a3b8', fontWeight: 600 }}>24ms</span>
                </div>
              </div>

              {/* Right: Proctor Shield Telemetry Panel */}
              <div style={{
                background: '#f8fafc',
                borderRadius: '12px',
                border: '1px solid #e2e8f0',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                gap: '14px',
              }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#0f172a' }}>
                      AI Proctor Shield
                    </span>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#059669', background: '#ecfdf5', padding: '2px 8px', borderRadius: '999px', border: '1px solid #a7f3d0' }}>
                      100% Integrity
                    </span>
                  </div>

                  <div style={{ display: 'grid', gap: '9px' }}>
                    {[
                      { label: 'Face & Gaze Tracking', status: 'Centered (1 Face)', color: '#059669', bg: '#ecfdf5' },
                      { label: 'Mobile Desk Sidecar', status: 'Heartbeat Active', color: '#0284c7', bg: '#f0f9ff' },
                      { label: 'Tab Switch & Focus Lock', status: '0 Violations Logged', color: '#059669', bg: '#ecfdf5' },
                      { label: 'Keystroke Rhythm Guard', status: 'Human Flow Verified', color: '#6d28d9', bg: '#f5f3ff' },
                    ].map((sensor) => (
                      <div key={sensor.label} style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '9px 12px',
                        background: '#ffffff',
                        borderRadius: '8px',
                        border: '1px solid #e2e8f0',
                        gap: '8px',
                      }}>
                        <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#334155' }}>{sensor.label}</span>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: sensor.color, background: sensor.bg, padding: '2px 8px', borderRadius: '6px', whiteSpace: 'nowrap' }}>
                          {sensor.status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{
                  fontSize: '0.76rem',
                  color: '#64748b',
                  borderTop: '1px solid #e2e8f0',
                  paddingTop: '10px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}>
                  <span>Encrypted Evidence Archive</span>
                  <span style={{ color: '#0f172a', fontWeight: 700 }}>Auto-Purge &gt;30d Ready</span>
                </div>
              </div>
            </div>
          </div>

          {/* 3 Core Pillars */}
          <div id="features" style={{ 
            display: 'grid', 
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', 
            gap: '28px', 
            width: '100%', 
            textAlign: 'left'
          }}>
            {/* Pillar 1 */}
            <div style={{ 
              padding: '32px', 
              background: '#ffffff', 
              border: '1px solid #e2e8f0', 
              borderRadius: '16px',
              boxShadow: '0 1px 3px rgba(16, 24, 40, 0.05)'
            }}>
              <div style={{ 
                width: '44px', 
                height: '44px', 
                borderRadius: '10px', 
                background: '#ecfdf5', 
                color: '#059669', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center',
                fontSize: '1.25rem',
                marginBottom: '20px'
              }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>
              </div>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 700, color: '#0f172a', marginBottom: '10px' }}>
                Prepare an exam
              </h3>
              <p style={{ color: '#475569', fontSize: '0.938rem', lineHeight: 1.6 }}>
                Make online exam papers in seconds with an intuitive bulk question manager (JSON, CSV, or text). Set exact timers, multiple choice, and code challenges.
              </p>
            </div>

            {/* Pillar 2 */}
            <div style={{ 
              padding: '32px', 
              background: '#ffffff', 
              border: '1px solid #e2e8f0', 
              borderRadius: '16px',
              boxShadow: '0 1px 3px rgba(16, 24, 40, 0.05)'
            }}>
              <div style={{ 
                width: '44px', 
                height: '44px', 
                borderRadius: '10px', 
                background: '#e0f2fe', 
                color: '#0284c7', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center',
                fontSize: '1.25rem',
                marginBottom: '20px'
              }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>
              </div>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 700, color: '#0f172a', marginBottom: '10px' }}>
                Give access
              </h3>
              <p style={{ color: '#475569', fontSize: '0.938rem', lineHeight: 1.6 }}>
                Experience full control over who takes your tests and when they do it. Share exams with specific cohorts or batches, or require dual-angle mobile phone cameras.
              </p>
            </div>

            {/* Pillar 3 */}
            <div style={{ 
              padding: '32px', 
              background: '#ffffff', 
              border: '1px solid #e2e8f0', 
              borderRadius: '16px',
              boxShadow: '0 1px 3px rgba(16, 24, 40, 0.05)'
            }}>
              <div style={{ 
                width: '44px', 
                height: '44px', 
                borderRadius: '10px', 
                background: '#f5f3ff', 
                color: '#7c3aed', 
                display: 'flex', 
                alignItems: 'center', 
                justifyContent: 'center',
                fontSize: '1.25rem',
                marginBottom: '20px'
              }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>
              </div>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 700, color: '#0f172a', marginBottom: '10px' }}>
                Get insights
              </h3>
              <p style={{ color: '#475569', fontSize: '0.938rem', lineHeight: 1.6 }}>
                Access real-time results during tests and detailed audit timelines. Measure training impact, automated scoring accuracy, and candidate integrity scores.
              </p>
            </div>
          </div>
        </section>

        {/* Bottom Banner Card */}
        <section
          id="workflow"
          style={{ 
            marginTop: '60px', 
            padding: '48px 40px', 
            background: 'linear-gradient(135deg, #0f172a 0%, #064e3b 100%)', 
            border: '1px solid #065f46', 
            borderRadius: '20px',
            boxShadow: '0 20px 35px -12px rgba(15, 23, 42, 0.22)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '24px'
          }}
        >
          <div>
            <h2 style={{ fontSize: '1.75rem', fontWeight: 800, color: '#ffffff', marginBottom: '6px' }}>
              Create your online exam now
            </h2>
            <p style={{ color: '#cbd5e1', fontSize: '1rem', margin: 0 }}>
              Run tamper-proof coding &amp; theory assessments with AI proctoring in minutes.
            </p>
          </div>

          <Link
            href="/signup"
            className="btn btn-primary btn-lg"
            style={{ background: '#10b981', borderColor: '#10b981', color: '#ffffff', fontWeight: 700, padding: '14px 28px' }}
          >
            Get started →
          </Link>
        </section>
      </main>

      {/* Footer */}
      <footer style={{ 
        borderTop: '1px solid #eaecf0', 
        padding: '32px 24px', 
        background: '#ffffff',
        color: '#64748b', 
        fontSize: '0.875rem' 
      }}>
        <div style={{ maxWidth: '1200px', margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ fontWeight: 600, color: '#0f172a', display: 'flex', alignItems: 'center' }}>
            <svg width="16" height="16" style={{marginRight: '6px'}} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg> ExamGuard — Online Examination & Assessment Software
          </div>
          <div>© {new Date().getFullYear()} ExamGuard Inc. All rights reserved.</div>
        </div>
      </footer>
    </div>
  );
}
