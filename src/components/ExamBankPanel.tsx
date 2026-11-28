import {
  Download,
  FileText,
  ImagePlus,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type {
  ClassLevel,
  ExamQuestion,
  ExamRecord,
  MatchingItem,
  MultipleChoiceOption,
  OrderingItem,
  QuestionAnswerKey,
  QuestionOptions,
  QuestionType,
  SchoolSettings,
} from '../types';
import { QUESTION_TYPE_LABELS } from '../types';
import { apiFetch } from '../utils/api';
import { downloadExamPdf } from '../utils/pdfGenerator';

interface ExamBankPanelProps {
  settings: SchoolSettings;
}

export function ExamBankPanel({ settings }: ExamBankPanelProps) {
  const [exams, setExams] = useState<ExamRecord[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<number | null>(null);
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [loadingExams, setLoadingExams] = useState(true);
  const [loadingQuestions, setLoadingQuestions] = useState(false);

  // New Exam Modal
  const [showNewExam, setShowNewExam] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newClass, setNewClass] = useState<ClassLevel | 'ALL'>('ALL');
  const [newDuration, setNewDuration] = useState(45);

  // AI Import state
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiRawText, setAiRawText] = useState('');
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiImporting, setAiImporting] = useState(false);
  const [aiStatus, setAiStatus] = useState<string | null>(null);

  // Manual Question Editor state
  const [showQEditor, setShowQEditor] = useState(false);
  const [editingQId, setEditingQId] = useState<number | null>(null);
  const [qType, setQType] = useState<QuestionType>('pilihan_ganda');
  const [qPrompt, setQPrompt] = useState('');
  const [qPromptImage, setQPromptImage] = useState<string | null>(null);
  const [qPoints, setQPoints] = useState(10);
  const [qExplanation, setQExplanation] = useState('');

  // Type-specific fields
  const [choices, setChoices] = useState<MultipleChoiceOption[]>([
    { id: 'a', text: '', image: null },
    { id: 'b', text: '', image: null },
    { id: 'c', text: '', image: null },
    { id: 'd', text: '', image: null },
  ]);
  const [correctChoiceId, setCorrectChoiceId] = useState('a');
  const [correctBoolean, setCorrectBoolean] = useState(true);
  const [leftItems, setLeftItems] = useState<MatchingItem[]>([
    { id: 'l1', text: '', image: null },
    { id: 'l2', text: '', image: null },
  ]);
  const [rightItems, setRightItems] = useState<MatchingItem[]>([
    { id: 'r1', text: '', image: null },
    { id: 'r2', text: '', image: null },
  ]);
  const [matchPairs, setMatchPairs] = useState<Record<string, string>>({ l1: 'r1', l2: 'r2' });
  const [orderItems, setOrderItems] = useState<OrderingItem[]>([
    { id: 'o1', text: '' },
    { id: 'o2', text: '' },
    { id: 'o3', text: '' },
  ]);
  const [sampleAnswer, setSampleAnswer] = useState('');
  const [rubric, setRubric] = useState('');
  const [savingQ, setSavingQ] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadExams = useCallback(async () => {
    setLoadingExams(true);
    try {
      const list = await apiFetch<ExamRecord[]>('/api/exams');
      setExams(list);
      if (list.length > 0 && !selectedExamId) {
        setSelectedExamId(list[0].id);
      }
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setLoadingExams(false);
    }
  }, [selectedExamId]);

  const loadQuestions = useCallback(async (examId: number) => {
    setLoadingQuestions(true);
    try {
      const qList = await apiFetch<ExamQuestion[]>(`/api/exams/${examId}/questions`);
      setQuestions(qList);
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setLoadingQuestions(false);
    }
  }, []);

  useEffect(() => {
    loadExams();
  }, [loadExams]);

  useEffect(() => {
    if (selectedExamId) {
      loadQuestions(selectedExamId);
    } else {
      setQuestions([]);
    }
  }, [selectedExamId, loadQuestions]);

  const selectedExam = exams.find((e) => e.id === selectedExamId) || null;

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const created = await apiFetch<ExamRecord>('/api/exams', {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle,
          exam_code: newCode,
          class_level: newClass,
          duration_minutes: newDuration,
        }),
      });
      setShowNewExam(false);
      setNewTitle('');
      setNewCode('');
      await loadExams();
      setSelectedExamId(created.id);
    } catch (err: any) {
      setErrorMsg(err.message);
    }
  };

  const handleToggleExamActive = async (exam: ExamRecord) => {
    await apiFetch(`/api/exams/${exam.id}`, {
      method: 'PUT',
      body: JSON.stringify({ is_active: exam.is_active ? 0 : 1 }),
    });
    await loadExams();
  };

  const handleDeleteExam = async (exam: ExamRecord) => {
    await apiFetch(`/api/exams/${exam.id}`, { method: 'DELETE' });
    if (selectedExamId === exam.id) setSelectedExamId(null);
    await loadExams();
  };

  const uploadSingleImage = async (file: File): Promise<string | null> => {
    const fd = new FormData();
    fd.append('image', file);
    const res = await apiFetch<{ url: string }>('/api/upload-image', {
      method: 'POST',
      body: fd,
    });
    return res.url;
  };

  const handleAiImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExamId) return;
    setAiImporting(true);
    setAiStatus(null);
    setErrorMsg(null);
    try {
      const fd = new FormData();
      if (aiFile) fd.append('document', aiFile);
      if (aiRawText.trim()) fd.append('rawText', aiRawText.trim());
      if (aiInstruction.trim()) fd.append('instruction', aiInstruction.trim());

      const res = await apiFetch<{ importedCount: number }>(
        `/api/exams/${selectedExamId}/import-ai`,
        {
          method: 'POST',
          body: fd,
        }
      );
      setAiStatus(`Berhasil menghasilkan ${res.importedCount} butir soal dari dokumen dengan AI.`);
      setAiFile(null);
      setAiRawText('');
      await loadQuestions(selectedExamId);
      await loadExams();
    } catch (err: any) {
      setErrorMsg(err.message || 'Gagal memproses dokumen dengan AI.');
    } finally {
      setAiImporting(false);
    }
  };

  const resetQuestionEditor = () => {
    setEditingQId(null);
    setQType('pilihan_ganda');
    setQPrompt('');
    setQPromptImage(null);
    setQPoints(10);
    setQExplanation('');
    setChoices([
      { id: 'a', text: '', image: null },
      { id: 'b', text: '', image: null },
      { id: 'c', text: '', image: null },
      { id: 'd', text: '', image: null },
    ]);
    setCorrectChoiceId('a');
    setCorrectBoolean(true);
    setLeftItems([
      { id: 'l1', text: '', image: null },
      { id: 'l2', text: '', image: null },
    ]);
    setRightItems([
      { id: 'r1', text: '', image: null },
      { id: 'r2', text: '', image: null },
    ]);
    setMatchPairs({ l1: 'r1', l2: 'r2' });
    setOrderItems([
      { id: 'o1', text: '' },
      { id: 'o2', text: '' },
      { id: 'o3', text: '' },
    ]);
    setSampleAnswer('');
    setRubric('');
  };

  const openEditQuestion = (q: ExamQuestion) => {
    setEditingQId(q.id);
    setQType(q.type);
    setQPrompt(q.prompt_text);
    setQPromptImage(q.prompt_image);
    setQPoints(q.points);
    setQExplanation(q.explanation || '');

    if (q.type === 'pilihan_ganda' && q.options.choices) {
      setChoices(q.options.choices);
      setCorrectChoiceId(q.answer_key?.correctChoiceId || 'a');
    } else if (q.type === 'benar_salah') {
      setCorrectBoolean(Boolean(q.answer_key?.correctBoolean));
    } else if (q.type === 'menjodohkan') {
      setLeftItems(q.options.leftItems || []);
      setRightItems(q.options.rightItems || []);
      setMatchPairs(q.answer_key?.pairs || {});
    } else if (q.type === 'mengurutkan') {
      setOrderItems(q.options.orderItems || []);
    } else {
      setSampleAnswer(q.answer_key?.sampleAnswer || '');
      setRubric(q.answer_key?.rubric || '');
    }
    setShowQEditor(true);
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExamId) return;
    setSavingQ(true);
    setErrorMsg(null);

    let options: QuestionOptions = {};
    let answer_key: QuestionAnswerKey = {};

    if (qType === 'pilihan_ganda') {
      options = { choices };
      answer_key = { correctChoiceId };
    } else if (qType === 'benar_salah') {
      answer_key = { correctBoolean };
    } else if (qType === 'menjodohkan') {
      options = { leftItems, rightItems };
      answer_key = { pairs: matchPairs };
    } else if (qType === 'mengurutkan') {
      // Save displayed order shuffled or as entered; correctOrder follows current entered order!
      const correctOrder = orderItems.map((o) => o.id);
      const shuffled = [...orderItems].sort((a, b) => a.text.localeCompare(b.text));
      options = { orderItems: shuffled };
      answer_key = { correctOrder };
    } else {
      answer_key = { sampleAnswer, rubric: rubric || sampleAnswer };
    }

    try {
      if (editingQId) {
        await apiFetch(`/api/questions/${editingQId}`, {
          method: 'PUT',
          body: JSON.stringify({
            type: qType,
            prompt_text: qPrompt,
            prompt_image: qPromptImage,
            options,
            answer_key,
            explanation: qExplanation,
            points: qPoints,
          }),
        });
      } else {
        await apiFetch(`/api/exams/${selectedExamId}/questions`, {
          method: 'POST',
          body: JSON.stringify({
            type: qType,
            prompt_text: qPrompt,
            prompt_image: qPromptImage,
            options,
            answer_key,
            explanation: qExplanation,
            points: qPoints,
          }),
        });
      }
      setShowQEditor(false);
      resetQuestionEditor();
      await loadQuestions(selectedExamId);
      await loadExams();
    } catch (err: any) {
      setErrorMsg(err.message);
    } finally {
      setSavingQ(false);
    }
  };

  const handleDeleteQuestion = async (qId: number) => {
    if (!selectedExamId) return;
    await apiFetch(`/api/questions/${qId}`, { method: 'DELETE' });
    await loadQuestions(selectedExamId);
    await loadExams();
  };

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {errorMsg}
        </div>
      )}

      {/* Exam Selector & Creation Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              Daftar Paket Ujian & Kode Soal
            </h2>
            <p className="text-xs text-slate-500">
              Pilih paket ujian untuk mengelola butir soal, import PDF AI, atau mengunduh PDF ber-Kop.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowNewExam(true)}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-950 whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            Buat Paket Ujian
          </button>
        </div>

        {loadingExams ? (
          <p className="mt-4 text-sm text-slate-500">Memuat paket ujian...</p>
        ) : exams.length === 0 ? (
          <p className="mt-4 text-sm text-slate-500">Belum ada paket ujian.</p>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {exams.map((exam) => {
              const isSelected = exam.id === selectedExamId;
              return (
                <div
                  key={exam.id}
                  onClick={() => setSelectedExamId(exam.id)}
                  className={`cursor-pointer rounded-xl border p-4 transition-colors ${
                    isSelected
                      ? 'border-blue-900 bg-blue-50/50'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-blue-950">
                      {exam.exam_code}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleExamActive(exam);
                        }}
                        className={`text-xs font-semibold ${
                          exam.is_active ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {exam.is_active ? 'Aktif' : 'Nonaktif'}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteExam(exam);
                        }}
                        aria-label="Hapus ujian"
                        className="text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <h3 className="mt-1.5 font-display text-sm font-bold text-slate-900 line-clamp-2">
                    {exam.title}
                  </h3>
                  <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">
                    <span>Kelas {exam.class_level === 'ALL' ? 'VII-IX' : exam.class_level}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{exam.question_count ?? 0} soal</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{exam.duration_minutes} mnt</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Exam Workspace */}
      {selectedExam && (
        <>
          {/* AI Generator + PDF Downloads */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* AI Document Question Generator */}
            <form
              onSubmit={handleAiImport}
              className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-7"
            >
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-blue-900" />
                <span>Generator Soal Otomatis dari PDF / Word (.docx) / Teks</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Unggah naskah soal atau bahan ajar Informatika (PDF, DOCX, TXT). AI akan memetakan soal ke 6 tipe CBT secara otomatis.
              </p>

              {aiStatus && (
                <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                  {aiStatus}
                </div>
              )}

              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                    <Upload className="h-4 w-4" />
                    <span>{aiFile ? aiFile.name : 'Pilih File PDF / DOCX / TXT'}</span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt"
                      className="hidden"
                      onChange={(e) => setAiFile(e.target.files?.[0] || null)}
                    />
                  </label>
                  {aiFile && (
                    <button
                      type="button"
                      onClick={() => setAiFile(null)}
                      className="text-xs font-semibold text-red-600 hover:underline"
                    >
                      Hapus File
                    </button>
                  )}
                </div>

                <textarea
                  rows={2}
                  value={aiRawText}
                  onChange={(e) => setAiRawText(e.target.value)}
                  placeholder="Atau tempel teks materi / daftar soal di sini..."
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs text-slate-900 focus:border-blue-900 focus:outline-none sm:text-sm"
                />

                <input
                  type="text"
                  value={aiInstruction}
                  onChange={(e) => setAiInstruction(e.target.value)}
                  placeholder="Instruksi opsional (misal: Buatkan 5 soal PG, 2 Benar/Salah, 1 Menjodohkan, 1 Mengurutkan, 1 Uraian)"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs text-slate-900 focus:border-blue-900 focus:outline-none sm:text-sm"
                />

                <button
                  type="submit"
                  disabled={aiImporting || (!aiFile && !aiRawText.trim())}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-blue-900 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-950 disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />
                  {aiImporting ? 'Memproses Dokumen dengan AI...' : 'Generate Soal ke Website'}
                </button>
              </div>
            </form>

            {/* Export Exam PDFs with School Kop */}
            <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-5">
              <div>
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                  <FileText className="h-4 w-4 text-blue-900" />
                  <span>Cetak & Unduh PDF Ber-Kop Sekolah</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Setiap dokumen PDF otomatis menyertakan Kop Resmi {settings.school_name}.
                </p>
              </div>

              <div className="mt-4 space-y-2.5">
                <button
                  type="button"
                  disabled={questions.length === 0}
                  onClick={() => downloadExamPdf(selectedExam, questions, settings, false)}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  <span>Download PDF Soal (Tanpa Kunci Jawaban)</span>
                  <Download className="h-4 w-4 text-slate-600" />
                </button>
                <button
                  type="button"
                  disabled={questions.length === 0}
                  onClick={() => downloadExamPdf(selectedExam, questions, settings, true)}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <span>Download PDF Soal + Kunci Jawaban</span>
                  <Download className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetQuestionEditor();
                    setShowQEditor(true);
                  }}
                  className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-blue-900 bg-blue-50/70 px-4 py-2.5 text-xs font-semibold text-blue-950 hover:bg-blue-100"
                >
                  <Plus className="h-4 w-4" />
                  Input Soal Manual (6 Jenis Soal + Gambar)
                </button>
              </div>
            </div>
          </div>

          {/* Question List */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-base font-bold text-slate-900">
                Daftar Butir Soal ({questions.length})
              </h3>
              <span className="font-mono text-xs text-slate-500">
                Kode: {selectedExam.exam_code}
              </span>
            </div>

            {loadingQuestions ? (
              <p className="py-6 text-sm text-slate-500">Memuat daftar soal...</p>
            ) : questions.length === 0 ? (
              <p className="py-6 text-sm text-slate-500">
                Belum ada soal. Gunakan generator AI atau input manual di atas.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {questions.map((q, idx) => (
                  <div key={q.id} className="py-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="font-mono font-bold text-blue-950">No. {idx + 1}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-700">
                            {QUESTION_TYPE_LABELS[q.type]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{q.points} Poin</span>
                        </div>
                        <p className="text-sm text-slate-900 whitespace-pre-wrap">
                          {q.prompt_text}
                        </p>
                        {q.prompt_image && (
                          <img
                            src={q.prompt_image}
                            alt="Gambar soal"
                            referrerPolicy="no-referrer"
                            className="mt-2 max-h-28 rounded-lg border border-slate-200 object-contain"
                          />
                        )}
                        {q.type === 'pilihan_ganda' && q.options.choices && (
                          <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 text-xs text-slate-600">
                            {q.options.choices.map((c) => (
                              <div
                                key={c.id}
                                className={
                                  q.answer_key?.correctChoiceId === c.id
                                    ? 'font-semibold text-emerald-700'
                                    : ''
                                }
                              >
                                {c.id.toUpperCase()}. {c.text}
                                {q.answer_key?.correctChoiceId === c.id ? ' (Kunci)' : ''}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditQuestion(q)}
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteQuestion(q.id)}
                          className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          Hapus
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* New Exam Modal */}
      {showNewExam && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleCreateExam}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-slate-900">Buat Paket Ujian Baru</h3>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Judul Ujian</label>
              <input
                type="text"
                required
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Contoh: UAS Informatika Semester Ganjil"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Kode Soal</label>
                <input
                  type="text"
                  required
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                  placeholder="INF-VII-02"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Target Kelas</label>
                <select
                  value={newClass}
                  onChange={(e) => setNewClass(e.target.value as ClassLevel | 'ALL')}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="ALL">Semua (VII, VIII, IX)</option>
                  <option value="VII">Kelas VII</option>
                  <option value="VIII">Kelas VIII</option>
                  <option value="IX">Kelas IX</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Durasi (Menit)</label>
              <input
                type="number"
                min={5}
                max={240}
                value={newDuration}
                onChange={(e) => setNewDuration(Number(e.target.value))}
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewExam(false)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Batal
              </button>
              <button
                type="submit"
                className="rounded-xl bg-blue-900 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-950"
              >
                Simpan Paket Ujian
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Question Editor Modal */}
      {showQEditor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-4">
          <form
            onSubmit={handleSaveQuestion}
            className="my-auto max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-lg font-bold text-slate-900">
                {editingQId ? 'Edit Butir Soal' : 'Tambah Soal Manual'}
              </h3>
              <button
                type="button"
                onClick={() => setShowQEditor(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Tutup
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Jenis Soal CBT</label>
                <select
                  value={qType}
                  onChange={(e) => setQType(e.target.value as QuestionType)}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {(Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).map((t) => (
                    <option key={t} value={t}>
                      {QUESTION_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Bobot Poin</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={qPoints}
                  onChange={(e) => setQPoints(Number(e.target.value))}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Teks Pertanyaan</label>
              <textarea
                rows={3}
                required
                value={qPrompt}
                onChange={(e) => setQPrompt(e.target.value)}
                placeholder="Tulis pertanyaan Informatika di sini..."
                className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm"
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>{qPromptImage ? 'Ganti Gambar Soal' : 'Tambah Gambar ke Soal'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (f) {
                        const url = await uploadSingleImage(f);
                        if (url) setQPromptImage(url);
                      }
                    }}
                  />
                </label>
                {qPromptImage && (
                  <div className="flex items-center gap-2">
                    <img
                      src={qPromptImage}
                      alt="Preview soal"
                      className="h-12 w-12 rounded border border-slate-200 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setQPromptImage(null)}
                      className="text-xs text-red-600 hover:underline"
                    >
                      Hapus
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Type-specific editor */}
            {qType === 'pilihan_ganda' && (
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <span className="block text-xs font-bold text-slate-700">
                  Opsi Jawaban (Klik radio untuk kunci benar, bisa tambah gambar per opsi)
                </span>
                {choices.map((c, idx) => (
                  <div key={c.id} className="flex flex-wrap items-center gap-2">
                    <input
                      type="radio"
                      name="correct-choice"
                      checked={correctChoiceId === c.id}
                      onChange={() => setCorrectChoiceId(c.id)}
                    />
                    <span className="w-5 font-mono text-xs font-bold uppercase">{c.id}.</span>
                    <input
                      type="text"
                      value={c.text}
                      onChange={(e) => {
                        const copy = [...choices];
                        copy[idx] = { ...copy[idx], text: e.target.value };
                        setChoices(copy);
                      }}
                      placeholder={`Teks pilihan ${c.id.toUpperCase()}`}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100">
                      <ImagePlus className="h-3.5 w-3.5" />
                      <span>{c.image ? 'Ubah' : 'Gambar'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (f) {
                            const url = await uploadSingleImage(f);
                            if (url) {
                              const copy = [...choices];
                              copy[idx] = { ...copy[idx], image: url };
                              setChoices(copy);
                            }
                          }
                        }}
                      />
                    </label>
                    {c.image && (
                      <img
                        src={c.image}
                        alt={`Opsi ${c.id}`}
                        className="h-8 w-8 rounded border border-slate-200 object-cover"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}

            {qType === 'benar_salah' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <span className="block text-xs font-bold text-slate-700">Kunci Jawaban</span>
                <div className="mt-2 flex gap-4">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="radio"
                      checked={correctBoolean === true}
                      onChange={() => setCorrectBoolean(true)}
                    />
                    Benar
                  </label>
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <input
                      type="radio"
                      checked={correctBoolean === false}
                      onChange={() => setCorrectBoolean(false)}
                    />
                    Salah
                  </label>
                </div>
              </div>
            )}

            {qType === 'menjodohkan' && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Pasangan Menjodohkan (Kiri ↔ Kanan Benar)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const nextNum = leftItems.length + 1;
                      const lid = `l${nextNum}`;
                      const rid = `r${nextNum}`;
                      setLeftItems([...leftItems, { id: lid, text: '', image: null }]);
                      setRightItems([...rightItems, { id: rid, text: '', image: null }]);
                      setMatchPairs({ ...matchPairs, [lid]: rid });
                    }}
                    className="text-xs font-semibold text-blue-900 hover:underline"
                  >
                    + Tambah Pasangan
                  </button>
                </div>
                {leftItems.map((l, idx) => {
                  const r = rightItems[idx] || { id: `r${idx + 1}`, text: '' };
                  return (
                    <div key={l.id} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={l.text}
                        onChange={(e) => {
                          const copy = [...leftItems];
                          copy[idx] = { ...copy[idx], text: e.target.value };
                          setLeftItems(copy);
                        }}
                        placeholder={`Item Kiri ${idx + 1}`}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      />
                      <input
                        type="text"
                        value={r.text}
                        onChange={(e) => {
                          const copy = [...rightItems];
                          copy[idx] = { ...copy[idx], text: e.target.value };
                          setRightItems(copy);
                          setMatchPairs({ ...matchPairs, [l.id]: r.id });
                        }}
                        placeholder={`Pasangan Benar ${idx + 1}`}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      />
                    </div>
                  );
                })}
              </div>
            )}

            {qType === 'mengurutkan' && (
              <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700">
                    Masukkan Langkah Sesuai Urutan Benar (1 → N)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setOrderItems([
                        ...orderItems,
                        { id: `o${orderItems.length + 1}`, text: '' },
                      ])
                    }
                    className="text-xs font-semibold text-blue-900 hover:underline"
                  >
                    + Tambah Langkah
                  </button>
                </div>
                {orderItems.map((item, idx) => (
                  <div key={item.id} className="flex items-center gap-2">
                    <span className="w-6 font-mono text-xs font-bold text-slate-600">
                      {idx + 1}.
                    </span>
                    <input
                      type="text"
                      value={item.text}
                      onChange={(e) => {
                        const copy = [...orderItems];
                        copy[idx] = { ...copy[idx], text: e.target.value };
                        setOrderItems(copy);
                      }}
                      placeholder={`Langkah ke-${idx + 1}`}
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                  </div>
                ))}
              </div>
            )}

            {(qType === 'esai' || qType === 'uraian') && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700">
                    Kunci / Contoh Jawaban (Acuan Koreksi AI)
                  </label>
                  <textarea
                    rows={2}
                    value={sampleAnswer}
                    onChange={(e) => setSampleAnswer(e.target.value)}
                    placeholder="Tulis jawaban ideal untuk referensi koreksi otomatis AI..."
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700">
                    Rubrik Penilaian (Opsional)
                  </label>
                  <input
                    type="text"
                    value={rubric}
                    onChange={(e) => setRubric(e.target.value)}
                    placeholder="Misal: Harus menyebutkan definisi dan minimal 2 contoh"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Pembahasan (Untuk PDF Kunci Jawaban)
              </label>
              <input
                type="text"
                value={qExplanation}
                onChange={(e) => setQExplanation(e.target.value)}
                placeholder="Penjelasan singkat jawaban benar..."
                className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowQEditor(false)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingQ}
                className="rounded-xl bg-blue-900 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-950"
              >
                {savingQ ? 'Menyimpan...' : 'Simpan Soal'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
