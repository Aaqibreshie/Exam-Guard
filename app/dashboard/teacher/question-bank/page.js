'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { createClient } from '@/lib/supabase/client';
import { getSubjectStyling } from '@/lib/subject-helpers';
import { ConfirmModal, AlertModal } from '@/components/Modal';
import { autoDetectAndParse } from '@/lib/question-parser';
import {
  LANGUAGE_SAMPLE_TEST_CASES,
  LANGUAGE_STARTER_TEMPLATES,
} from '@/lib/code-harness';

export default function QuestionBankPage() {
  const [supabase] = useState(() => createClient());
  const [questions, setQuestions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [userId, setUserId] = useState(null);
  const [alertConfig, setAlertConfig] = useState({ isOpen: false, title: "", message: "", isError: false });
  const showAlert = (message, title = "Notification", isError = false) => setAlertConfig({ isOpen: true, title, message, isError });
  const [confirmConfig, setConfirmConfig] = useState({ isOpen: false, title: "", message: "", isDanger: false, onConfirm: null });

  // Form State
  const [showAddModal, setShowAddModal] = useState(false);
  const [qType, setQType] = useState('mcq');
  const [qText, setQText] = useState('');
  const [qOptions, setQOptions] = useState(['', '', '', '']);
  const [qAnswer, setQAnswer] = useState('');
  const [qPoints, setQPoints] = useState(1);
  const [qSubject, setQSubject] = useState('General');
  const [qLanguage, setQLanguage] = useState('javascript');
  const [qStarterCode, setQStarterCode] = useState(LANGUAGE_STARTER_TEMPLATES.javascript);
  const [qTestCases, setQTestCases] = useState(
    LANGUAGE_SAMPLE_TEST_CASES.javascript.map((tc) => ({ ...tc }))
  );
  const [addLoading, setAddLoading] = useState(false);

  // Filter, Search & Pagination State
  const [searchQuery, setSearchQuery] = useState('');
  const [filterSubject, setFilterSubject] = useState('all');
  const [filterType, setFilterType] = useState('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedQuestionId, setExpandedQuestionId] = useState(null);
  const PAGE_SIZE = 15;

  const availableSubjects = useMemo(() => {
    const set = new Set();
    questions.forEach((q) => {
      if (q.subject) set.add(q.subject);
    });
    return Array.from(set).sort();
  }, [questions]);

  const filteredQuestions = useMemo(() => {
    const qLower = searchQuery.trim().toLowerCase();
    return questions.filter((item) => {
      if (filterSubject !== 'all' && (item.subject || 'General') !== filterSubject) return false;
      if (filterType !== 'all') {
        const normalizedType = item.question_type === 'project' ? 'coding' : item.question_type;
        if (normalizedType !== filterType) return false;
      }
      if (qLower) {
        const hay = `${item.question || ''} ${item.subject || ''} ${item.correct_answer || ''}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });
  }, [questions, searchQuery, filterSubject, filterType]);

  const totalPages = Math.max(1, Math.ceil(filteredQuestions.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedQuestions = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredQuestions.slice(start, start + PAGE_SIZE);
  }, [filteredQuestions, safePage]);

  const fetchQuestions = useCallback(async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) setUserId(user.id);

      const { data, error: fetchErr } = await supabase
        .from('question_bank')
        .select('*')
        .order('created_at', { ascending: false });

      if (fetchErr) throw fetchErr;
      setQuestions(data || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [supabase]);

  useEffect(() => {
    fetchQuestions();
  }, [fetchQuestions]);
  // Bulk Import State
  const [creationMode, setCreationMode] = useState('single'); // 'single' | 'bulk'
  const [bulkInput, setBulkInput] = useState('');
  const [bulkLoading, setBulkLoading] = useState(false);

  const { bulkPreview, bulkParseError } = useMemo(() => {
    if (!bulkInput.trim()) return { bulkPreview: [], bulkParseError: '' };
    try {
      const items = autoDetectAndParse(bulkInput);
      return {
        bulkPreview: items,
        bulkParseError: items.length === 0 ? 'Could not detect any valid questions from the input.' : '',
      };
    } catch (err) {
      return { bulkPreview: [], bulkParseError: err.message || 'Invalid format.' };
    }
  }, [bulkInput]);

  const loadSampleTemplate = (format) => {
    if (format === 'coding') {
      setBulkInput(JSON.stringify([
        {
          "question": "Write a function `reverseArray(arr)` that returns a new array with elements in reversed order.",
          "type": "coding",
          "starter_code": "function reverseArray(arr) {\n  // Your code here\n  return arr.reverse();\n}",
          "test_cases": [
            { "input": "[1, 2, 3, 4, 5]", "expected": "[5, 4, 3, 2, 1]", "hidden": false }
          ],
          "points": 5,
          "subject": "JavaScript"
        }
      ], null, 2));
    } else if (format === 'json') {
      setBulkInput(JSON.stringify([
        {
          "question": "What is the primary role of the virtual DOM in React?",
          "type": "mcq",
          "options": ["Direct manipulation of native DOM nodes", "In-memory representation", "Node.js APIs", "MongoDB"],
          "answer": "In-memory representation",
          "points": 2,
          "subject": "MERN"
        }
      ], null, 2));
    } else if (format === 'csv') {
      setBulkInput("Question,OptionA,OptionB,OptionC,OptionD,CorrectAnswer,Points\nWhat command creates a Git branch?,git branch -new,git checkout -b,git switch -c,git branch --create,git checkout -b,2\nWhich middleware parses JSON?,express.urlencoded(),express.json(),bodyParser.text(),express.static(),express.json(),1");
    } else if (format === 'txt') {
      setBulkInput("1. What hook is used in React to manage state?\nA) useEffect\nB) useState\nC) useContext\nD) useReducer\nAnswer: B\nPoints: 1\n\n2. Explain what a closure is in JavaScript.\nCorrect Answer: A function that remembers its outer lexical environment.\nPoints: 2");
    }
  };

  const handleBulkImport = async () => {
    if (!bulkInput.trim()) return showAlert('Please enter question data', 'Input Required', true);
    setBulkLoading(true);
    try {
      let parsed = [];
      try {
        parsed = autoDetectAndParse(bulkInput);
        if (!parsed || parsed.length === 0) throw new Error("Could not detect any valid questions.");
      } catch (err) {
        throw new Error("Failed to parse format: " + err.message);
      }

      const toInsert = parsed.map((q, i) => {
        const effectiveSubject = q.subject || qSubject || 'General';
        const subjLower = effectiveSubject.toLowerCase();
        const codeStr = String(q.starter_code || '');
        let inferredLang = 'javascript';
        if (subjLower.includes('python') || /\bdef\s+[A-Za-z_]\w*\s*\(/.test(codeStr)) {
          inferredLang = 'python';
        } else if (subjLower.includes('java') && !subjLower.includes('javascript')) {
          inferredLang = 'java';
        } else if (subjLower.includes('c++') || subjLower.includes('cpp')) {
          inferredLang = 'cpp';
        } else if (subjLower.includes('rust')) {
          inferredLang = 'rust';
        }
        
        const isCodeType = q.question_type === 'coding' || q.question_type === 'project';
        const resolvedLang = q.options?.language || q.language || inferredLang;
        const finalOptions = isCodeType ? { language: resolvedLang } : (q.options || null);

        return {
          created_by: userId,
          question: q.question_text || `Imported Question ${i + 1}`,
          question_type: q.question_type || 'mcq',
          options: finalOptions,
          correct_answer: q.correct_answer || null,
          points: q.points || 1,
          subject: effectiveSubject,
          starter_code: q.starter_code || null,
          test_cases: q.test_cases || []
        };
      });

      const { error: insErr } = await supabase
        .from('question_bank')
        .insert(toInsert);

      if (insErr) throw insErr;
      
      showAlert(`Successfully imported ${toInsert.length} questions into the bank!`, 'Success');
      setBulkInput('');
      setShowAddModal(false);
      fetchQuestions();
    } catch (err) {
      showAlert(err.message, 'Error', true);
    } finally {
      setBulkLoading(false);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result;
      if (typeof content === 'string') {
        setBulkInput(content);
      }
    };
    reader.readAsText(file);
  };

  const resetForm = (lang = 'javascript') => {
    setEditingQuestion(null);
    setQType('mcq');
    setQText('');
    setQOptions(['', '', '', '']);
    setQAnswer('');
    setQPoints(1);
    setQSubject('General');
    setQLanguage(lang);
    setQStarterCode(LANGUAGE_STARTER_TEMPLATES[lang] || LANGUAGE_STARTER_TEMPLATES.javascript);
    setQTestCases(
      (LANGUAGE_SAMPLE_TEST_CASES[lang] || LANGUAGE_SAMPLE_TEST_CASES.javascript).map((tc) => ({ ...tc }))
    );
  };

  const buildQuestionPayload = () => {
    let finalOptions = null;
    let validTestCases = [];
    const trimmedAnswer = String(qAnswer ?? '').trim();

    if (qType === 'mcq') {
      const filledOptions = qOptions.map(o => o.trim()).filter(o => o !== '');
      if (filledOptions.length < 2) throw new Error("MCQ needs at least 2 options.");
      if (!trimmedAnswer || !filledOptions.includes(trimmedAnswer)) {
        throw new Error("Please select one of the provided options as the correct answer.");
      }
      finalOptions = filledOptions;
      setQAnswer(trimmedAnswer);
    } else if (qType === 'coding' || qType === 'project') {
      finalOptions = { language: qLanguage };
      validTestCases = qTestCases
        .map((tc, idx) => ({
          input: String(tc?.input ?? ''),
          expected_output: String(tc?.expected_output ?? tc?.expected ?? ''),
          description: tc?.description || `Test Case #${idx + 1}`,
          hidden: Boolean(tc?.hidden),
        }))
        .filter((tc) => tc.input.trim() || tc.expected_output.trim());
    }

    const isCodeType = qType === 'coding' || qType === 'project';
    return {
      question: qText.trim(),
      question_type: qType,
      options: finalOptions,
      correct_answer: qType === 'mcq' ? trimmedAnswer : (qType === 'short_answer' ? trimmedAnswer : null),
      points: parseInt(qPoints, 10) || 1,
      subject: qSubject.trim() || 'General',
      starter_code: isCodeType ? qStarterCode : null,
      test_cases: isCodeType ? validTestCases : [],
    };
  };

  const handleAddQuestion = async (e) => {
    e.preventDefault();
    setAddLoading(true);

    try {
      let resolvedUid = userId;
      if (!resolvedUid) {
        const { data: { user } } = await supabase.auth.getUser();
        resolvedUid = user?.id || null;
        if (resolvedUid) setUserId(resolvedUid);
      }
      if (!resolvedUid) throw new Error('Session expired. Please sign in again.');

      const newQ = {
        created_by: resolvedUid,
        ...buildQuestionPayload(),
      };

      const { error: insErr } = await supabase
        .from('question_bank')
        .insert([newQ]);

      if (insErr) throw insErr;

      setShowAddModal(false);
      resetForm();
      fetchQuestions();
    } catch (err) {
      showAlert(err.message, 'Error', true);
    } finally {
      setAddLoading(false);
    }
  };

  const [editingQuestion, setEditingQuestion] = useState(null);

  const startEdit = (q) => {
    setEditingQuestion(q);
    setQType(q.question_type);
    setQText(q.question);

    if (q.question_type === 'mcq') {
      const opts = Array.isArray(q.options) ? q.options : [];
      const padded = [...opts];
      while (padded.length < 4) padded.push('');
      setQOptions(padded);
    } else {
      setQOptions(['', '', '', '']);
    }

    if (q.question_type === 'coding' || q.question_type === 'project') {
      const lang = q.options?.language || 'javascript';
      const rawTests = Array.isArray(q.test_cases) ? q.test_cases : [];
      setQLanguage(lang);
      setQStarterCode(q.starter_code ?? LANGUAGE_STARTER_TEMPLATES[lang] ?? '');
      setQTestCases(
        rawTests.length > 0
          ? rawTests.map((tc, idx) => ({
              input: String(tc?.input ?? ''),
              expected_output: String(tc?.expected_output ?? tc?.expected ?? ''),
              description: tc?.description || `Test Case #${idx + 1}`,
              hidden: Boolean(tc?.hidden),
            }))
          : (LANGUAGE_SAMPLE_TEST_CASES[lang] || LANGUAGE_SAMPLE_TEST_CASES.javascript).map((tc) => ({ ...tc }))
      );
    } else {
      setQLanguage('javascript');
      setQStarterCode(LANGUAGE_STARTER_TEMPLATES.javascript);
      setQTestCases(LANGUAGE_SAMPLE_TEST_CASES.javascript.map((tc) => ({ ...tc })));
    }

    setQAnswer(q.correct_answer || '');
    setQPoints(q.points);
    setQSubject(q.subject || 'General');
    setShowAddModal(true);
    setCreationMode('single');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleUpdateQuestion = async (e) => {
    e.preventDefault();
    setAddLoading(true);
    try {
      const updatedQ = buildQuestionPayload();

      const { error: updErr, data: updData } = await supabase
        .from('question_bank')
        .update(updatedQ)
        .eq('id', editingQuestion.id)
        .select();

      if (updData && updData.length === 0) {
        showAlert("Warning: 0 rows were updated. You might not have permission to edit this question (e.g., if another teacher created it).", 'Permission Denied', true);
      }

      if (updErr) throw updErr;

      const updatedId = editingQuestion.id;
      setShowAddModal(false);
      resetForm();

      // Update state with exact DB return to avoid cache issues
      if (updData && updData.length > 0) {
        setQuestions(prev => prev.map(q => q.id === updatedId ? updData[0] : q));
      }
    } catch (err) {
      showAlert(err.message, 'Error', true);
    } finally {
      setAddLoading(false);
    }
  };

  const triggerDelete = (id) => {
    setConfirmConfig({
      isOpen: true,
      title: 'Remove Question',
      message: 'Remove this question from the bank? This action cannot be undone.',
      isDanger: true,
      onConfirm: async () => {
        setConfirmConfig(prev => ({ ...prev, isOpen: false }));
        try {
          const { error: delErr } = await supabase.from('question_bank').delete().eq('id', id);
          if (delErr) throw delErr;
          setQuestions(q => q.filter(item => item.id !== id));
        } catch (err) {
          showAlert(err.message, 'Error', true);
        }
      }
    });
  };

  return (
    <div className="dashboard-container">
      <div className="dashboard-header" style={{ marginBottom: '32px' }}>
        <div>
          <h1 className="dashboard-title" style={{ display: "flex", alignItems: "center", gap: "12px" }}><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: "#059669" }}><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg> Global Question Bank</h1>
          <p className="dashboard-subtitle">Manage reusable questions for all your future exams.</p>
        </div>
        <button
          className="btn btn-primary btn-md"
          onClick={() => {
            resetForm();
            setCreationMode('single');
            setShowAddModal(true);
          }}
        >
          ➕ Add to Bank
        </button>
      </div>

      {showAddModal && (
        <div className="glass-card-static" style={{ padding: '32px', marginBottom: '32px', borderLeft: '4px solid #059669' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '24px' }}>
            <h3 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>{editingQuestion ? <><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg> Edit Question</> : 'New Question'}</h3>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button 
                onClick={() => setCreationMode('single')} 
                className={`btn btn-sm ${creationMode === 'single' ? 'btn-primary' : 'btn-ghost'}`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg> Single Form
              </button>
              <button 
                onClick={() => setCreationMode('bulk')} 
                className={`btn btn-sm ${creationMode === 'bulk' ? 'btn-primary' : 'btn-ghost'}`}
              >
                <span style={{display:'inline-flex',alignItems:'center',gap:'6px'}}><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Bulk Import</span></span>
              </button>
              <button
                onClick={() => {
                  setShowAddModal(false);
                  resetForm();
                }}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
            </div>
          </div>
          
          {creationMode === 'bulk' ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.85rem', color: '#64748b' }}>Load Template:</span>
                <button type="button" onClick={() => loadSampleTemplate('coding')} className="btn btn-ghost btn-sm" style={{ padding: '4px 10px', fontSize: '0.8rem', background: '#ecfdf5', color: '#059669' }}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:'4px'}}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg><span>Coding JSON</span></span>
                </button>
                <button type="button" onClick={() => loadSampleTemplate('json')} className="btn btn-ghost btn-sm" style={{ padding: '4px 10px', fontSize: '0.8rem', background: '#f5f3ff', color: '#7c3aed' }}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:'4px'}}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="3"></circle></svg><span>MCQ JSON</span></span>
                </button>
                <button type="button" onClick={() => loadSampleTemplate('csv')} className="btn btn-ghost btn-sm" style={{ padding: '4px 10px', fontSize: '0.8rem', background: '#fffbeb', color: '#b45309' }}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:'4px'}}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg><span>CSV</span></span>
                </button>
                <button type="button" onClick={() => loadSampleTemplate('txt')} className="btn btn-ghost btn-sm" style={{ padding: '4px 10px', fontSize: '0.8rem', background: '#e0f2fe', color: '#0369a1' }}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:'4px'}}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg><span>Raw Text</span></span>
                </button>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <input type="file" accept=".json,.csv,.txt" onChange={handleFileUpload} className="form-input" style={{ padding: '8px' }} />
              </div>

              <textarea 
                className="form-input" 
                rows="12" 
                value={bulkInput} 
                onChange={e => setBulkInput(e.target.value)} 
                placeholder="Paste your JSON, CSV, or Raw Text questions here..."
                style={{ fontFamily: 'monospace', fontSize: '0.9rem' }}
              />

              {bulkParseError && (
                <div style={{ marginTop: '12px', padding: '12px 14px', borderRadius: '10px', background: '#fff1f2', border: '1px solid #fecdd3', color: '#be123c', fontSize: '0.85rem', fontWeight: 600 }}>
                  ⚠️ {bulkParseError}
                </div>
              )}

              {bulkPreview.length > 0 && (
                <div style={{ marginTop: '14px', padding: '14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                    <span style={{ fontSize: '0.85rem', padding: '3px 10px', borderRadius: '8px', background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontWeight: 700 }}>
                      ✨ {bulkPreview.length} Question{bulkPreview.length === 1 ? '' : 's'} Ready to Import
                    </span>
                    <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>
                      {bulkPreview.filter((q) => q.question_type === 'coding' || q.question_type === 'project').length} Coding • {bulkPreview.filter((q) => q.question_type === 'mcq').length} MCQ
                    </span>
                  </div>
                  <div style={{ maxHeight: '190px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {bulkPreview.slice(0, 30).map((q, idx) => (
                      <div key={idx} style={{ padding: '8px 12px', background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', fontSize: '0.83rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                          <span style={{ color: '#0f172a', fontWeight: 600, overflowWrap: 'anywhere' }}>
                            {idx + 1}. {q.question_text.split('\n')[0]}
                          </span>
                          <span style={{ flexShrink: 0, fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', background: '#ecfdf5', color: '#047857' }}>
                            {q.question_type.toUpperCase().replace('_', ' ')} • {q.points}pt
                          </span>
                        </div>
                        {q.subject && (
                          <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '3px' }}>
                            Subject: {q.subject}{q.correct_answer ? ' • Reference solution detected ✓' : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <button
                onClick={handleBulkImport}
                className="btn btn-primary"
                style={{ marginTop: '16px' }}
                disabled={bulkLoading || bulkPreview.length === 0}
              >
                {bulkLoading ? 'Importing...' : `Import ${bulkPreview.length || ''} Question${bulkPreview.length === 1 ? '' : 's'}`.trim()}
              </button>
            </div>
          ) : (
            <form onSubmit={editingQuestion ? handleUpdateQuestion : handleAddQuestion}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '20px', marginBottom: '20px' }}>
              <div className="form-group">
                <label className="form-label">Type</label>
                <select
                  className="form-select"
                  value={qType}
                  onChange={e => {
                    const nextType = e.target.value;
                    setQType(nextType);
                    setQAnswer('');
                  }}
                >
                  <option value="mcq">Multiple Choice</option>
                  <option value="short_answer">Short Answer</option>
                  <option value="coding">Live Coding (Multi-Language)</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Subject (e.g. Data Science)</label>
                <input className="form-input" value={qSubject} onChange={e => setQSubject(e.target.value)} required />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Question Text</label>
              <textarea className="form-input" rows="3" value={qText} onChange={e => setQText(e.target.value)} required />
            </div>

            {qType === 'mcq' && (
              <div style={{ display: 'grid', gap: '12px', marginBottom: '20px' }}>
                <label className="form-label">Options (Mark Correct)</label>
                {qOptions.map((opt, i) => (
                  <div key={i} style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                    <input 
                      type="radio" 
                      name="correct_ans"
                      checked={qAnswer === opt && opt !== ''}
                      onChange={() => setQAnswer(opt)}
                      disabled={!opt}
                    />
                    <input 
                      type="text" 
                      className="form-input" 
                      placeholder={`Option ${i+1}`}
                      value={opt}
                      onChange={e => {
                        const newOpts = [...qOptions];
                        newOpts[i] = e.target.value;
                        setQOptions(newOpts);
                        if (opt && qAnswer === opt) setQAnswer(e.target.value);
                      }}
                    />
                  </div>
                ))}
              </div>
            )}

            {qType === 'short_answer' && (
              <div className="form-group">
                <label className="form-label">Exact Correct Answer</label>
                <input className="form-input" value={qAnswer} onChange={e => setQAnswer(e.target.value)} required />
              </div>
            )}

            {(qType === 'coding' || qType === 'project') && (
              <div style={{ background: '#f8fafc', padding: '18px', borderRadius: '12px', border: '1px solid #e2e8f0', marginBottom: '20px' }}>
                <div className="form-group" style={{ maxWidth: '280px' }}>
                  <label className="form-label">Programming Language</label>
                  <select
                    className="form-select"
                    value={qLanguage}
                    onChange={(e) => {
                      const nextLang = e.target.value;
                      const prevStarter = LANGUAGE_STARTER_TEMPLATES[qLanguage] || '';
                      if (!qStarterCode.trim() || qStarterCode === prevStarter) {
                        setQStarterCode(LANGUAGE_STARTER_TEMPLATES[nextLang] || '');
                      }
                      const prevSamples = LANGUAGE_SAMPLE_TEST_CASES[qLanguage] || [];
                      if (
                        qTestCases.length === 0 ||
                        (qTestCases.length === prevSamples.length &&
                          qTestCases.every((tc, idx) =>
                            tc.input === prevSamples[idx]?.input &&
                            tc.expected_output === prevSamples[idx]?.expected_output
                          ))
                      ) {
                        setQTestCases((LANGUAGE_SAMPLE_TEST_CASES[nextLang] || []).map((tc) => ({ ...tc })));
                      }
                      setQLanguage(nextLang);
                    }}
                  >
                    <option value="javascript">JavaScript (Node.js)</option>
                    <option value="python">Python 3</option>
                    <option value="java">Java</option>
                    <option value="cpp">C++</option>
                    <option value="c">C</option>
                    <option value="rust">Rust</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Starter Code</label>
                  <textarea
                    className="form-input"
                    rows="5"
                    value={qStarterCode}
                    onChange={(e) => setQStarterCode(e.target.value)}
                    style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                  <label className="form-label" style={{ marginBottom: 0 }}>Test Cases ({qTestCases.length})</label>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setQTestCases([...qTestCases, { input: '', expected_output: '', description: `Test Case #${qTestCases.length + 1}`, hidden: false }])}
                  >
                    + Add Test Case
                  </button>
                </div>

                <div style={{ display: 'grid', gap: '10px' }}>
                  {qTestCases.map((tc, idx) => (
                    <div key={idx} style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#475569' }}>Test Case #{idx + 1}</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                          <label style={{ fontSize: '0.78rem', color: '#64748b', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={Boolean(tc.hidden)}
                              onChange={(e) => {
                                const updated = [...qTestCases];
                                updated[idx] = { ...updated[idx], hidden: e.target.checked };
                                setQTestCases(updated);
                              }}
                            />
                            Hidden
                          </label>
                          {qTestCases.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setQTestCases(qTestCases.filter((_, i) => i !== idx))}
                              style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600 }}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: '10px' }}>
                        <div>
                          <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginBottom: '2px' }}>Input / Args:</span>
                          <input
                            type="text"
                            className="form-input"
                            style={{ padding: '6px 10px', fontSize: '0.8rem', fontFamily: 'monospace' }}
                            value={tc.input ?? ''}
                            onChange={(e) => {
                              const updated = [...qTestCases];
                              updated[idx] = { ...updated[idx], input: e.target.value };
                              setQTestCases(updated);
                            }}
                          />
                        </div>
                        <div>
                          <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginBottom: '2px' }}>Expected Output:</span>
                          <input
                            type="text"
                            className="form-input"
                            style={{ padding: '6px 10px', fontSize: '0.8rem', fontFamily: 'monospace' }}
                            value={tc.expected_output ?? tc.expected ?? ''}
                            onChange={(e) => {
                              const updated = [...qTestCases];
                              updated[idx] = { ...updated[idx], expected_output: e.target.value };
                              setQTestCases(updated);
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="form-group" style={{ maxWidth: '200px' }}>
              <label className="form-label">Points</label>
              <input
                type="number"
                min="1"
                className="form-input"
                value={qPoints}
                onChange={e => setQPoints(e.target.value === '' ? '' : Math.max(1, parseInt(e.target.value, 10) || 1))}
                required
              />
            </div>

            <button type="submit" className="btn btn-primary" disabled={addLoading}>
              {addLoading ? 'Saving...' : (editingQuestion ? 'Update Question' : 'Save to Bank')}
            </button>
          </form>
          )}
        </div>
      )}

      {loading ? (
        <div style={{ textAlign: 'center', padding: '40px' }}>Loading Question Bank...</div>
      ) : error ? (
        <div style={{ color: 'red', padding: '20px', background: '#fee2e2', borderRadius: '12px' }}>{error}</div>
      ) : questions.length === 0 ? (
        <div className="glass-card-static" style={{ textAlign: 'center', padding: '60px 20px' }}>
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '24px' }}><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path><line x1="12" y1="11" x2="12" y2="17"></line><line x1="9" y1="14" x2="15" y2="14"></line></svg></div>
          <h3 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '8px' }}>Your Bank is Empty</h3>
          <p style={{ color: '#64748b' }}>Start adding questions here to reuse them across multiple exams.</p>
        </div>
      ) : (
        <>
          {/* Filter & Search Toolbar */}
          <div
            className="glass-card-static"
            style={{
              padding: '16px 20px',
              marginBottom: '20px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              {[
                { key: 'all', label: `All (${questions.length})` },
                { key: 'mcq', label: 'MCQ' },
                { key: 'short_answer', label: 'Short Answer' },
                { key: 'coding', label: 'Live Coding' },
              ].map((t) => {
                const active = filterType === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => {
                      setFilterType(t.key);
                      setCurrentPage(1);
                    }}
                    style={{
                      border: active ? '1px solid #059669' : '1px solid #e2e8f0',
                      background: active ? '#ecfdf5' : '#ffffff',
                      color: active ? '#059669' : '#475569',
                      fontWeight: active ? 700 : 600,
                      fontSize: '0.8rem',
                      padding: '6px 12px',
                      borderRadius: '8px',
                      cursor: 'pointer',
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}

              {availableSubjects.length > 1 && (
                <select
                  className="form-select"
                  value={filterSubject}
                  onChange={(e) => {
                    setFilterSubject(e.target.value);
                    setCurrentPage(1);
                  }}
                  style={{ width: 'auto', minWidth: '160px', padding: '7px 40px 7px 14px', fontSize: '0.82rem', backgroundColor: '#ffffff' }}
                >
                  <option value="all">All Subjects</option>
                  {availableSubjects.map((sub) => (
                    <option key={sub} value={sub}>{sub}</option>
                  ))}
                </select>
              )}
            </div>

            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                type="text"
                className="form-input"
                placeholder="Search questions or answers..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                style={{ width: 'min(100%, 250px)', minWidth: '180px', padding: '7px 12px', fontSize: '0.85rem', background: '#ffffff' }}
              />
              <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>
                Showing {paginatedQuestions.length} of {filteredQuestions.length}
              </span>
            </div>
          </div>

          {filteredQuestions.length === 0 ? (
            <div className="glass-card-static" style={{ textAlign: 'center', padding: '44px 20px' }}>
              <p style={{ color: '#475569', fontWeight: 600, marginBottom: '12px' }}>
                No questions match the current filters.
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setSearchQuery('');
                  setFilterSubject('all');
                  setFilterType('all');
                  setCurrentPage(1);
                }}
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '14px' }}>
              {paginatedQuestions.map(q => {
                const style = getSubjectStyling(q.subject);
                const isExpanded = expandedQuestionId === q.id;
                const isCodingItem = q.question_type === 'coding' || q.question_type === 'project';
                return (
                  <div key={q.id} className="glass-card" style={{ padding: '18px 20px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap' }}>
                          <span className="badge-subject" style={{ background: style.bg, color: style.color, borderColor: style.border }}>
                            {style.label}
                          </span>
                          <span className="badge-subject" style={{ fontSize: '0.75rem', background: '#f8fafc', color: '#475569' }}>
                            {q.question_type.toUpperCase().replace('_', ' ')}
                          </span>
                          {isCodingItem && q.options?.language && (
                            <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '999px', background: '#ecfdf5', color: '#059669', border: '1px solid #a7f3d0', fontWeight: 700 }}>
                              {q.options.language}
                            </span>
                          )}
                          <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 600 }}>{q.points} pts</span>
                        </div>
                        <h4
                          style={{
                            fontSize: '1.02rem',
                            color: '#0f172a',
                            fontWeight: 600,
                            margin: 0,
                            lineHeight: 1.45,
                            whiteSpace: 'pre-wrap',
                            overflowWrap: 'anywhere',
                            ...(isExpanded
                              ? {}
                              : {
                                  display: '-webkit-box',
                                  WebkitLineClamp: 3,
                                  WebkitBoxOrient: 'vertical',
                                  overflow: 'hidden',
                                }),
                          }}
                        >
                          {q.question}
                        </h4>
                      </div>
                      
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexShrink: 0 }}>
                        <button
                          type="button"
                          onClick={() => setExpandedQuestionId(isExpanded ? null : q.id)}
                          className="btn btn-ghost btn-sm"
                          style={{ fontSize: '0.78rem', padding: '6px 10px', color: '#475569', border: '1px solid #e2e8f0' }}
                        >
                          {isExpanded ? 'Hide Details' : 'Preview'}
                        </button>
                        <button onClick={() => startEdit(q)} className="btn btn-ghost" title="Edit" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '36px', height: '36px', padding: 0, borderRadius: '8px', color: '#64748b', transition: 'all 0.2s' }} onMouseEnter={e => e.currentTarget.style.color = '#059669'} onMouseLeave={e => e.currentTarget.style.color = '#64748b'}>
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg>
                        </button>
                        <button onClick={() => triggerDelete(q.id)} className="btn btn-ghost" title="Delete" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '36px', height: '36px', padding: 0, borderRadius: '8px', color: '#64748b', transition: 'all 0.2s' }} onMouseEnter={e => e.currentTarget.style.color = '#ef4444'} onMouseLeave={e => e.currentTarget.style.color = '#64748b'}>
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path></svg>
                        </button>
                      </div>
                    </div>

                    {isExpanded && (
                      <div style={{ marginTop: '14px', paddingTop: '14px', borderTop: '1px solid #e2e8f0', fontSize: '0.86rem', color: '#334155' }}>
                        {q.question_type === 'mcq' && Array.isArray(q.options) && (
                          <div style={{ display: 'grid', gap: '6px' }}>
                            {q.options.map((opt, idx) => {
                              const isCorrectOpt = String(opt) === String(q.correct_answer);
                              return (
                                <div
                                  key={idx}
                                  style={{
                                    padding: '6px 10px',
                                    borderRadius: '6px',
                                    background: isCorrectOpt ? '#ecfdf5' : '#f8fafc',
                                    border: `1px solid ${isCorrectOpt ? '#a7f3d0' : '#e2e8f0'}`,
                                    color: isCorrectOpt ? '#047857' : '#334155',
                                    fontWeight: isCorrectOpt ? 700 : 500,
                                  }}
                                >
                                  {isCorrectOpt ? '✓ ' : '• '}
                                  {opt}
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {q.question_type === 'short_answer' && (
                          <div>
                            <strong style={{ color: '#0f172a' }}>Expected Answer:</strong>{' '}
                            <span style={{ color: '#047857', fontWeight: 600 }}>{q.correct_answer || '—'}</span>
                          </div>
                        )}
                        {isCodingItem && (
                          <div style={{ display: 'grid', gap: '8px' }}>
                            <div>
                              <strong>Test Cases:</strong> {Array.isArray(q.test_cases) ? q.test_cases.length : 0}
                            </div>
                            {q.starter_code && (
                              <div>
                                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Starter Code:</div>
                                <pre style={{ margin: 0, padding: '10px', borderRadius: '8px', background: '#0f172a', color: '#e2e8f0', fontSize: '0.78rem', overflowX: 'auto' }}>
                                  {q.starter_code}
                                </pre>
                              </div>
                            )}
                            {q.correct_answer && (
                              <div>
                                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#047857', marginBottom: '4px' }}>Reference Code Solution:</div>
                                <pre style={{ margin: 0, padding: '10px', borderRadius: '8px', background: '#090d16', color: '#4ade80', fontSize: '0.78rem', overflowX: 'auto' }}>
                                  {q.correct_answer}
                                </pre>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {totalPages > 1 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', padding: '12px 4px' }}>
                  <span style={{ fontSize: '0.85rem', color: '#64748b' }}>
                    Page {safePage} of {totalPages}
                  </span>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={safePage <= 1}
                      onClick={() => {
                        setCurrentPage((p) => Math.max(1, p - 1));
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                    >
                      ← Previous
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={safePage >= totalPages}
                      onClick={() => {
                        setCurrentPage((p) => Math.min(totalPages, p + 1));
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                    >
                      Next →
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <AlertModal 
        isOpen={alertConfig.isOpen}
        title={alertConfig.title}
        message={alertConfig.message}
        isError={alertConfig.isError}
        onClose={() => setAlertConfig({ ...alertConfig, isOpen: false })}
      />
      <ConfirmModal
        isOpen={confirmConfig.isOpen}
        title={confirmConfig.title}
        message={confirmConfig.message}
        isDanger={confirmConfig.isDanger}
        onConfirm={confirmConfig.onConfirm}
        onCancel={() => setConfirmConfig({ ...confirmConfig, isOpen: false })}
        confirmText="Confirm"
      />
    </div>
  );
}
