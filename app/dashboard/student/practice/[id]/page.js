'use client';

import { useState, useEffect, use } from 'react';
import { createClient } from '@/lib/supabase/client';
import Link from 'next/link';
import CodeEditor from '@/components/CodeEditor';
import { LANGUAGE_STARTER_TEMPLATES } from '@/lib/code-harness';

export default function PracticeIDEPage({ params }) {
  const unwrappedParams = use(params);
  const qId = unwrappedParams.id;
  
  const [supabase] = useState(() => createClient());
  const [question, setQuestion] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [showSolution, setShowSolution] = useState(false);
  
  const [userId, setUserId] = useState(null);

  useEffect(() => {
    let active = true;
    async function fetchQuestion() {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (active) setUserId(user?.id);

        const { data, error: fetchErr } = await supabase
          .from('question_bank')
          .select('*')
          .eq('id', qId)
          .single();

        if (fetchErr) throw fetchErr;
        if (!active) return;
        const isCodingQuestion = data.question_type === 'coding' || data.question_type === 'project';
        const resolvedLang = data.options?.language || 'javascript';
        setQuestion(data);
        setCode(
          isCodingQuestion
            ? (data.starter_code || LANGUAGE_STARTER_TEMPLATES[resolvedLang] || '// Write your solution here')
            : ''
        );
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    }
    fetchQuestion();
    return () => {
      active = false;
    };
  }, [qId, supabase]);

  const activeLanguage = question?.options?.language || 'javascript';

  const handleSubmit = async () => {
    setSubmitting(true);
    setFeedback({ type: 'loading', message: 'Running tests...' });
    
    try {
      let isCorrect = false;
      let runtime = null;
      let memoryMb = null;
      let resultMsg = '';

      if (question.question_type === 'coding' || question.question_type === 'project') {
        const testCasesList = Array.isArray(question.test_cases) ? question.test_cases : [];
        const hasTestCases = testCasesList.length > 0;
        const payload = {
          code,
          language: activeLanguage,
          test_cases: testCasesList
        };
        
        const res = await fetch('/api/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        
        const data = await res.json();
        
        if (!res.ok || data.error) {
          isCorrect = false;
          resultMsg = data.error || `Execution failed (${res.status})`;
          setFeedback({
            type: 'error',
            message: resultMsg,
            runtime: typeof data.runtime_ms === 'number' ? data.runtime_ms : null,
            memoryMb: typeof data.memory_mb === 'number' ? data.memory_mb : null,
          });
        } else if (!hasTestCases) {
          if (typeof data.runtime_ms === 'number') runtime = data.runtime_ms;
          if (typeof data.memory_mb === 'number') memoryMb = data.memory_mb;
          resultMsg = data.output
            ? `No automated test cases are configured for this problem yet.\nOutput:\n${data.output}`
            : 'Syntax & compile check passed cleanly. No automated test cases are configured for this problem yet — compare with the reference solution below.';
          setFeedback({
            type: 'info',
            message: resultMsg,
            runtime,
            memoryMb,
          });
        } else {
          isCorrect = data.passed === data.total && data.total > 0;
          resultMsg = `Passed ${data.passed}/${data.total} test cases.`;
          if (typeof data.runtime_ms === 'number') runtime = data.runtime_ms;
          if (typeof data.memory_mb === 'number') memoryMb = data.memory_mb;
          if (data.failed_tests && data.failed_tests.length > 0) {
            resultMsg += `\nFailed on input: ${data.failed_tests[0].input}\nExpected: ${data.failed_tests[0].expected_output}\nGot: ${data.failed_tests[0].actual_output}`;
          }
          setFeedback({
            type: isCorrect ? 'success' : 'error',
            message: resultMsg,
            runtime,
            memoryMb,
          });
        }
      } else if (question.question_type === 'mcq') {
        if (!code || !code.trim()) {
          throw new Error('Please select an option before submitting.');
        }
        const expectedOpt = question.correct_answer ? String(question.correct_answer).trim().toLowerCase() : '';
        isCorrect = Boolean(expectedOpt) && code.trim().toLowerCase() === expectedOpt;
        resultMsg = expectedOpt ? (isCorrect ? 'Correct answer!' : 'Incorrect answer.') : 'No answer key configured.';
        setFeedback({
          type: isCorrect ? 'success' : 'error',
          message: resultMsg,
          runtime,
          memoryMb
        });
      } else {
        if (!code || !code.trim()) {
          throw new Error('Please enter your answer before submitting.');
        }
        const expectedShort = question.correct_answer ? String(question.correct_answer).trim().toLowerCase() : '';
        isCorrect = Boolean(expectedShort) && code.trim().toLowerCase() === expectedShort;
        resultMsg = expectedShort ? (isCorrect ? 'Correct answer!' : 'Incorrect answer.') : 'No model answer configured.';
        setFeedback({
          type: isCorrect ? 'success' : 'error',
          message: resultMsg,
          runtime,
          memoryMb
        });
      }

      // Record attempt only when graded by test cases, MCQ, or short answer
      const isUngradedPractice =
        (question.question_type === 'coding' || question.question_type === 'project') &&
        (!Array.isArray(question.test_cases) || question.test_cases.length === 0);

      if (userId && !isUngradedPractice) {
        const { error: insertErr } = await supabase.from('practice_attempts').insert([{
          student_id: userId,
          question_id: qId,
          code_submitted: code,
          is_correct: isCorrect,
          runtime_ms: runtime || 0
        }]);
        if (insertErr) {
          console.warn('Could not save practice attempt:', insertErr.message);
        }
      }

    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <div style={{ padding: '40px' }}>Loading environment...</div>;
  if (error) return <div style={{ padding: '40px', color: 'red' }}>{error}</div>;
  if (!question) return <div style={{ padding: '40px' }}>Question not found.</div>;

  return (
    <div style={{ minHeight: 'calc(100vh - 70px)', display: 'flex', flexDirection: 'column', background: '#0f172a', flex: 1 }}>
      
      {/* Header */}
      <div style={{ padding: '12px 20px', background: '#1e293b', borderBottom: '1px solid #334155', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
          <Link href="/dashboard/student/practice" style={{ color: '#94a3b8', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }} className="hover-text-white">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>
            <span>Back to Problems</span>
          </Link>
          <span style={{ color: '#cbd5e1', fontWeight: 600 }}>{question.subject || 'General'}</span>
          <span style={{ 
            background: question.difficulty?.toLowerCase() === 'easy' ? '#166534' : (question.difficulty?.toLowerCase() === 'hard' ? '#991b1b' : '#92400e'),
            color: question.difficulty?.toLowerCase() === 'easy' ? '#dcfce7' : (question.difficulty?.toLowerCase() === 'hard' ? '#fee2e2' : '#fef3c7'),
            padding: '2px 8px', borderRadius: '12px', fontSize: '0.8rem', fontWeight: 700,
            display: 'inline-flex', alignItems: 'center', gap: '4px',
          }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
            <span>{question.difficulty || 'Medium'}</span>
          </span>
        </div>
        <div>
          <button 
            onClick={handleSubmit} 
            disabled={submitting}
            style={{ 
              background: '#10b981', color: '#fff', border: 'none', padding: '8px 24px', 
              borderRadius: '8px', fontWeight: 700, cursor: 'pointer',
              opacity: submitting ? 0.7 : 1
            }}
          >
            {submitting ? 'Running...' : ((question.question_type === 'coding' || question.question_type === 'project') ? 'Submit Code' : 'Submit Answer')}
          </button>
        </div>
      </div>

      {/* Split Pane Container */}
      <div className="practice-split-layout">
        
        {/* Left Pane: Description */}
        <div
          className="practice-pane-left"
          style={{
            flex: (question.question_type === 'coding' || question.question_type === 'project') ? '0 0 auto' : 1,
            width: (question.question_type === 'coding' || question.question_type === 'project') ? undefined : '100%',
            borderRight: (question.question_type === 'coding' || question.question_type === 'project') ? undefined : 'none',
            display: 'flex',
            justifyContent: (question.question_type === 'coding' || question.question_type === 'project') ? 'flex-start' : 'center',
          }}
        >
          <div style={{ width: '100%', maxWidth: (question.question_type === 'coding' || question.question_type === 'project') ? '100%' : '800px' }}>
          {(() => {
            const rawText = String(question.question || '');
            const splitIdx = rawText.indexOf('\n\n');
            if (splitIdx !== -1 && splitIdx < 120) {
              return (
                <>
                  <h1 style={{ fontSize: '1.6rem', fontWeight: 800, marginBottom: '12px', color: '#0f172a', lineHeight: 1.3 }}>
                    {rawText.slice(0, splitIdx).trim()}
                  </h1>
                  <p style={{ fontSize: '1.02rem', color: '#334155', lineHeight: 1.65, marginBottom: '24px', whiteSpace: 'pre-wrap' }}>
                    {rawText.slice(splitIdx + 2).trim()}
                  </p>
                </>
              );
            }
            return (
              <h1 style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '24px', color: '#0f172a', lineHeight: 1.4, whiteSpace: 'pre-wrap' }}>
                {rawText}
              </h1>
            );
          })()}
          
          {question.question_type === 'mcq' && (
            <div style={{ marginBottom: '24px', maxWidth: '800px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: '#334155', marginBottom: '16px' }}>Select an Option:</h3>
              <ul style={{ listStyleType: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {(question.options || []).map((opt, i) => {
                  const isSelected = code === opt;
                  return (
                    <li className={!isSelected ? "mcq-option" : ""} key={i} 
                      onClick={() => setCode(opt)}
                      style={{ 
                        padding: '16px', 
                        background: isSelected ? '#ecfdf5' : '#f8fafc', 
                        border: `2px solid ${isSelected ? '#059669' : '#e2e8f0'}`, 
                        borderRadius: '12px', 
                        cursor: 'pointer',
                        transition: 'all 0.2s',
                        boxShadow: isSelected ? '0 4px 12px rgba(5,150,105,0.12)' : 'none',
                        display: 'flex',
                        alignItems: 'center'
                      }}
                    >
                      <span style={{ 
                        display: 'flex', justifyContent: 'center', alignItems: 'center',
                        width: '28px', height: '28px', borderRadius: '50%', 
                        background: isSelected ? '#059669' : '#cbd5e1', 
                        color: '#fff', fontWeight: 700, marginRight: '16px', flexShrink: 0,
                      }}>
                        {String.fromCharCode(65 + i)}
                      </span>
                      <span style={{ fontSize: '1.05rem', color: isSelected ? '#065f46' : '#334155', fontWeight: isSelected ? 600 : 400 }}>
                        {opt}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {question.question_type === 'short_answer' && (
            <div style={{ marginBottom: '24px', maxWidth: '800px' }}>
              <label htmlFor="practiceShortAnswer" style={{ display: 'block', fontSize: '1rem', fontWeight: 600, color: '#334155', marginBottom: '10px' }}>
                Your Answer:
              </label>
              <textarea
                id="practiceShortAnswer"
                rows={4}
                className="form-textarea"
                placeholder="Type your answer here..."
                value={code}
                onChange={(e) => setCode(e.target.value)}
                style={{ width: '100%', fontSize: '1rem' }}
              />
            </div>
          )}

          {feedback && (
            <div style={{ 
              marginTop: '32px', padding: '16px', borderRadius: '8px',
              background: feedback.type === 'success' ? '#dcfce7' : (feedback.type === 'error' ? '#fee2e2' : (feedback.type === 'info' ? '#f0fdf4' : '#f1f5f9')),
              color: feedback.type === 'success' ? '#166534' : (feedback.type === 'error' ? '#991b1b' : (feedback.type === 'info' ? '#065f46' : '#334155')),
              border: `1px solid ${feedback.type === 'success' ? '#bbf7d0' : (feedback.type === 'error' ? '#fecaca' : (feedback.type === 'info' ? '#a7f3d0' : '#cbd5e1'))}`
            }}>
              <h4 style={{ margin: '0 0 8px 0', fontWeight: 700, fontSize: '1.1rem', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  {feedback.type === 'success' ? (
                    <><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>Success!</span></>
                  ) : feedback.type === 'error' ? (
                    <><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg><span>Wrong Answer</span></>
                  ) : feedback.type === 'info' ? (
                    <><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg><span>Syntax & Runtime Check</span></>
                  ) : (
                    <><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg><span>Running...</span></>
                  )}
                </span>
                {typeof feedback.runtime === 'number' && (
                  <span style={{ fontSize: '0.85rem', background: '#ecfdf5', color: '#059669', padding: '4px 10px', borderRadius: '16px', border: '1px solid #a7f3d0', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>Runtime: {feedback.runtime}ms
                    {typeof feedback.memoryMb === 'number' && (
                      <>
                        &nbsp;|&nbsp; <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"></path></svg>Memory: {feedback.memoryMb}MB
                      </>
                    )}
                  </span>
                )}
              </h4>
              <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'monospace', fontSize: '0.9rem' }}>
                {feedback.message}
              </pre>
            </div>
          )}

          {(question.question_type === 'coding' || question.question_type === 'project') && question.correct_answer && (
            <div style={{ marginTop: '20px' }}>
              <button
                type="button"
                onClick={() => setShowSolution((prev) => !prev)}
                className="btn btn-ghost btn-sm"
                style={{ border: '1px solid #cbd5e1', color: '#334155', fontWeight: 600 }}
              >
                {showSolution ? 'Hide Reference Solution' : '💡 Show Reference Solution'}
              </button>
              {showSolution && (
                <pre style={{ marginTop: '12px', padding: '14px', borderRadius: '10px', background: '#0f172a', color: '#4ade80', fontSize: '0.82rem', overflowX: 'auto', lineHeight: 1.55 }}>
                  {question.correct_answer}
                </pre>
              )}
            </div>
          )}
          </div>
        </div>

        {(question.question_type === 'coding' || question.question_type === 'project') && (
        <>
        {/* Right Pane: Code Editor */}
        <div className="practice-pane-right" style={{ flex: '1', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ background: '#1e293b', padding: '8px 16px', color: '#94a3b8', fontSize: '0.85rem', borderBottom: '1px solid #334155' }}>
            Editor ({(question.question_type === 'coding' || question.question_type === 'project') ? activeLanguage : 'Text'})
          </div>
          <div style={{ flex: 1, overflow: 'hidden' }}>
            <CodeEditor
              initialCode={code}
              starterCode={question.starter_code || LANGUAGE_STARTER_TEMPLATES[activeLanguage] || ''}
              testCases={question.test_cases || []}
              language={activeLanguage}
              onChange={setCode}
            />
          </div>
        </div>
        </>
        )}

      </div>

      <style dangerouslySetInnerHTML={{__html: `
        .hover-text-white:hover { color: #ffffff !important; }
        .mcq-option:hover { border-color: #6ee7b7 !important; background-color: #f0fdf4 !important; transform: translateY(-1px); box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05); }
      `}} />
    </div>
  );
}
