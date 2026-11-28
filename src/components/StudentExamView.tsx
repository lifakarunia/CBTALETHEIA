import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  Grid3X3,
  Link2,
  Maximize2,
  Send,
  ShieldAlert,
  Unlink,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClassLevel,
  ExamQuestion,
  SchoolSettings,
  StudentAnswerPayload,
} from '../types';
import { QUESTION_TYPE_LABELS } from '../types';
import { apiFetch, getAuthToken } from '../utils/api';

interface StudentExamViewProps {
  settings: SchoolSettings;
  onFinishToLogin: (notice?: string) => void;
}

interface ExamSessionPayload {
  student: {
    id: number;
    nipd: string;
    full_name: string;
    class_level: ClassLevel;
  };
  exam: {
    id: number;
    title: string;
    exam_code: string;
    class_level: string;
    duration_minutes: number;
  };
  attempt: {
    id: number;
    started_at: string;
    remaining_seconds: number;
    cheat_count: number;
    current_question_index: number;
  };
  questions: ExamQuestion[];
  answers: Record<number, StudentAnswerPayload>;
}

interface SubmissionResult {
  studentName: string;
  classLevel: ClassLevel;
  nipd: string;
  durationSeconds: number;
  correctCount: number;
  totalQuestions: number;
  totalScore: number;
  maxScore: number;
}

