'use client';

import { useState, useEffect, useRef, use } from 'react';
import { useRouter } from 'next/navigation';
import { AntiCheatMonitor } from '@/lib/anti-cheat';
import { createClient } from '@/lib/supabase/client';
import WebcamProctor from '@/components/WebcamProctor';
import { VISUAL_EVIDENCE_EVENTS, MAX_EVIDENCE_PER_SUBMISSION } from '@/lib/evidence-constants';
import CodeEditor from '@/components/CodeEditor';
import Link from 'next/link';
import { ConfirmModal, AlertModal } from '@/components/Modal';

export default function TakeExamPage({ params }) {
  const router = useRouter();
  const [supabase] = useState(() => createClient());
  const resolvedParams = use(params);
  const examId = resolvedParams.id;

  const [exam, setExam] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [answers, setAnswers] = useState({});
  const [submission, setSubmission] = useState(null);
  const [currentQuestion, setCurrentQuestion] = useState(0);
  const [timeLeft, setTimeLeft] = useState(null);
  const [warningCount, setWarningCount] = useState(0);
  const [showWarning, setShowWarning] = useState(false);
  const [warningMessage, setWarningMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCompleted, setIsCompleted] = useState(false);
  const [scoreData, setScoreData] = useState(null);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [alertConfig, setAlertConfig] = useState({ isOpen: false, title: '', message: '', isError: false });
  const showAlert = (message, title = 'Notification', isError = false) => setAlertConfig({ isOpen: true, title, message, isError });
  const [reviewData, setReviewData] = useState([]);
  const [reviewFilter, setReviewFilter] = useState('all'); // 'all' | 'correct' | 'incorrect'
  const [examStarted, setExamStarted] = useState(false);
  const [examLoadError, setExamLoadError] = useState('');
  const [user, setUser] = useState(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [startError, setStartError] = useState('');
  const [isStarting, setIsStarting] = useState(false);

  // Phone Sidecar State
  const [sidecarConnected, setSidecarConnected] = useState(false);
  const [showSidecarModal, setShowSidecarModal] = useState(false);
  const [originUrl, setOriginUrl] = useState('');

  // Pre-Exam Camera Readiness Check State
  const [cameraCheckStatus, setCameraCheckStatus] = useState('idle'); // 'idle' | 'checking' | 'granted' | 'denied'
  const [cameraCheckError, setCameraCheckError] = useState('');
  
  const antiCheatRef = useRef(null);
  const submissionRef = useRef(null);
  const examRef = useRef(exam);
  const isCompletedRef = useRef(isCompleted);
  const deadlineMsRef = useRef(null);
  const sidecarChannelRef = useRef(null);
  const answersRef = useRef(answers);
  const lastSavedAnswersRef = useRef({});
  const autoSaveTimeoutRef = useRef(null);
  const lastSidecarHeartbeatRef = useRef(null);
  const lastSidecarViolationRef = useRef(0);
  const sidecarConnectedRef = useRef(false);
  const warningCountRef = useRef(0);
  const evidenceCountRef = useRef(0);
  const serverOffsetMsRef = useRef(0);
  const violationQueueRef = useRef(Promise.resolve());
  const [needsFullscreenPrompt, setNeedsFullscreenPrompt] = useState(false);
  const isSubmittingRef = useRef(false);
  const preflightStreamRef = useRef(null);
  const preflightVideoRef = useRef(null);

  useEffect(() => {
    examRef.current = exam;
  }, [exam]);

  useEffect(() => {
    isCompletedRef.current = isCompleted;
  }, [isCompleted]);

  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    warningCountRef.current = warningCount;
  }, [warningCount]);

  // Auto-dismiss the Proctor Security Notice toast after 5 seconds
  useEffect(() => {
    if (!showWarning) return;
    const hideTimer = setTimeout(() => {
      setShowWarning(false);
    }, 5000);
    return () => clearTimeout(hideTimer);
  }, [showWarning, warningMessage]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOriginUrl(window.location.origin);
    }
  }, []);

  const normalizeQuestions = (qData) => {
    return (qData || []).map(q => {
      let sc = q.starter_code || '';
      let tc = q.test_cases || [];
      let qType = q.question_type;
      let parsedOptions = q.options;
      if (typeof parsedOptions === 'string') {
        try { parsedOptions = JSON.parse(parsedOptions); } catch (e) {}
      }
      if (parsedOptions && typeof parsedOptions === 'object' && !Array.isArray(parsedOptions)) {
        if (parsedOptions.starter_code) sc = parsedOptions.starter_code;
        if (parsedOptions.test_cases) tc = parsedOptions.test_cases;
        if (parsedOptions.is_coding || parsedOptions.starter_code) qType = 'coding';
      }
      return { ...q, question_type: qType, starter_code: sc, test_cases: tc, options: parsedOptions };
    });
  };

  const computeClientDeadlineMs = (subData, examData) => {
    const candidates = [];
    if (subData?.started_at && examData?.duration_minutes) {
      const startMs = new Date(subData.started_at).getTime();
      const durMs = Number(examData.duration_minutes) * 60 * 1000;
      if (!Number.isNaN(startMs) && Number.isFinite(durMs) && durMs > 0) {
        candidates.push(startMs + durMs);
      }
    }
    if (examData?.end_time) {
      const endMs = new Date(examData.end_time).getTime();
      if (!Number.isNaN(endMs)) candidates.push(endMs);
    }
    return candidates.length > 0 ? Math.min(...candidates) : null;
  };

  useEffect(() => {
    let cancelled = false;

    try {
      const savedPass = sessionStorage.getItem(`exam_passcode_${examId}`);
      if (savedPass) setPasscodeInput(savedPass);
    } catch (_) {}

    const init = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (cancelled) return;
      setUser(user);
      if (!user) return;

      let apiErrorMessage = '';
      const [examApiRes, subRes] = await Promise.all([
        fetch(`/api/exams?id=${examId}`)
          .then(async (r) => {
            const dateHeader = r.headers.get('date');
            if (dateHeader) {
              const serverMs = new Date(dateHeader).getTime();
              if (Number.isFinite(serverMs)) {
                serverOffsetMsRef.current = serverMs - Date.now();
              }
            }
            const payload = await r.json().catch(() => ({}));
            if (!r.ok) {
              apiErrorMessage = payload.error || 'This examination is unavailable or restricted.';
              return null;
            }
            return payload;
          })
          .catch(() => {
            apiErrorMessage = 'Network error loading examination details.';
            return null;
          }),
        supabase
          .from('submissions')
          .select('*')
          .eq('exam_id', examId)
          .eq('student_id', user.id)
          .single()
      ]);

      if (cancelled) return;

      const examData = examApiRes?.exam || null;
      const subData = subRes.data;
      if (!examData) {
        setExamLoadError(apiErrorMessage || 'Examination could not be found.');
      }
      examRef.current = examData;
      setExam(examData);

      if (examData?.require_phone_sidecar && (!subData || subData.status === 'in_progress')) {
        initSidecarListener(`${examId}--${user.id}`, examData);
      }

      if (subData && examData) {
        setSubmission(subData);
        submissionRef.current = subData;
        setWarningCount(subData.warning_count || 0);

        if (subData.status === 'submitted' || subData.status === 'expelled') {
          isCompletedRef.current = true;
          setIsCompleted(true);
          setScoreData({
            percentage: subData.percentage,
            score: subData.score,
            total: subData.total_possible,
            status: subData.status
          });

          try {
            const reviewRes = await fetch(`/api/student/review?submission_id=${subData.id}`);
            if (!cancelled && reviewRes.ok) {
              const reviewJson = await reviewRes.json();
              if (reviewJson.breakdown) {
                setReviewData(reviewJson.breakdown);
              }
            }
          } catch (reviewErr) {
            console.warn('Could not fetch review data:', reviewErr);
          }
        } else if (subData.status === 'in_progress') {
          const qRes = await fetch(`/api/questions?exam_id=${examId}`);
          if (cancelled) return;
          const qJson = qRes.ok ? await qRes.json() : { questions: [] };
          setQuestions(normalizeQuestions(qJson.questions));
          
          const { data: existingAnswers } = await supabase
            .from('answers')
            .select('question_id, student_answer')
            .eq('submission_id', subData.id);
          
          if (cancelled) return;

          if (existingAnswers && existingAnswers.length > 0) {
            const answersMap = {};
            existingAnswers.forEach(a => {
              answersMap[a.question_id] = a.student_answer;
            });
            setAnswers(answersMap);
            answersRef.current = answersMap;
            lastSavedAnswersRef.current = answersMap;
          }
          
          const deadlineMs = computeClientDeadlineMs(subData, examData);
          deadlineMsRef.current = deadlineMs;
          const remainingSecs = deadlineMs
            ? Math.max(0, Math.floor((deadlineMs - (Date.now() + serverOffsetMsRef.current)) / 1000))
            : 0;

          const resumeMaxWarnings = examData.max_warnings ?? 3;
          const resumeWarnings = subData.warning_count || 0;
          const resumedAtLimit = resumeMaxWarnings === 0 ? resumeWarnings > 0 : resumeWarnings >= resumeMaxWarnings;

          setTimeLeft(remainingSecs);
          setExamStarted(true);
          if (typeof document !== 'undefined' && !document.fullscreenElement) {
            setNeedsFullscreenPrompt(true);
          }
          initAntiCheat(subData.id, resumeMaxWarnings, resumeWarnings, true);
          if (examData.require_phone_sidecar) {
            initSidecarListener(`${examId}--${user.id}`, examData);
          }
          if (resumedAtLimit) {
            submitExamData(true, true);
          }
        }
      }
    };
    init();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  // Realtime Sidecar Handshake & Heartbeat Listener
  const initSidecarListener = (channelKey, examConfig = null) => {
    if (sidecarChannelRef.current) return;

    const markSidecarAlive = () => {
      lastSidecarHeartbeatRef.current = Date.now();
      if (!sidecarConnectedRef.current) {
        sidecarConnectedRef.current = true;
        setSidecarConnected(true);
        setShowSidecarModal(false);
      }
    };

    const channel = supabase.channel(`proctor-sidecar-${channelKey}`);
    channel
      .on('broadcast', { event: 'sidecar_connected' }, markSidecarAlive)
      .on('broadcast', { event: 'sidecar_heartbeat' }, markSidecarAlive)
      .on('broadcast', { event: 'sidecar_frame' }, markSidecarAlive)
      .on('broadcast', { event: 'sidecar_disconnected' }, () => {
        sidecarConnectedRef.current = false;
        lastSidecarHeartbeatRef.current = null;
        setSidecarConnected(false);
        const requireSidecar = examConfig?.require_phone_sidecar || examRef.current?.require_phone_sidecar;
        const now = Date.now();
        if (requireSidecar && submissionRef.current && !isCompletedRef.current && (now - lastSidecarViolationRef.current > 20000)) {
          lastSidecarViolationRef.current = now;
          handleVisionViolation('sidecar_disconnected', 'Mobile phone camera sidecar disconnected.');
        }
      })
      .subscribe();

    sidecarChannelRef.current = channel;
  };

  // Watchdog: enforce lastHeartbeatAt freshness during active exam when sidecar is required
  useEffect(() => {
    if (!examStarted || isCompleted || !exam?.require_phone_sidecar) return;

    const startedWatchAt = Date.now();
    const watchdogInterval = setInterval(() => {
      const now = Date.now();
      const lastBeat = lastSidecarHeartbeatRef.current;
      const neverConnectedPastGrace = !lastBeat && (now - startedWatchAt > 15000);
      const heartbeatTimedOut = Boolean(lastBeat && (now - lastBeat > 12000));

      if (neverConnectedPastGrace || heartbeatTimedOut) {
        sidecarConnectedRef.current = false;
        setSidecarConnected(false);

        if (now - lastSidecarViolationRef.current > 20000) {
          lastSidecarViolationRef.current = now;
          handleVisionViolation(
            'sidecar_disconnected',
            heartbeatTimedOut
              ? 'Mobile phone sidecar heartbeat timed out (>12s without signal).'
              : 'Required mobile phone sidecar is not connected.'
          );
        }
      }
    }, 4000);

    return () => clearInterval(watchdogInterval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examStarted, isCompleted, exam?.require_phone_sidecar]);

  const hasTimerValue = timeLeft !== null;
  const isTimeUp = timeLeft !== null && timeLeft <= 0;

  useEffect(() => {
    if (!examStarted || isCompleted || !hasTimerValue) return;
    if (isTimeUp) {
      submitExamData(true, false);
      return;
    }

    const timer = setInterval(() => {
      if (deadlineMsRef.current) {
        const remaining = Math.max(
          0,
          Math.floor((deadlineMsRef.current - (Date.now() + serverOffsetMsRef.current)) / 1000)
        );
        setTimeLeft(remaining);
        if (remaining <= 0) {
          clearInterval(timer);
        }
      } else {
        setTimeLeft(t => {
          if (t === null) return null;
          if (t <= 1) {
            clearInterval(timer);
            return 0;
          }
          return t - 1;
        });
      }
    }, 1000);

    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examStarted, isCompleted, hasTimerValue, isTimeUp]);

  const preflightUnmountedRef = useRef(false);

  const stopPreflightStream = () => {
    if (preflightStreamRef.current) {
      preflightStreamRef.current.getTracks().forEach(t => t.stop());
      preflightStreamRef.current = null;
    }
    if (preflightVideoRef.current) {
      preflightVideoRef.current.srcObject = null;
    }
  };

  const verifyCameraAccess = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraCheckStatus('denied');
      setCameraCheckError('Camera API is unavailable or blocked in this browser.');
      return false;
    }

    setCameraCheckStatus('checking');
    setCameraCheckError('');
    try {
      stopPreflightStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false
      });

      if (preflightUnmountedRef.current) {
        stream.getTracks().forEach(t => t.stop());
        return false;
      }

      const [track] = stream.getVideoTracks();
      if (!track || track.readyState !== 'live') {
        stream.getTracks().forEach(t => t.stop());
        throw new Error('Webcam track is not active.');
      }

      preflightStreamRef.current = stream;
      if (preflightVideoRef.current) {
        preflightVideoRef.current.srcObject = stream;
        await preflightVideoRef.current.play().catch(() => {});
      }
      setCameraCheckStatus('granted');
      return true;
    } catch (err) {
      if (preflightUnmountedRef.current) return false;
      const isDenied = err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError';
      setCameraCheckStatus('denied');
      setCameraCheckError(
        isDenied
          ? 'Camera access was denied. Enable camera permission in your browser address bar and retry.'
          : `Camera error: ${err.message}`
      );
      return false;
    }
  };

  // Auto-probe camera readiness if browser permission is already granted before exam starts
  useEffect(() => {
    if (examStarted || isCompleted || !exam || exam.require_webcam === false) return;

    let cancelled = false;
    let permissionStatus = null;
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'camera' })
        .then((status) => {
          if (cancelled) return;
          permissionStatus = status;
          const syncPermissionState = () => {
            if (cancelled) return;
            if (status.state === 'granted') {
              verifyCameraAccess();
            } else if (status.state === 'denied') {
              stopPreflightStream();
              setCameraCheckStatus('denied');
              setCameraCheckError('Camera access is currently blocked in browser settings.');
            } else {
              setCameraCheckStatus('idle');
              setCameraCheckError('');
            }
          };
          syncPermissionState();
          status.onchange = syncPermissionState;
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam, examStarted, isCompleted]);

  useEffect(() => {
    preflightUnmountedRef.current = false;
    return () => {
      preflightUnmountedRef.current = true;
      stopPreflightStream();
      if (autoSaveTimeoutRef.current) {
        clearTimeout(autoSaveTimeoutRef.current);
      }
      if (antiCheatRef.current) {
        antiCheatRef.current.stop();
      }
      if (sidecarChannelRef.current) {
        supabase.removeChannel(sidecarChannelRef.current);
        sidecarChannelRef.current = null;
      }
    };
  }, [supabase]);

  // Background Auto-Save Heartbeat
  useEffect(() => {
    let saveTimer;
    if (examStarted && !isCompleted && submissionRef.current) {
      saveTimer = setInterval(async () => {
        const currentAnswers = answersRef.current;
        const lastSaved = lastSavedAnswersRef.current;
        
        // Check if anything has changed since last save
        let isDirty = false;
        for (const [qId, val] of Object.entries(currentAnswers)) {
          if (lastSaved[qId] !== val) {
            isDirty = true;
            break;
          }
        }
        
        if (isDirty) {
          try {
            const res = await fetch('/api/student/auto-save', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                submission_id: submissionRef.current.id,
                answers: currentAnswers
              })
            });
            if (res.ok) {
              lastSavedAnswersRef.current = { ...currentAnswers };
              console.log('Progress auto-saved');
            }
          } catch (e) {
            console.error('Auto-save failed', e);
          }
        }
      }, 30000); // Check every 30 seconds
    }
    return () => clearInterval(saveTimer);
  }, [examStarted, isCompleted]);

  const initAntiCheat = (subId, maxWarnings, initialWarnings = 0, isResume = false) => {
    warningCountRef.current = initialWarnings;
    antiCheatRef.current = new AntiCheatMonitor({
      maxWarnings,
      onViolation: async (type, details) => {
        try {
          const res = await fetch('/api/cheat-log', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              submission_id: subId,
              event_type: type,
              details
            })
          });
          if (res.ok) {
            const data = await res.json();
            if (typeof data.warning_count === 'number') {
              const synced = Math.max(warningCountRef.current, data.warning_count);
              warningCountRef.current = synced;
              if (antiCheatRef.current) {
                antiCheatRef.current.warningCount = synced;
              }
              setWarningCount(synced);
            }
          }
        } catch (err) {
          console.error('Failed to record cheat log:', err);
        }
      },
      onWarning: async (type, count) => {
        const synced = Math.max(warningCountRef.current, count);
        warningCountRef.current = synced;
        setShowWarning(true);
        setWarningMessage(`${type.replace(/_/g, ' ')} detected. This activity is recorded by AI Proctor.`);
        setWarningCount(synced);
      },
      onExpel: async () => {
        const synced = Math.max(warningCountRef.current, antiCheatRef.current?.warningCount || 0);
        warningCountRef.current = synced;
        await submitExamData(true, true);
      }
    });
    antiCheatRef.current.start(initialWarnings, { isResume });
  };

  const handleVisionViolation = (type, details, evidenceDataUrl = null) => {
    const task = violationQueueRef.current.then(async () => {
      if (!submissionRef.current || isCompletedRef.current || isSubmittingRef.current) return;
      const subId = submissionRef.current.id;

      let evidencePayload = null;
      if (
        evidenceDataUrl &&
        VISUAL_EVIDENCE_EVENTS.has(type) &&
        evidenceCountRef.current < MAX_EVIDENCE_PER_SUBMISSION
      ) {
        evidencePayload = evidenceDataUrl;
        evidenceCountRef.current += 1;
      }

      let newCount = warningCountRef.current + 1;
      try {
        const res = await fetch('/api/cheat-log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            submission_id: subId,
            event_type: type,
            details,
            increment_warning: true,
            ...(evidencePayload ? { evidence_image: evidencePayload } : {})
          })
        });
        if (res.ok) {
          const data = await res.json();
          if (typeof data.warning_count === 'number') {
            newCount = Math.max(newCount, data.warning_count);
          }
        }
      } catch (err) {
        console.error('Failed to log vision violation:', err);
      }

      warningCountRef.current = newCount;
      if (antiCheatRef.current) {
        antiCheatRef.current.warningCount = Math.max(antiCheatRef.current.warningCount || 0, newCount);
      }
      setWarningCount(newCount);
      setShowWarning(true);
      setWarningMessage(`AI Proctor Flag: ${details}`);

      const activeExam = examRef.current;
      const effectiveMaxWarnings = activeExam?.max_warnings ?? 3;
      const exceededLimit = effectiveMaxWarnings === 0 ? newCount > 0 : newCount >= effectiveMaxWarnings;
      if (activeExam && exceededLimit) {
        await submitExamData(true, true);
      }
    });
    violationQueueRef.current = task.catch(() => {});
    return task;
  };

  const startExam = async () => {
    if (isStarting) return;
    setStartError('');

    if (exam?.require_webcam !== false && cameraCheckStatus !== 'granted') {
      const ok = await verifyCameraAccess();
      if (!ok) {
        setStartError('Please allow camera access above before starting this proctored exam.');
        return;
      }
    }

    if (exam?.has_passcode && !passcodeInput.trim()) {
      setStartError('Please enter the exam passcode provided by your instructor.');
      return;
    }

    setIsStarting(true);
    try {
      const res = await fetch('/api/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exam_id: examId,
          passcode: passcodeInput.trim()
        })
      });

      const dateHeader = res.headers.get('date');
      if (dateHeader) {
        const serverMs = new Date(dateHeader).getTime();
        if (Number.isFinite(serverMs)) {
          serverOffsetMsRef.current = serverMs - Date.now();
        }
      }
      const payload = await res.json();
      if (!res.ok || !payload.submission) {
        throw new Error(payload.error || 'Unable to start exam session.');
      }

      stopPreflightStream();

      const subData = payload.submission;
      try {
        sessionStorage.removeItem(`exam_passcode_${examId}`);
      } catch (_) {}

      document.documentElement.requestFullscreen().catch(() => {});

      setSubmission(subData);
      submissionRef.current = subData;

      const qRes = await fetch(`/api/questions?exam_id=${examId}`);
      const qJson = qRes.ok ? await qRes.json() : { questions: [] };
      setQuestions(normalizeQuestions(qJson.questions));

      const deadlineMs = computeClientDeadlineMs(subData, exam);
      deadlineMsRef.current = deadlineMs;
      const remainingSecs = deadlineMs
        ? Math.max(0, Math.floor((deadlineMs - (Date.now() + serverOffsetMsRef.current)) / 1000))
        : 0;
      setTimeLeft(remainingSecs);
      setExamStarted(true);

      initAntiCheat(subData.id, exam.max_warnings ?? 3, subData.warning_count || 0, false);
      if (exam.require_phone_sidecar && user?.id) {
        initSidecarListener(`${examId}--${user.id}`, exam);
      }
    } catch (err) {
      console.error('Failed to start exam:', err);
      setStartError(err.message || 'Failed to start exam.');
    } finally {
      setIsStarting(false);
    }
  };

  const triggerDebouncedAutoSave = (updatedAnswers) => {
    if (!submissionRef.current?.id || isCompletedRef.current) return;
    if (autoSaveTimeoutRef.current) {
      clearTimeout(autoSaveTimeoutRef.current);
    }
    autoSaveTimeoutRef.current = setTimeout(async () => {
      if (!submissionRef.current?.id || isCompletedRef.current) return;
      try {
        const res = await fetch('/api/student/auto-save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            submission_id: submissionRef.current.id,
            answers: updatedAnswers
          })
        });
        if (res.ok) {
          lastSavedAnswersRef.current = { ...updatedAnswers };
        }
      } catch (e) {
        console.error('Debounced auto-save failed', e);
      }
    }, 1500); // Save within 1.5s so teachers see live selected options
  };

  const handleAnswerChange = (val) => {
    const qId = questions[currentQuestion]?.id;
    if (!qId) return;
    const updated = {
      ...(answersRef.current || answers),
      [qId]: val
    };
    answersRef.current = updated;
    setAnswers(updated);
    triggerDebouncedAutoSave(updated);
  };

  const submitExamData = async (auto = false, expelled = false) => {
    if (isSubmittingRef.current || isSubmitting || isCompletedRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);

    if (autoSaveTimeoutRef.current) {
      clearTimeout(autoSaveTimeoutRef.current);
      autoSaveTimeoutRef.current = null;
    }

    if (antiCheatRef.current) {
      antiCheatRef.current.stop();
    }

    let submitSucceeded = false;
    try {
      const currentAnswers = answersRef.current || answers || {};
      const subId = submissionRef.current?.id || submission?.id;

      if (!subId) {
        console.error('No active submission ID found.');
        return;
      }

      const response = await fetch('/api/submissions', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission_id: subId,
          answers: currentAnswers,
          status: expelled ? 'expelled' : 'submitted',
          warning_count: warningCountRef.current,
          auto_submitted: auto
        })
      });
      
      const responseData = await response.json();
      if (!response.ok) throw new Error(responseData.error || 'Failed to submit exam');

      submitSucceeded = true;
      isCompletedRef.current = true;
      submissionRef.current = null;
      if (sidecarChannelRef.current) {
        supabase.removeChannel(sidecarChannelRef.current);
        sidecarChannelRef.current = null;
      }

      setScoreData({
        percentage: responseData.submission.percentage,
        score: responseData.submission.score,
        total: responseData.submission.total_possible,
        status: responseData.submission.status
      });

      // Fetch the verified review breakdown from the server
      try {
        const reviewRes = await fetch(`/api/student/review?submission_id=${subId}`);
        if (reviewRes.ok) {
          const reviewJson = await reviewRes.json();
          if (reviewJson.breakdown) {
            setReviewData(reviewJson.breakdown);
          }
        }
      } catch (reviewErr) {
        console.warn('Could not fetch review data immediately:', reviewErr);
      }
      
      setIsCompleted(true);
    } catch (err) {
      console.error('Submission failed:', err);
      if (antiCheatRef.current && submissionRef.current?.id) {
        antiCheatRef.current.start(warningCountRef.current, { isResume: true });
      }
      showAlert(err.message || 'Failed to submit exam. Please verify your connection and try again.', 'Submission Failed', true);
    } finally {
      if (!submitSucceeded) {
        isSubmittingRef.current = false;
      }
      setIsSubmitting(false);
    }
  };

  // Automatic retry every 5s if timer expired (00:00) and auto-submit failed transiently
  useEffect(() => {
    if (!examStarted || isCompleted || !isTimeUp) return;
    const retryId = setInterval(() => {
      if (!isCompleted && !isSubmittingRef.current) {
        submitExamData(true, false);
      }
    }, 5000);
    return () => clearInterval(retryId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examStarted, isCompleted, isTimeUp]);

  // Render Loading or Error
  if (!exam) {
    if (examLoadError) {
      return (
        <div className="dashboard-container" style={{ textAlign: 'center', padding: '80px 20px', maxWidth: '520px' }}>
          <div className="glass-card-static" style={{ padding: '36px 28px' }}>
            <h2 style={{ marginBottom: '8px', color: '#0f172a', fontWeight: 800 }}>Examination Unavailable</h2>
            <p style={{ color: '#64748b', marginBottom: '22px' }}>{examLoadError}</p>
            <Link href="/dashboard/student" className="btn btn-primary btn-md">
              ← Back to Student Portal
            </Link>
          </div>
        </div>
      );
    }
    return (
      <div className="dashboard-container" style={{ textAlign: 'center', padding: '100px 20px' }}>
        <div className="spinner" style={{ margin: '0 auto 16px auto' }} />
        <p style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Configuring AI Proctor Environment...</p>
      </div>
    );
  }

  // Render Completed / Results Screen with Full Question Paper & Answer Key Review
  if (isCompleted && scoreData) {
    const isExpelled = scoreData.status === 'expelled';
    const isPassed = scoreData.percentage >= 50;
    const correctQuestionsCount = reviewData.filter(q => q.is_correct).length;
    const incorrectQuestionsCount = reviewData.filter(q => !q.is_correct).length;

    const filteredReview = reviewData.filter(q => {
      if (reviewFilter === 'correct') return q.is_correct;
      if (reviewFilter === 'incorrect') return !q.is_correct;
      return true;
    });

    return (
      <div className="dashboard-container" style={{ maxWidth: '880px', margin: '30px auto' }}>
        {/* Score Summary Card */}
        <div className="glass-card-static" style={{ padding: '36px', marginBottom: '28px' }}>
          <div style={{ textAlign: 'center', marginBottom: '28px' }}>
            <div style={{ fontSize: '3.5rem', marginBottom: '12px' }}>
              {isExpelled ? '🚫' : scoreData.percentage >= 70 ? '🎉' : '📊'}
            </div>

            <h1 style={{ fontSize: '1.75rem', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>
              {isExpelled ? 'Examination Terminated (Expelled)' : 'Examination Completed!'}
            </h1>

            <p style={{ color: '#475569', fontSize: '0.95rem', maxWidth: '560px', margin: '0 auto', lineHeight: 1.6 }}>
              {isExpelled 
                ? 'Your session was flagged and automatically submitted due to excessive anti-cheat security violations.' 
                : 'Your responses have been recorded and evaluated. Review your detailed score breakdown and correct solutions below.'}
            </p>
          </div>

          {/* Metric Badges Grid */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '16px',
            marginBottom: '28px'
          }}>
            <div style={{ padding: '18px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
              <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>Final Score</span>
              <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                {scoreData.score} / {scoreData.total}
              </div>
              <span style={{ fontSize: '0.75rem', color: '#64748b' }}>Points Earned</span>
            </div>

            <div style={{ padding: '18px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
              <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>Percentage</span>
              <div style={{ 
                fontSize: '1.65rem', 
                fontWeight: 800, 
                color: isExpelled ? '#e11d48' : isPassed ? '#059669' : '#d97706',
                marginTop: '4px' 
              }}>
                {scoreData.percentage}%
              </div>
              <span style={{ fontSize: '0.75rem', color: isPassed ? '#059669' : '#d97706', fontWeight: 600 }}>
                {isExpelled ? 'Expelled' : isPassed ? 'Passed' : 'Needs Improvement'}
              </span>
            </div>

            <div style={{ padding: '18px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
              <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>Accuracy Breakdown</span>
              <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#0f172a', marginTop: '4px' }}>
                {correctQuestionsCount} / {reviewData.length}
              </div>
              <span style={{ fontSize: '0.75rem', color: '#059669', fontWeight: 600 }}>
                {correctQuestionsCount} Correct • {incorrectQuestionsCount} Incorrect
              </span>
            </div>

            <div style={{ padding: '18px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0', textAlign: 'center' }}>
              <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>Security Flags</span>
              <div style={{ fontSize: '1.65rem', fontWeight: 800, color: warningCount > 0 ? '#d97706' : '#059669', marginTop: '4px' }}>
                {warningCount}
              </div>
              <span style={{ fontSize: '0.75rem', color: warningCount === 0 ? '#059669' : '#d97706', fontWeight: 600 }}>
                {warningCount === 0 ? 'Clean Proctor Record' : `${warningCount} warnings recorded`}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <Link href="/dashboard/student" className="btn btn-primary btn-md">
              ← Return to Student Portal
            </Link>
            <Link href="/dashboard/student/results" className="btn btn-ghost btn-md">
              📊 View All My Results
            </Link>
          </div>
        </div>

        {/* Detailed Question Review & Answer Key Section */}
        <div className="glass-card-static" style={{ padding: '32px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', marginBottom: '24px', paddingBottom: '16px', borderBottom: '1px solid #eaecf0' }}>
            <div>
              <h2 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#0f172a', margin: 0 }}>
                📝 Question Paper Review & Answer Key
              </h2>
              <p style={{ color: '#64748b', fontSize: '0.85rem', margin: '4px 0 0 0' }}>
                Review your submitted answers alongside verified solutions and point allocations.
              </p>
            </div>

            {/* Filter Buttons */}
            <div style={{ display: 'flex', gap: '8px', background: '#f1f5f9', padding: '4px', borderRadius: '10px' }}>
              <button
                type="button"
                onClick={() => setReviewFilter('all')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: reviewFilter === 'all' ? '#ffffff' : 'transparent',
                  color: reviewFilter === 'all' ? '#0f172a' : '#64748b',
                  boxShadow: reviewFilter === 'all' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'
                }}
              >
                All ({reviewData.length})
              </button>
              <button
                type="button"
                onClick={() => setReviewFilter('correct')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: reviewFilter === 'correct' ? '#ffffff' : 'transparent',
                  color: reviewFilter === 'correct' ? '#059669' : '#64748b',
                  boxShadow: reviewFilter === 'correct' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'
                }}
              >
                ✅ Correct ({correctQuestionsCount})
              </button>
              <button
                type="button"
                onClick={() => setReviewFilter('incorrect')}
                style={{
                  padding: '6px 14px',
                  borderRadius: '7px',
                  border: 'none',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: reviewFilter === 'incorrect' ? '#ffffff' : 'transparent',
                  color: reviewFilter === 'incorrect' ? '#e11d48' : '#64748b',
                  boxShadow: reviewFilter === 'incorrect' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'
                }}
              >
                ❌ Incorrect ({incorrectQuestionsCount})
              </button>
            </div>
          </div>

          {/* Question List */}
          {filteredReview.length === 0 ? (
            <div style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>
              No questions found for the selected filter.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {filteredReview.map((q, idx) => {
                const isCorrect = q.is_correct;
                const hasAnswered = q.student_answer && String(q.student_answer).trim() !== '';

                return (
                  <div
                    key={q.id || idx}
                    style={{
                      padding: '24px',
                      borderRadius: '14px',
                      background: '#ffffff',
                      border: `1px solid ${isCorrect ? '#a7f3d0' : hasAnswered ? '#fecdd3' : '#e2e8f0'}`,
                      borderLeft: `5px solid ${isCorrect ? '#059669' : hasAnswered ? '#e11d48' : '#94a3b8'}`,
                      boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
                    }}
                  >
                    {/* Question Header */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontWeight: 800, fontSize: '0.95rem', color: '#0f172a' }}>
                          Question {idx + 1}
                        </span>
                        <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '12px', background: '#f1f5f9', color: '#475569', fontWeight: 600, textTransform: 'uppercase' }}>
                          {q.question_type}
                        </span>
                        <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '12px', background: '#f8fafc', color: '#64748b', border: '1px solid #e2e8f0', fontWeight: 600 }}>
                          {q.points} pt{q.points === 1 ? '' : 's'}
                        </span>
                      </div>

                      {/* Status Badge */}
                      <div>
                        {isCorrect ? (
                          <span style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', background: '#ecfdf5', color: '#059669', border: '1px solid #a7f3d0', fontWeight: 700 }}>
                            ✅ Correct (+{q.points_earned || q.points} pts)
                          </span>
                        ) : hasAnswered && Number(q.points_earned) > 0 ? (
                          <span style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', fontWeight: 700 }}>
                            ⚠️ Partial (+{q.points_earned}/{q.points} pts)
                          </span>
                        ) : q.is_correct === null && hasAnswered ? (
                          <span style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', fontWeight: 700 }}>
                            ⏳ Pending Manual Grade
                          </span>
                        ) : hasAnswered ? (
                          <span style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', background: '#fff1f2', color: '#e11d48', border: '1px solid #fecdd3', fontWeight: 700 }}>
                            ❌ Incorrect (0 pts)
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.8rem', padding: '4px 10px', borderRadius: '20px', background: '#f8fafc', color: '#64748b', border: '1px solid #cbd5e1', fontWeight: 600 }}>
                            ⚪ Unanswered (0 pts)
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Question Prompt */}
                    <div style={{ fontSize: '1.05rem', fontWeight: 600, color: '#0f172a', lineHeight: 1.6, marginBottom: '18px' }}>
                      {q.question_text}
                    </div>

                    {/* MCQ Options Display */}
                    {q.question_type === 'mcq' && Array.isArray(q.options) && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px' }}>
                        {q.options.map((opt, optIdx) => {
                          const isCorrectOption = q.correct_answer && String(opt).trim().toLowerCase() === String(q.correct_answer).trim().toLowerCase();
                          const isStudentOption = q.student_answer && String(opt).trim().toLowerCase() === String(q.student_answer).trim().toLowerCase();

                          let optBg = '#f8fafc';
                          let optBorder = '#e2e8f0';
                          let optColor = '#334155';

                          if (isCorrectOption) {
                            optBg = '#ecfdf5';
                            optBorder = '#10b981';
                            optColor = '#065f46';
                          } else if (isStudentOption && !isCorrectOption) {
                            optBg = '#fff1f2';
                            optBorder = '#ef4444';
                            optColor = '#991b1b';
                          }

                          return (
                            <div
                              key={optIdx}
                              style={{
                                padding: '12px 16px',
                                borderRadius: '10px',
                                background: optBg,
                                border: `1.5px solid ${optBorder}`,
                                color: optColor,
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                fontSize: '0.9rem',
                                fontWeight: (isCorrectOption || isStudentOption) ? 600 : 400
                              }}
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <span style={{
                                  width: '24px',
                                  height: '24px',
                                  borderRadius: '50%',
                                  background: isCorrectOption ? '#10b981' : isStudentOption ? '#ef4444' : '#e2e8f0',
                                  color: (isCorrectOption || isStudentOption) ? '#ffffff' : '#64748b',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: '0.75rem',
                                  fontWeight: 700
                                }}>
                                  {String.fromCharCode(65 + optIdx)}
                                </span>
                                <span>{opt}</span>
                              </div>

                              <div style={{ display: 'flex', gap: '6px' }}>
                                {isStudentOption && isCorrectOption && (
                                  <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '12px', background: '#059669', color: '#ffffff', fontWeight: 700 }}>
                                    ✓ Your Choice (Correct)
                                  </span>
                                )}
                                {isStudentOption && !isCorrectOption && (
                                  <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '12px', background: '#e11d48', color: '#ffffff', fontWeight: 700 }}>
                                    ✗ Your Selection
                                  </span>
                                )}
                                {!isStudentOption && isCorrectOption && (
                                  <span style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '12px', background: '#10b981', color: '#ffffff', fontWeight: 700 }}>
                                    ✓ Correct Answer
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Short Answer Display */}
                    {q.question_type === 'short_answer' && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px', marginTop: '12px' }}>
                        <div style={{
                          padding: '14px 16px',
                          borderRadius: '10px',
                          background: isCorrect === true ? '#ecfdf5' : isCorrect === null ? '#fffbeb' : '#fff1f2',
                          border: `1px solid ${isCorrect === true ? '#a7f3d0' : isCorrect === null ? '#fde68a' : '#fecdd3'}`
                        }}>
                          <span style={{ fontSize: '0.75rem', color: isCorrect === true ? '#059669' : isCorrect === null ? '#d97706' : '#e11d48', fontWeight: 700, textTransform: 'uppercase' }}>
                            Your Submitted Answer
                          </span>
                          <div style={{ fontSize: '0.95rem', fontWeight: 600, color: isCorrect === true ? '#065f46' : isCorrect === null ? '#92400e' : '#991b1b', marginTop: '4px' }}>
                            {hasAnswered ? q.student_answer : '(No answer entered)'}
                          </div>
                          <span style={{ fontSize: '0.8rem', fontWeight: 700, color: isCorrect === true ? '#059669' : (Number(q.points_earned) > 0 || isCorrect === null) ? '#d97706' : '#e11d48' }}>
                            {isCorrect === true
                              ? `+${q.points_earned || q.points} pts (Correct)`
                              : Number(q.points_earned) > 0
                                ? `+${q.points_earned}/${q.points} pts (Partial)`
                                : isCorrect === null
                                  ? '⏳ Pending Manual Grade'
                                  : '0 pts (Incorrect)'}
                          </span>
                        </div>

                        <div style={{
                          padding: '14px 16px',
                          borderRadius: '10px',
                          background: q.correct_answer === null ? '#f8fafc' : '#f0fdf4',
                          border: `1px solid ${q.correct_answer === null ? '#e2e8f0' : '#bbf7d0'}`
                        }}>
                          <span style={{ fontSize: '0.75rem', color: q.correct_answer === null ? '#64748b' : '#15803d', fontWeight: 700, textTransform: 'uppercase' }}>
                            {q.correct_answer === null ? '🔒 Answer Key Locked' : '🎯 Correct Answer'}
                          </span>
                          <div style={{ fontSize: '0.95rem', fontWeight: 600, color: q.correct_answer === null ? '#64748b' : '#15803d', marginTop: '4px' }}>
                            {q.correct_answer === null ? 'Available after the exam window closes.' : q.correct_answer}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Project / Code Answer Display */}
                    {(q.question_type === 'project' || q.question_type === 'coding') && (
                      <div style={{ marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <div style={{ padding: '14px 16px', borderRadius: '10px', background: hasAnswered ? '#090d16' : '#fff1f2', border: `1px solid ${hasAnswered ? '#1e293b' : '#fecdd3'}` }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                            <span style={{ fontSize: '0.75rem', color: hasAnswered ? '#94a3b8' : '#e11d48', fontWeight: 700, textTransform: 'uppercase' }}>
                              💻 Your Code Submission
                            </span>
                            <span style={{ fontSize: '0.75rem', color: q.is_correct ? '#10b981' : hasAnswered ? '#f59e0b' : '#64748b', fontWeight: 700 }}>
                              {q.is_correct ? '✅ Tests Passed' : Number(q.points_earned) > 0 ? `${q.points_earned}/${q.points} Points Earned` : q.is_correct === null && hasAnswered ? '⏳ Pending Manual Grade' : hasAnswered ? `${q.points_earned || 0}/${q.points} Points Earned` : '⚠️ No Code Submitted'}
                            </span>
                          </div>
                          {hasAnswered ? (
                            <pre style={{ margin: 0, padding: '12px', background: '#040711', borderRadius: '8px', border: '1px solid #1e293b', fontSize: '0.85rem', color: '#38bdf8', fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowX: 'auto', lineHeight: 1.5 }}>
                              {q.student_answer}
                            </pre>
                          ) : (
                            <div style={{ color: '#991b1b', fontSize: '0.85rem', fontWeight: 600 }}>
                              ⚠️ You did not write or submit any code for this problem during the exam session.
                            </div>
                          )}
                        </div>

                        {/* Model / Reference Solution */}
                        {q.correct_answer && (
                          <div style={{ padding: '14px 16px', borderRadius: '10px', background: '#f0fdf4', border: '1px solid #86efac' }}>
                            <span style={{ fontSize: '0.75rem', color: '#15803d', fontWeight: 700, textTransform: 'uppercase', display: 'block', marginBottom: '6px' }}>
                              🎯 Reference Solution / Model Code
                            </span>
                            <pre style={{ margin: 0, padding: '12px', background: '#090d16', borderRadius: '8px', border: '1px solid #1e293b', fontSize: '0.85rem', color: '#4ade80', fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowX: 'auto' }}>
                              {q.correct_answer}
                            </pre>
                          </div>
                        )}

                        {/* Test Cases */}
                        {Array.isArray(q.test_cases) && q.test_cases.length > 0 && (
                          <div style={{ padding: '14px 16px', borderRadius: '10px', background: '#ffffff', border: '1px solid #e2e8f0' }}>
                            <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: '8px' }}>
                              🧪 Test Cases & Expected Outputs
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                              {q.test_cases.map((tc, tcIdx) => (
                                <div key={tcIdx} style={{ padding: '8px 10px', borderRadius: '6px', background: '#f8fafc', border: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: '8px', fontSize: '0.8rem' }}>
                                  <div style={{ fontFamily: 'monospace', minWidth: 0 }}><span style={{ color: '#64748b' }}>Input:</span> <code style={{ color: '#0284c7', overflowWrap: 'anywhere' }}>{tc.input}</code></div>
                                  <div style={{ fontFamily: 'monospace', minWidth: 0 }}><span style={{ color: '#64748b' }}>Expected:</span> <code style={{ color: '#059669', fontWeight: 700, overflowWrap: 'anywhere' }}>{tc.expected_output !== undefined ? tc.expected_output : tc.expected}</code></div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // Render Pre-Exam Start Screen
  if (!examStarted) {
    const sidecarUrl = `${originUrl}/proctor/sidecar/${examId}--${user?.id}`;
    const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(sidecarUrl)}`;

    return (
      <div className="dashboard-container" style={{ maxWidth: '780px', margin: '30px auto' }}>
        <div style={{ marginBottom: '14px' }}>
          <Link href="/dashboard/student" className="btn btn-ghost btn-sm" style={{ border: '1px solid #e2e8f0', background: '#ffffff' }}>
            ← Back to Student Portal
          </Link>
        </div>
        <div className="glass-card-static" style={{ padding: '32px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
            <span className="badge-subject">{exam.subject?.toUpperCase()}</span>
            <span style={{ 
              fontSize: '0.75rem', 
              padding: '4px 10px', 
              borderRadius: '20px', 
              background: '#ecfdf5', 
              color: '#059669', 
              border: '1px solid #a7f3d0',
              fontWeight: 700
            }}>
              🛡️ AI PROCTOR SECURE ENVIRONMENT
            </span>
          </div>

          <h1 style={{ fontSize: '1.85rem', fontWeight: 800, color: '#0f172a', marginBottom: '12px' }}>
            {exam.title}
          </h1>

          <p style={{ color: '#475569', fontSize: '1rem', lineHeight: 1.6, marginBottom: '24px' }}>
            {exam.description || 'Please review the examination parameters and anti-cheat requirements before beginning.'}
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '14px', marginBottom: '28px' }}>
            <div style={{ padding: '14px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>⏱️ Time Limit</div>
              <strong style={{ fontSize: '1.1rem', color: '#0f172a' }}>{exam.duration_minutes} Minutes</strong>
            </div>
            <div style={{ padding: '14px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>🎯 Total Marks</div>
              <strong style={{ fontSize: '1.1rem', color: '#0f172a' }}>{exam.total_marks} Marks</strong>
            </div>
            <div style={{ padding: '14px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>🛡️ Security Max</div>
              <strong style={{ fontSize: '1.1rem', color: '#e11d48' }}>{exam.max_warnings ?? 3} Warnings</strong>
            </div>
          </div>

          {/* Anti-Cheat Protocols Breakdown */}
          <div style={{ padding: '20px', borderRadius: '14px', background: '#f0fdf4', border: '1px solid #bbf7d0', marginBottom: '28px' }}>
            <h3 style={{ fontSize: '1rem', fontWeight: 700, color: '#059669', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>🔒</span> Mandatory Anti-Cheat Rules & Active Sensors
            </h3>
            <ul style={{ margin: 0, paddingLeft: '20px', color: '#334155', fontSize: '0.875rem', lineHeight: 1.8 }}>
              <li><strong>📸 Calibrated AI Face Tracking</strong>: Natural eye reading across your screen is permitted. Turning your head completely away (&gt;7s), sudden erratic head movements, or repeated off-screen glances will trigger proctor warnings.</li>
              <li><strong>⚡ Keystroke Dynamics</strong>: Automated text paste, extensions, and AI script injections are intercepted.</li>
              <li><strong>🖥️ Single Display Enforcement</strong>: Secondary monitors, screen mirroring, and virtual desktops must be disconnected.</li>
              <li><strong>🚫 No Tab Switching</strong>: Exiting fullscreen or navigating away counts as a monitored violation.</li>
            </ul>
          </div>

          {/* Optional Phone Camera Sidecar QR Modal */}
          {exam.require_phone_sidecar && (
            <div style={{
              padding: '20px',
              borderRadius: '14px',
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              marginBottom: '28px',
              display: 'flex',
              alignItems: 'center',
              gap: '20px',
              flexWrap: 'wrap'
            }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img 
                src={qrCodeUrl} 
                alt="Scan to connect Phone Camera Sidecar" 
                style={{ width: '100px', height: '100px', borderRadius: '8px', background: '#ffffff', padding: '6px', border: '1px solid #e2e8f0' }}
              />
              <div style={{ flex: 1 }}>
                <strong style={{ color: '#059669', fontSize: '0.95rem' }}>📱 Required: Dual-Angle Phone Sidecar</strong>
                <p style={{ color: '#475569', fontSize: '0.85rem', margin: '4px 0 8px 0' }}>
                  Scan the QR code with your mobile phone camera to start the desk & keyboard live stream.
                </p>
                <span style={{ fontSize: '0.8rem', color: sidecarConnected ? '#059669' : '#d97706', fontWeight: 700 }}>
                  {sidecarConnected ? '✅ Mobile Phone Sidecar Paired & Ready' : '⏳ Waiting for Phone Pairing...'}
                </span>
              </div>
            </div>
          )}

          {/* Pre-Exam Camera Readiness Check */}
          {exam.require_webcam !== false && (
            <div style={{
              padding: '18px 20px',
              borderRadius: '14px',
              background: cameraCheckStatus === 'granted' ? '#ecfdf5' : cameraCheckStatus === 'denied' ? '#fff1f2' : '#f8fafc',
              border: `1px solid ${cameraCheckStatus === 'granted' ? '#a7f3d0' : cameraCheckStatus === 'denied' ? '#fecdd3' : '#cbd5e1'}`,
              marginBottom: '20px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '16px',
              flexWrap: 'wrap'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 1, minWidth: '220px' }}>
                <div style={{
                  width: '96px',
                  height: '72px',
                  borderRadius: '10px',
                  background: '#0f172a',
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  border: '1px solid #334155'
                }}>
                  <video
                    ref={preflightVideoRef}
                    autoPlay
                    playsInline
                    muted
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      transform: 'scaleX(-1)',
                      display: cameraCheckStatus === 'granted' ? 'block' : 'none'
                    }}
                  />
                  {cameraCheckStatus !== 'granted' && (
                    <span style={{ fontSize: '1.5rem' }}>
                      {cameraCheckStatus === 'denied' ? '🚫' : '📷'}
                    </span>
                  )}
                </div>

                <div>
                  <strong style={{
                    fontSize: '0.95rem',
                    color: cameraCheckStatus === 'granted' ? '#059669' : cameraCheckStatus === 'denied' ? '#e11d48' : '#0f172a',
                    display: 'block'
                  }}>
                    {cameraCheckStatus === 'granted'
                      ? '✅ Camera Verified & Ready'
                      : cameraCheckStatus === 'denied'
                        ? 'Camera Permission Required'
                        : 'Pre-Exam Camera Check'}
                  </strong>
                  <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: cameraCheckStatus === 'denied' ? '#9f1239' : '#475569' }}>
                    {cameraCheckStatus === 'granted'
                      ? 'Your webcam is live and ready for AI proctoring.'
                      : cameraCheckError || 'Verify camera access before the timer starts so permissions do not trigger an accidental flag.'}
                  </p>
                </div>
              </div>

              {cameraCheckStatus !== 'granted' && (
                <button
                  type="button"
                  onClick={verifyCameraAccess}
                  disabled={cameraCheckStatus === 'checking'}
                  className="btn btn-primary btn-sm"
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {cameraCheckStatus === 'checking'
                    ? 'Checking Camera...'
                    : cameraCheckStatus === 'denied'
                      ? '🔄 Retry Camera Check'
                      : '📷 Verify Camera Access'}
                </button>
              )}
            </div>
          )}

          {exam.has_passcode && (
            <div style={{ marginBottom: '20px' }}>
              <label htmlFor="exam-passcode" style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                🔒 Exam Passcode Required
              </label>
              <input
                id="exam-passcode"
                type="password"
                placeholder="Enter instructor passcode..."
                value={passcodeInput}
                onChange={(e) => {
                  setPasscodeInput(e.target.value);
                  setStartError('');
                }}
                className="form-input"
              />
            </div>
          )}

          {startError && (
            <div className="error-message" style={{ marginBottom: '16px' }}>
              <span>⚠️</span>
              <span>{startError}</span>
            </div>
          )}

          <button
            onClick={startExam}
            disabled={isStarting || (exam?.require_webcam !== false && cameraCheckStatus === 'denied')}
            className="btn btn-primary btn-lg w-full"
            style={{ fontSize: '1.05rem', padding: '16px' }}
          >
            {isStarting
              ? 'Verifying Access...'
              : (exam?.require_webcam !== false && cameraCheckStatus !== 'granted')
                ? '📷 Verify Camera & Start Exam Session'
                : '🚀 Enter Fullscreen & Start Exam Session'}
          </button>
        </div>
      </div>
    );
  }

  // Active Exam View
  const currentQ = questions[currentQuestion];
  const minutes = Math.floor((timeLeft || 0) / 60);
  const seconds = (timeLeft || 0) % 60;
  const timeFormatted = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  const timerColor = (timeLeft || 0) < 300 ? '#e11d48' : (timeLeft || 0) < 900 ? '#d97706' : '#059669';

  return (
    <div style={{ minHeight: '100vh', background: '#f8fafc', padding: '20px' }}>
      {/* Top Floating App Bar */}
      <div style={{
        maxWidth: '1200px',
        margin: '0 auto 20px auto',
        padding: '16px 20px',
        background: '#ffffff',
        borderRadius: '16px',
        border: '1px solid #e2e8f0',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px',
        boxShadow: '0 4px 12px rgba(0, 0, 0, 0.03)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <span style={{ fontSize: '1.25rem' }}>🛡️</span>
          <div>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f172a', margin: 0 }}>{exam.title}</h2>
            <span style={{ fontSize: '0.75rem', color: '#64748b' }}>
              Question {currentQuestion + 1} of {questions.length} • {currentQ?.points || 1} Points
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
          {exam.require_phone_sidecar && (
            <button
              type="button"
              onClick={() => setShowSidecarModal(true)}
              style={{
                padding: '6px 12px',
                borderRadius: '20px',
                background: sidecarConnected ? '#ecfdf5' : '#fff1f2',
                border: `1px solid ${sidecarConnected ? '#a7f3d0' : '#fecdd3'}`,
                color: sidecarConnected ? '#059669' : '#e11d48',
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              {sidecarConnected ? '📱 Sidecar Live' : '📱 Pair Phone Sidecar'}
            </button>
          )}

          {/* Security Counter */}
          <div style={{
            padding: '6px 12px',
            borderRadius: '20px',
            background: warningCount > 0 ? '#fff1f2' : '#ecfdf5',
            border: `1px solid ${warningCount > 0 ? '#fecdd3' : '#a7f3d0'}`,
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}>
            <span style={{ fontSize: '0.85rem' }}>{warningCount > 0 ? '⚠️' : '🛡️'}</span>
            <span style={{ fontSize: '0.8rem', fontWeight: 700, color: warningCount > 0 ? '#e11d48' : '#059669' }}>
              {warningCount} / {exam.max_warnings ?? 3} Warnings
            </span>
          </div>

          {/* Live Timer */}
          <div style={{
            padding: '8px 18px',
            borderRadius: '12px',
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}>
            <span style={{ fontSize: '1rem' }}>⏱️</span>
            <span style={{ fontSize: '1.15rem', fontWeight: 800, color: timerColor, fontFamily: 'monospace' }}>
              {timeFormatted}
            </span>
          </div>

          {/* Finish Button */}
          {needsFullscreenPrompt && (
            <button
              type="button"
              onClick={async () => {
                await antiCheatRef.current?.enterFullscreen();
                setNeedsFullscreenPrompt(false);
              }}
              className="btn btn-secondary btn-sm"
              style={{ padding: '8px 12px', fontSize: '0.8rem', borderColor: '#f59e0b', color: '#b45309', background: '#fffbeb' }}
            >
              ⛶ Resume Fullscreen
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setConfirmSubmit(true);
            }}
            disabled={isSubmitting}
            className="btn btn-primary btn-sm"
            style={{ padding: '8px 16px', fontSize: '0.85rem' }}
          >
            {isSubmitting ? 'Submitting...' : 'Finish & Submit Exam'}
          </button>
        </div>
      </div>

      {/* Main Examination Grid */}
      <div className="exam-workspace-grid">
        {/* Question & Answer Paper */}
        <div className="glass-card-static" style={{ padding: '36px' }}>
          {currentQ ? (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span className="badge-subject" style={{
                    background: (currentQ.question_type === 'coding' || currentQ.question_type === 'project') ? '#ecfdf5' : '#f1f5f9',
                    color: (currentQ.question_type === 'coding' || currentQ.question_type === 'project') ? '#059669' : '#0284c7',
                    border: `1px solid ${(currentQ.question_type === 'coding' || currentQ.question_type === 'project') ? '#a7f3d0' : '#bae6fd'}`
                  }}>
                    {(currentQ.question_type === 'coding' || currentQ.question_type === 'project') ? '💻 CODING CHALLENGE' : currentQ.question_type === 'mcq' ? '🔘 MULTIPLE CHOICE' : '✍️ SHORT ANSWER'}
                  </span>
                  <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 600 }}>
                    🎯 {currentQ.points || 1} Pt{(currentQ.points || 1) > 1 ? 's' : ''}
                  </span>
                </div>
                <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: 600 }}>
                  Question {currentQuestion + 1} of {questions.length}
                </span>
              </div>

              <h3 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', lineHeight: 1.5, marginBottom: '20px' }}>
                {currentQ.question_text}
              </h3>

              {/* MCQ Options Form */}
              {currentQ.question_type === 'mcq' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {(Array.isArray(currentQ.options) ? currentQ.options : []).map((opt, oIdx) => {
                    const isSelected = answers[currentQ.id] === opt;
                    return (
                      <label
                        key={oIdx}
                        onClick={() => handleAnswerChange(opt)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                          padding: '14px 18px',
                          borderRadius: '12px',
                          background: isSelected ? '#ecfdf5' : '#f8fafc',
                          border: `2px solid ${isSelected ? '#059669' : '#e2e8f0'}`,
                          cursor: 'pointer',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <input
                          type="radio"
                          name={`q_${currentQ.id}`}
                          checked={isSelected}
                          onChange={() => handleAnswerChange(opt)}
                          style={{ accentColor: '#059669', width: '18px', height: '18px' }}
                        />
                        <span style={{ fontSize: '0.95rem', color: '#0f172a', fontWeight: isSelected ? 600 : 400 }}>
                          {opt}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Short Answer Input */}
              {currentQ.question_type === 'short_answer' && (
                <div>
                  <textarea
                    key={currentQ.id}
                    rows={4}
                    value={answers[currentQ.id] || ''}
                    onChange={(e) => handleAnswerChange(e.target.value)}
                    placeholder="Type your concise answer here..."
                    className="form-input"
                    style={{ width: '100%', resize: 'vertical' }}
                  />
                </div>
              )}

              {/* Coding / Project Assessment Editor */}
              {(currentQ.question_type === 'project' || currentQ.question_type === 'coding') && (
                <div style={{ marginTop: '8px' }}>
                  <CodeEditor
                    key={currentQ.id}
                    initialCode={answers[currentQ.id] !== undefined ? answers[currentQ.id] : (currentQ.starter_code || '')}
                    starterCode={currentQ.starter_code || ''}
                    testCases={currentQ.test_cases || []}
                    language={currentQ.options?.language || "javascript"}
                    onChange={(newCode) => handleAnswerChange(newCode)}
                    height="320px"
                  />
                </div>
              )}

              {/* Navigation Pagination */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginTop: '36px', paddingTop: '24px', borderTop: '1px solid #e2e8f0' }}>
                <button
                  type="button"
                  onClick={() => setCurrentQuestion(q => Math.max(0, q - 1))}
                  disabled={currentQuestion === 0}
                  className="btn btn-ghost btn-md"
                >
                  ← Previous
                </button>

                {currentQuestion < questions.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setCurrentQuestion(q => Math.min(questions.length - 1, q + 1))}
                    className="btn btn-primary btn-md"
                  >
                    Next Question →
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmSubmit(true);
                    }}
                    className="btn btn-primary btn-md"
                    style={{ background: '#059669' }}
                  >
                    🚀 Submit Exam
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
              No questions found in this examination paper.
            </div>
          )}
        </div>

        {/* Proctor Sidebar & Question Navigator */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Webcam AI Vision Stream */}
          {exam.require_webcam !== false && (
            <div className="glass-card-static" style={{ padding: '16px', overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '10px' }}>
                <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#10b981', display: 'inline-block' }}></span>
                <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#059669', textTransform: 'uppercase' }}>
                  AI Vision Proctoring Active
                </span>
              </div>
              <WebcamProctor onViolation={handleVisionViolation} isExamActive={!isCompleted && !isSubmitting} />
            </div>
          )}

          {/* Question Palette */}
          <div className="glass-card-static" style={{ padding: '20px' }}>
            <h4 style={{ fontSize: '0.85rem', fontWeight: 700, color: '#0f172a', textTransform: 'uppercase', marginBottom: '14px' }}>
              Question Palette
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '8px' }}>
              {questions.map((q, idx) => {
                const isAnswered = answers[q.id] && String(answers[q.id]).trim() !== '';
                const isCurrent = currentQuestion === idx;
                const isCoding = q.question_type === 'coding' || q.question_type === 'project';

                return (
                  <button
                    key={q.id || idx}
                    type="button"
                    onClick={() => setCurrentQuestion(idx)}
                    style={{
                      height: '38px',
                      borderRadius: '8px',
                      border: isCurrent ? '2px solid #059669' : '1px solid #e2e8f0',
                      background: isCurrent ? '#ecfdf5' : isAnswered ? '#f0fdf4' : '#f8fafc',
                      color: isCurrent ? '#059669' : isAnswered ? '#15803d' : '#64748b',
                      fontWeight: isCurrent || isAnswered ? 700 : 500,
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '2px'
                    }}
                    title={`Question ${idx + 1} (${isCoding ? 'Live Coding' : q.question_type})`}
                  >
                    <span>{idx + 1}</span>
                    {isCoding && <span style={{ fontSize: '0.7rem' }}>💻</span>}
                  </button>
                );
              })}
            </div>

            <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid #e2e8f0', fontSize: '0.75rem', color: '#64748b', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: '#f0fdf4', border: '1px solid #15803d' }}></span>
                <span>Answered</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: '#f8fafc', border: '1px solid #e2e8f0' }}></span>
                <span>Unanswered</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '0.8rem' }}>💻</span>
                <span>Coding Problem</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Proctor Violation Toast */}
      {showWarning && (
        <div style={{
          position: 'fixed',
          bottom: '24px',
          left: '24px',
          background: '#fff1f2',
          border: '1px solid #fecdd3',
          padding: '16px 20px',
          borderRadius: '12px',
          boxShadow: '0 8px 24px rgba(225, 29, 72, 0.15)',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          zIndex: 1000,
          maxWidth: '400px'
        }}>
          <span style={{ fontSize: '1.4rem' }}>⚠️</span>
          <div>
            <strong style={{ color: '#e11d48', fontSize: '0.85rem', display: 'block' }}>Proctor Security Notice</strong>
            <p style={{ margin: 0, color: '#9f1239', fontSize: '0.8rem' }}>{warningMessage}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowWarning(false)}
            style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#9f1239', cursor: 'pointer', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmSubmit}
        title="Submit Examination"
        message="Are you ready to finalize and submit this exam? You will not be able to change your answers."
        isDanger={false}
        onConfirm={() => {
          setConfirmSubmit(false);
          submitExamData(false, false);
        }}
        onCancel={() => setConfirmSubmit(false)}
        confirmText="Submit Exam"
      />

      <AlertModal
        isOpen={alertConfig.isOpen}
        title={alertConfig.title}
        message={alertConfig.message}
        isError={alertConfig.isError}
        onClose={() => setAlertConfig(prev => ({ ...prev, isOpen: false }))}
      />

      {showSidecarModal && exam?.require_phone_sidecar && (
        <div
          onClick={() => setShowSidecarModal(false)}
          style={{
            position: 'fixed',
            top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(15, 23, 42, 0.7)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999
          }}
        >
          <div onClick={(e) => e.stopPropagation()} className="glass-card-static" style={{ padding: '28px', maxWidth: '380px', width: '90%', textAlign: 'center' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '1.15rem', fontWeight: 700 }}>📱 Pair Phone Sidecar</h3>
            <p style={{ fontSize: '0.85rem', color: '#475569', marginBottom: '16px' }}>
              Scan this QR code with your mobile camera to keep the required desk-angle stream active.
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(`${originUrl}/proctor/sidecar/${examId}--${user?.id}`)}`}
              alt="Scan to pair mobile sidecar"
              style={{ width: '160px', height: '160px', margin: '0 auto 14px auto', display: 'block', borderRadius: '8px', border: '1px solid #e2e8f0', padding: '6px', background: '#fff' }}
            />
            <div style={{ fontSize: '0.8rem', fontWeight: 700, color: sidecarConnected ? '#059669' : '#d97706', marginBottom: '16px' }}>
              {sidecarConnected ? '✅ Connected!' : '⏳ Waiting for phone connection...'}
            </div>
            <button
              type="button"
              onClick={() => setShowSidecarModal(false)}
              className="btn btn-ghost btn-sm"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