export function StudentExamView({ settings, onFinishToLogin }: StudentExamViewProps) {
  const [sessionData, setSessionData] = useState<ExamSessionPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [currentIdx, setCurrentIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<number, StudentAnswerPayload>>({});
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(Boolean(document.fullscreenElement));
  const [cheatBanner, setCheatBanner] = useState<string | null>(null);
  const [cheatCount, setCheatCount] = useState(0);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);

  // Matching interaction state
  const [selectedLeftId, setSelectedLeftId] = useState<string | null>(null);

  // Submit confirmation & result state
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmissionResult | null>(null);
  const [redirectCountdown, setRedirectCountdown] = useState(10);

  const saveTimersRef = useRef<Record<number, number>>({});
  const lastBlurLogRef = useRef<number>(0);
  const hasAttemptedFsRef = useRef(false);
  const resultRef = useRef<SubmissionResult | null>(null);
  resultRef.current = result;

  // Load exam session
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const data = await apiFetch<ExamSessionPayload>('/api/student/exam-session');
        if (!mounted) return;
        setSessionData(data);
        setAnswers(data.answers || {});
        setRemainingSeconds(data.attempt.remaining_seconds);
        setCheatCount(data.attempt.cheat_count || 0);
        setCurrentIdx(
          Math.min(
            Math.max(0, data.attempt.current_question_index || 0),
            Math.max(0, data.questions.length - 1)
          )
        );
      } catch (err: any) {
        if (mounted) setError(err.message || 'Gagal memuat soal ujian.');
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // WebSocket listener for single-session revocation
  useEffect(() => {
    const token = getAuthToken();
    if (!token) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token }));
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'session:revoked' && !resultRef.current) {
          onFinishToLogin(msg.reason || 'Sesi Anda diakhiri karena login di perangkat lain.');
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  }, [onFinishToLogin]);

  // Trigger Fullscreen on load
  const enterFullscreen = useCallback(async () => {
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
      setIsFullscreen(true);
    } catch {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
  }, []);

  useEffect(() => {
    if (!loading && sessionData && !hasAttemptedFsRef.current) {
      hasAttemptedFsRef.current = true;
      enterFullscreen();
    }
  }, [loading, sessionData, enterFullscreen]);

  // Log cheat event helper
  const reportCheatEvent = useCallback(async (eventType: string, detail: string) => {
    if (resultRef.current) return;
    setCheatCount((c) => c + 1);
    setCheatBanner(detail);
    try {
      await apiFetch('/api/student/cheat-event', {
        method: 'POST',
        body: JSON.stringify({ event_type: eventType, detail }),
      });
    } catch {
      // keep silent
    }
  }, []);

  // Anti-cheat listeners (fullscreen exit, tab switch, blur, copy/paste, context menu)
  useEffect(() => {
    if (loading || !sessionData || result) return;

    const handleFullscreenChange = () => {
      const activeFs = Boolean(document.fullscreenElement);
      setIsFullscreen(activeFs);
      if (!activeFs && !resultRef.current) {
        reportCheatEvent('exit_fullscreen', 'Keluar dari mode layar penuh (Fullscreen) saat ujian.');
      }
    };

    const handleVisibility = () => {
      if (document.hidden && !resultRef.current) {
        reportCheatEvent('tab_switch', 'Berpindah tab atau meminimalkan jendela ujian.');
      }
    };

    const handleBlur = () => {
      const now = Date.now();
      if (now - lastBlurLogRef.current > 4000 && !resultRef.current) {
        lastBlurLogRef.current = now;
        reportCheatEvent('window_blur', 'Membuka aplikasi atau jendela lain di luar ujian.');
      }
    };

    const blockAction = (e: Event, label: string) => {
      e.preventDefault();
      reportCheatEvent('copy_paste', `Mencoba melakukan ${label} saat ujian.`);
    };

    const handleCopy = (e: ClipboardEvent) => blockAction(e, 'Salin (Copy)');
    const handlePaste = (e: ClipboardEvent) => blockAction(e, 'Tempel (Paste)');
    const handleContextMenu = (e: MouseEvent) => blockAction(e, 'Klik Kanan');

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('paste', handlePaste);
    document.addEventListener('contextmenu', handleContextMenu);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('paste', handlePaste);
      document.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [loading, sessionData, result, reportCheatEvent]);

  // Countdown timer
  const handleFinalSubmit = useCallback(async () => {
    if (submitting || resultRef.current) return;
    setSubmitting(true);
    setConfirmOpen(false);
    try {
      const res = await apiFetch<SubmissionResult>('/api/student/submit-attempt', {
        method: 'POST',
      });
      setResult(res);
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    } catch (err: any) {
      setError(err.message || 'Gagal mengumpulkan ujian.');
    } finally {
      setSubmitting(false);
    }
  }, [submitting]);

  useEffect(() => {
    if (loading || !sessionData || result) return;
    const interval = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          handleFinalSubmit();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [loading, sessionData, result, handleFinalSubmit]);

  // Auto-return to login countdown after submission
  useEffect(() => {
    if (!result) return;
    const interval = window.setInterval(() => {
      setRedirectCountdown((prev) => {
        if (prev <= 1) {
          window.clearInterval(interval);
          onFinishToLogin();
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [result, onFinishToLogin]);

  const persistAnswer = useCallback(
    (questionId: number, payload: StudentAnswerPayload, qIdx: number, immediate = false) => {
      setAnswers((prev) => ({ ...prev, [questionId]: payload }));
      if (saveTimersRef.current[questionId]) {
        window.clearTimeout(saveTimersRef.current[questionId]);
      }
      const runSave = () => {
        apiFetch('/api/student/save-answer', {
          method: 'POST',
          body: JSON.stringify({
            question_id: questionId,
            answer: payload,
            current_question_index: qIdx,
          }),
        }).catch(() => {});
      };
      if (immediate) {
        runSave();
      } else {
        saveTimersRef.current[questionId] = window.setTimeout(runSave, 400);
      }
    },
    []
  );

  // Reset matching left-selection when switching questions
  useEffect(() => {
    setSelectedLeftId(null);
  }, [currentIdx]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-slate-200 border-t-blue-900" />
          <p className="mt-4 text-sm font-medium text-slate-600">Memuat lembar soal CBT...</p>
        </div>
      </div>
    );
  }

  if (error || !sessionData) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-red-600" />
          <h2 className="mt-3 font-display text-lg font-bold text-slate-900">Tidak Dapat Memuat Ujian</h2>
          <p className="mt-1 text-sm text-slate-600">{error || 'Sesi tidak ditemukan.'}</p>
          <button
            type="button"
            onClick={() => onFinishToLogin()}
            className="mt-5 min-h-[44px] rounded-xl bg-blue-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-950"
          >
            Kembali ke Login
          </button>
        </div>
      </div>
    );
  }

  // Completion Screen
  if (result) {
    const mins = Math.floor(result.durationSeconds / 60);
    const secs = result.durationSeconds % 60;
    const durationLabel = mins > 0 ? `${mins} menit ${secs} detik` : `${secs} detik`;

    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 sm:p-6">
        <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 text-center sm:p-10">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-50 border border-emerald-200">
            <CheckCircle2 className="h-9 w-9 text-emerald-600" />
          </div>
          <p className="mt-4 text-xs font-semibold text-blue-900">
            {settings.school_name} · Mapel {settings.subject_name}
          </p>
          <h1 className="mt-2 font-display text-2xl font-bold text-slate-900 sm:text-3xl text-balance">
            Terima kasih {result.studentName} sudah mengerjakan dengan baik!
          </h1>
          <p className="mt-3 text-base text-slate-700 leading-relaxed">
            Kamu berhasil mengerjakan dalam waktu{' '}
            <span className="font-mono font-bold text-blue-950">{durationLabel}</span> dengan jumlah
            soal yang benar{' '}
            <span className="font-mono font-bold text-emerald-700">
              {result.correctCount} dari {result.totalQuestions}
            </span>{' '}
            soal.
          </p>

          <div className="mt-6 grid grid-cols-3 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-center">
            <div>
              <span className="block text-xs text-slate-500">Kelas</span>
              <span className="mt-0.5 block font-mono text-base font-bold text-slate-900">
                {result.classLevel}
              </span>
            </div>
            <div>
              <span className="block text-xs text-slate-500">Soal Benar</span>
              <span className="mt-0.5 block font-mono text-base font-bold tabular-nums text-emerald-700">
                {result.correctCount}/{result.totalQuestions}
              </span>
            </div>
            <div>
              <span className="block text-xs text-slate-500">Skor Total</span>
              <span className="mt-0.5 block font-mono text-base font-bold tabular-nums text-blue-950">
                {result.totalScore}/{result.maxScore}
              </span>
            </div>
          </div>

          <p className="mt-6 text-xs text-slate-500">
            Kembali ke halaman login secara otomatis dalam{' '}
            <span className="font-mono font-semibold text-slate-800 tabular-nums">
              {redirectCountdown} detik
            </span>
            .
          </p>

          <button
            type="button"
            onClick={() => onFinishToLogin()}
            className="mt-4 min-h-[46px] w-full rounded-xl bg-blue-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-950"
          >
            Kembali ke Halaman Login Sekarang
          </button>
        </div>
      </div>
    );
  }

  const { student, exam, questions } = sessionData;
  const currentQ = questions[currentIdx];
  const currentAnswer = answers[currentQ.id] || {};

  const isQuestionAnswered = (q: ExamQuestion) => {
    const a = answers[q.id];
    if (!a) return false;
    if (q.type === 'pilihan_ganda') return Boolean(a.selectedChoiceId);
    if (q.type === 'benar_salah') return typeof a.selectedBoolean === 'boolean';
    if (q.type === 'menjodohkan') {
      return Boolean(a.pairs && Object.keys(a.pairs).length > 0);
    }
    if (q.type === 'mengurutkan') return Boolean(a.order && a.order.length > 0);
    return Boolean(a.textAnswer && a.textAnswer.trim().length > 0);
  };

  const answeredTotal = questions.filter(isQuestionAnswered).length;

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  // Current ordering array fallback
  const orderItems = currentQ.options.orderItems || [];
  const currentOrderIds =
    currentAnswer.order && currentAnswer.order.length === orderItems.length
      ? currentAnswer.order
      : orderItems.map((o) => o.id);

  const moveOrderItem = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= currentOrderIds.length) return;
    const copy = [...currentOrderIds];
    const tmp = copy[idx];
    copy[idx] = copy[nextIdx];
    copy[nextIdx] = tmp;
    persistAnswer(currentQ.id, { order: copy }, currentIdx, true);
  };

  const handleMatchRightClick = (rightId: string) => {
    if (!selectedLeftId) return;
    const existingPairs = { ...(currentAnswer.pairs || {}) };
    existingPairs[selectedLeftId] = rightId;
    persistAnswer(currentQ.id, { pairs: existingPairs }, currentIdx, true);
    setSelectedLeftId(null);
  };

  const removeMatchPair = (leftId: string) => {
    const existingPairs = { ...(currentAnswer.pairs || {}) };
    delete existingPairs[leftId];
    persistAnswer(currentQ.id, { pairs: existingPairs }, currentIdx, true);
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 select-none">
      {/* Compact CBT Header (fits 15% mobile height cap) */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <img
              src={settings.logo_path}
              alt={settings.school_name}
              referrerPolicy="no-referrer"
              className="h-8 w-8 shrink-0 rounded-md object-contain"
            />
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-bold text-slate-900">
                {exam.title}
              </p>
              <p className="truncate text-xs text-slate-500">
                {student.full_name} · NIPD {student.nipd} · Kelas {student.class_level}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <div
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold tabular-nums sm:text-sm ${
                remainingSeconds <= 300
                  ? 'border-red-300 bg-red-50 text-red-700'
                  : 'border-slate-200 bg-slate-50 text-slate-900'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{formatTimer(remainingSeconds)}</span>
            </div>

            <button
              type="button"
              onClick={() => setMobilePaletteOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 lg:hidden"
            >
              <Grid3X3 className="h-3.5 w-3.5" />
              <span>
                {answeredTotal}/{questions.length}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Fullscreen & Anti-cheat alert strip */}
      {(!isFullscreen || cheatBanner) && (
        <div className="border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-950 sm:px-6">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-700" />
              <span className="font-medium">
                {cheatBanner
                  ? `Peringatan Pengawasan (${cheatCount}x): ${cheatBanner}`
                  : 'Mode Layar Penuh diperlukan selama ujian berlangsung.'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {!isFullscreen && (
                <button
                  type="button"
                  onClick={enterFullscreen}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-900 whitespace-nowrap"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  Aktifkan Layar Penuh
                </button>
              )}
              {cheatBanner && (
                <button
                  type="button"
                  onClick={() => setCheatBanner(null)}
                  className="font-semibold text-amber-900 hover:underline"
                >
                  Tutup
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Responsive CBT Workspace */}
      <div className="mx-auto grid w-full max-w-[1440px] flex-1 grid-cols-1 gap-6 px-4 py-5 pb-24 sm:px-6 lg:grid-cols-12 lg:py-6 lg:pb-8">
        {/* Question Area */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 sm:p-7 lg:col-span-8">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                <span className="font-mono text-sm font-bold text-blue-950">
                  Soal No. {currentIdx + 1} dari {questions.length}
                </span>
                <span aria-hidden="true">·</span>
                <span>{QUESTION_TYPE_LABELS[currentQ.type]}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{currentQ.points} Poin</span>
              </div>
              <span className="text-xs font-medium text-slate-500">
                {isQuestionAnswered(currentQ) ? 'Sudah Dijawab' : 'Belum Dijawab'}
              </span>
            </div>

            {/* Question Stem */}
            <div className="mt-5">
              <p className="whitespace-pre-wrap text-base leading-relaxed text-slate-900 sm:text-lg">
                {currentQ.prompt_text}
              </p>

              {currentQ.prompt_image && (
                <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-2">
                  <img
                    src={currentQ.prompt_image}
                    alt={`Gambar Soal ${currentIdx + 1}`}
                    referrerPolicy="no-referrer"
                    className="mx-auto max-h-72 rounded-lg object-contain"
                  />
                </div>
              )}
            </div>

            {/* Answer Interface by Type */}
            <div className="mt-6">
              {/* 1. PILIHAN GANDA */}
              {currentQ.type === 'pilihan_ganda' && currentQ.options.choices && (
                <div className="space-y-3">
                  {currentQ.options.choices.map((choice) => {
                    const selected = currentAnswer.selectedChoiceId === choice.id;
                    return (
                      <button
                        key={choice.id}
                        type="button"
                        onClick={() =>
                          persistAnswer(
                            currentQ.id,
                            { selectedChoiceId: choice.id },
                            currentIdx,
                            true
                          )
                        }
                        className={`flex min-h-[52px] w-full items-start gap-3.5 rounded-xl border p-3.5 text-left transition-colors ${
                          selected
                            ? 'border-blue-900 bg-blue-50/70 text-slate-950'
                            : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold uppercase ${
                            selected
                              ? 'bg-blue-900 text-white'
                              : 'border border-slate-300 bg-slate-50 text-slate-700'
                          }`}
                        >
                          {choice.id}
                        </span>
                        <div className="flex-1 space-y-2">
                          <span className="block text-sm leading-relaxed sm:text-base">
                            {choice.text}
                          </span>
                          {choice.image && (
                            <img
                              src={choice.image}
                              alt={`Pilihan ${choice.id}`}
                              referrerPolicy="no-referrer"
                              className="max-h-40 rounded-lg border border-slate-200 object-contain"
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 2. BENAR / SALAH */}
              {currentQ.type === 'benar_salah' && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {[
                    { val: true, label: 'Benar' },
                    { val: false, label: 'Salah' },
                  ].map((opt) => {
                    const selected = currentAnswer.selectedBoolean === opt.val;
                    return (
                      <button
                        key={String(opt.val)}
                        type="button"
                        onClick={() =>
                          persistAnswer(
                            currentQ.id,
                            { selectedBoolean: opt.val },
                            currentIdx,
                            true
                          )
                        }
                        className={`flex min-h-[60px] items-center justify-center gap-2.5 rounded-xl border px-5 py-4 text-base font-semibold transition-colors ${
                          selected
                            ? 'border-blue-900 bg-blue-900 text-white'
                            : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        {selected && <Check className="h-5 w-5" />}
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 3. MENJODOHKAN */}
              {currentQ.type === 'menjodohkan' && (
                <div className="space-y-4">
                  <p className="text-xs font-medium text-slate-600">
                    Cara menjawab: Pilih satu item di kolom kiri, lalu ketuk pasangannya yang tepat di kolom kanan.
                  </p>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {/* Left Column */}
                    <div className="space-y-2.5">
                      <span className="block text-xs font-semibold text-slate-500">
                        Pernyataan / Item Kiri
                      </span>
                      {(currentQ.options.leftItems || []).map((left, idx) => {
                        const pairedRightId = currentAnswer.pairs?.[left.id];
                        const pairedRight = (currentQ.options.rightItems || []).find(
                          (r) => r.id === pairedRightId
                        );
                        const isSelecting = selectedLeftId === left.id;
                        return (
                          <div
                            key={left.id}
                            className={`rounded-xl border p-3 transition-colors ${
                              isSelecting
                                ? 'border-blue-900 bg-blue-50'
                                : pairedRight
                                ? 'border-emerald-300 bg-emerald-50/50'
                                : 'border-slate-200 bg-white'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedLeftId(isSelecting ? null : left.id)
                              }
                              className="flex w-full items-start gap-2.5 text-left"
                            >
                              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-100 font-mono text-xs font-bold text-slate-700">
                                {idx + 1}
                              </span>
                              <div className="flex-1">
                                <span className="block text-sm font-medium text-slate-900">
                                  {left.text}
                                </span>
                                {left.image && (
                                  <img
                                    src={left.image}
                                    alt={left.text}
                                    referrerPolicy="no-referrer"
                                    className="mt-2 max-h-24 rounded object-contain"
                                  />
                                )}
                              </div>
                            </button>
                            {pairedRight && (
                              <div className="mt-2 flex items-center justify-between gap-2 border-t border-emerald-200/70 pt-2 text-xs text-emerald-900">
                                <span className="flex items-center gap-1.5 font-medium">
                                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                                  {pairedRight.text}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => removeMatchPair(left.id)}
                                  className="inline-flex items-center gap-1 font-semibold text-red-700 hover:underline"
                                >
                                  <Unlink className="h-3 w-3" />
                                  Lepas
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* Right Column */}
                    <div className="space-y-2.5">
                      <span className="block text-xs font-semibold text-slate-500">
                        Pasangan Jawaban Kanan
                      </span>
                      {(currentQ.options.rightItems || []).map((right, idx) => {
                        const isUsed = Object.values(currentAnswer.pairs || {}).includes(right.id);
                        return (
                          <button
                            key={right.id}
                            type="button"
                            onClick={() => handleMatchRightClick(right.id)}
                            disabled={!selectedLeftId}
                            className={`flex min-h-[52px] w-full items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                              selectedLeftId
                                ? 'border-blue-300 bg-white hover:border-blue-900 hover:bg-blue-50'
                                : isUsed
                                ? 'border-emerald-200 bg-emerald-50/40 text-slate-700'
                                : 'border-slate-200 bg-slate-50 text-slate-700'
                            }`}
                          >
                            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-slate-200/80 font-mono text-xs font-bold text-slate-700">
                              {String.fromCharCode(65 + idx)}
                            </span>
                            <div className="flex-1">
                              <span className="block text-sm text-slate-900">{right.text}</span>
                              {right.image && (
                                <img
                                  src={right.image}
                                  alt={right.text}
                                  referrerPolicy="no-referrer"
                                  className="mt-2 max-h-24 rounded object-contain"
                                />
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* 4. MENGURUTKAN */}
              {currentQ.type === 'mengurutkan' && (
                <div className="space-y-3">
                  <p className="text-xs font-medium text-slate-600">
                    Gunakan tombol panah Naik / Turun untuk menyusun langkah dari urutan ke-1 hingga terakhir.
                  </p>
                  {currentOrderIds.map((itemId, idx) => {
                    const item = orderItems.find((o) => o.id === itemId);
                    if (!item) return null;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-900 font-mono text-xs font-bold text-white">
                          {idx + 1}
                        </span>
                        <span className="flex-1 text-sm text-slate-900 sm:text-base">
                          {item.text}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => moveOrderItem(idx, -1)}
                            disabled={idx === 0}
                            aria-label="Geser ke atas"
                            className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                          >
                            <ArrowUp className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveOrderItem(idx, 1)}
                            disabled={idx === currentOrderIds.length - 1}
                            aria-label="Geser ke bawah"
                            className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 bg-slate-50 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                          >
                            <ArrowDown className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 5. ESAI SINGKAT */}
              {currentQ.type === 'esai' && (
                <div className="space-y-2">
                  {currentQ.options.hint && (
                    <p className="text-xs text-slate-500">Petunjuk: {currentQ.options.hint}</p>
                  )}
                  <textarea
                    rows={3}
                    value={currentAnswer.textAnswer || ''}
                    onChange={(e) =>
                      persistAnswer(currentQ.id, { textAnswer: e.target.value }, currentIdx, false)
                    }
                    placeholder="Ketik jawaban esai singkat Anda di sini..."
                    className="w-full rounded-xl border border-slate-300 bg-white p-4 text-sm text-slate-900 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15 sm:text-base"
                  />
                </div>
              )}

              {/* 6. URAIAN PANJANG */}
              {currentQ.type === 'uraian' && (
                <div className="space-y-2">
                  {currentQ.options.hint && (
                    <p className="text-xs text-slate-500">Petunjuk: {currentQ.options.hint}</p>
                  )}
                  <textarea
                    rows={6}
                    value={currentAnswer.textAnswer || ''}
                    onChange={(e) =>
                      persistAnswer(currentQ.id, { textAnswer: e.target.value }, currentIdx, false)
                    }
                    placeholder="Jelaskan jawaban uraian Anda secara lengkap dan terstruktur..."
                    className="w-full rounded-xl border border-slate-300 bg-white p-4 text-sm text-slate-900 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15 sm:text-base"
                  />
                  <div className="text-right font-mono text-xs text-slate-500">
                    {(currentAnswer.textAnswer || '').trim().split(/\s+/).filter(Boolean).length} kata
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Desktop Navigation Footer */}
          <div className="mt-8 hidden items-center justify-between gap-4 border-t border-slate-100 pt-5 lg:flex">
            <button
              type="button"
              onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
              disabled={currentIdx === 0}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ArrowLeft className="h-4 w-4" />
              Sebelumnya
            </button>

            <div className="flex items-center gap-3">
              {currentIdx < questions.length - 1 ? (
                <button
                  type="button"
                  onClick={() => setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-blue-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-950"
                >
                  Berikutnya
                  <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmOpen(true)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-700 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
                >
                  <Send className="h-4 w-4" />
                  Submit Soal
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Desktop Sidebar Question Palette */}
        <aside className="hidden flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 lg:col-span-4 lg:flex">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">Navigasi Nomor Soal</h3>
            <p className="mt-1 text-xs text-slate-500">
              Terjawab {answeredTotal} dari {questions.length} soal · Pelanggaran: {cheatCount}
            </p>

            <div className="mt-5 grid grid-cols-5 gap-2.5">
              {questions.map((q, idx) => {
                const answered = isQuestionAnswered(q);
                const active = idx === currentIdx;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setCurrentIdx(idx)}
                    className={`flex h-11 items-center justify-center rounded-xl border font-mono text-sm font-bold transition-colors ${
                      active
                        ? 'border-blue-900 bg-blue-900 text-white'
                        : answered
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-8 border-t border-slate-100 pt-5">
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-800"
            >
              <Send className="h-4 w-4" />
              Kumpulkan Ujian (Submit)
            </button>
          </div>
        </aside>
      </div>

      {/* Mobile Fixed Bottom Action Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white px-4 py-2.5 lg:hidden">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
            disabled={currentIdx === 0}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 disabled:opacity-40"
          >
            <ArrowLeft className="h-4 w-4" />
            Prev
          </button>

          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-semibold text-white"
          >
            <Send className="h-3.5 w-3.5" />
            Submit
          </button>

          <button
            type="button"
            onClick={() => setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))}
            disabled={currentIdx === questions.length - 1}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-blue-900 px-3.5 text-xs font-semibold text-white disabled:opacity-40"
          >
            Next
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Mobile Question Palette Drawer */}
      {mobilePaletteOpen && (
        <div className="fixed inset-0 z-50 flex items-end bg-slate-950/50 lg:hidden">
          <div className="w-full rounded-t-2xl bg-white p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Daftar Soal ({answeredTotal}/{questions.length})
              </h3>
              <button
                type="button"
                onClick={() => setMobilePaletteOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 grid max-h-64 grid-cols-5 gap-2.5 overflow-y-auto">
              {questions.map((q, idx) => {
                const answered = isQuestionAnswered(q);
                const active = idx === currentIdx;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setCurrentIdx(idx);
                      setMobilePaletteOpen(false);
                    }}
                    className={`flex h-11 items-center justify-center rounded-xl border font-mono text-sm font-bold ${
                      active
                        ? 'border-blue-900 bg-blue-900 text-white'
                        : answered
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                        : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Confirm Submit Modal */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6">
            <h3 className="font-display text-lg font-bold text-slate-900">
              Konfirmasi Pengumpulan Ujian
            </h3>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed">
              Anda telah menjawab{' '}
              <span className="font-mono font-bold text-slate-900">
                {answeredTotal} dari {questions.length}
              </span>{' '}
              soal. Setelah dikumpulkan, Anda tidak dapat mengerjakan ulang tanpa izin guru pengawas.
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={submitting}
                className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Periksa Lagi
              </button>
              <button
                type="button"
                onClick={handleFinalSubmit}
                disabled={submitting}
                className="min-h-[42px] rounded-xl bg-emerald-700 px-5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {submitting ? 'Mengoreksi AI & Menyimpan...' : 'Ya, Submit Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
