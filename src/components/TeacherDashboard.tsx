import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Unlock,
  Upload,
  UserPlus,
  Users,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AttemptAnswerDetail,
  AuthSessionInfo,
  CheatLogEntry,
  ClassLevel,
  MonitoringAttempt,
  SchoolSettings,
  StaffUser,
  StudentRecord,
} from '../types';
import { QUESTION_TYPE_LABELS } from '../types';
import { apiFetch, getAuthToken } from '../utils/api';
import { downloadResultsPdf } from '../utils/pdfGenerator';
import {
  downloadStudentTemplateXlsx,
  exportResultsToCsv,
  exportResultsToXlsx,
} from '../utils/spreadsheet';
import { ExamBankPanel } from './ExamBankPanel';

type DashboardTab =
  | 'monitoring'
  | 'exams'
  | 'students'
  | 'results'
  | 'teachers'
  | 'settings';

interface TeacherDashboardProps {
  auth: AuthSessionInfo;
  settings: SchoolSettings;
  onSettingsUpdated: (next: SchoolSettings) => void;
  onSessionRevoked: (reason: string) => void;
}

export function TeacherDashboard({
  auth,
  settings,
  onSettingsUpdated,
  onSessionRevoked,
}: TeacherDashboardProps) {
  const isAdmin = auth.principalType === 'admin';
  const [tab, setTab] = useState<DashboardTab>('monitoring');

  // Monitoring & Results State
  const [attempts, setAttempts] = useState<MonitoringAttempt[]>([]);
  const [cheatLogs, setCheatLogs] = useState<CheatLogEntry[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveAlert, setLiveAlert] = useState<string | null>(null);

  // Results filters (per Kelas or per Individu)
  const [filterClass, setFilterClass] = useState<'ALL' | ClassLevel>('ALL');
  const [filterSearch, setFilterSearch] = useState('');
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Answer inspection / AI grade override modal
  const [inspectAttempt, setInspectAttempt] = useState<MonitoringAttempt | null>(null);
  const [inspectAnswers, setInspectAnswers] = useState<AttemptAnswerDetail[]>([]);
  const [loadingInspect, setLoadingInspect] = useState(false);

  // Student Roster State
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [studentClassFilter, setStudentClassFilter] = useState<'ALL' | ClassLevel>('ALL');
  const [newNipd, setNewNipd] = useState('');
  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentClass, setNewStudentClass] = useState<ClassLevel>('VII');
  const [studentMsg, setStudentMsg] = useState<string | null>(null);
  const [importDefaultClass, setImportDefaultClass] = useState<ClassLevel>('VII');

  // Admin Teachers State
  const [teachers, setTeachers] = useState<StaffUser[]>([]);
  const [tUsername, setTUsername] = useState('');
  const [tFullName, setTFullName] = useState('');
  const [tSubject, setTSubject] = useState('Informatika');
  const [tPassword, setTPassword] = useState('');
  const [teacherMsg, setTeacherMsg] = useState<string | null>(null);

  // School Settings Form State
  const [sForm, setSForm] = useState<SchoolSettings>(settings);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    setSForm(settings);
  }, [settings]);

  const loadMonitoring = useCallback(async () => {
    try {
      const data = await apiFetch<{
        attempts: MonitoringAttempt[];
        cheatLogs: CheatLogEntry[];
      }>('/api/teacher/monitoring');
      setAttempts(data.attempts);
      setCheatLogs(data.cheatLogs);
    } catch {
      // handled silently
    }
  }, []);

  const loadStudents = useCallback(async () => {
    try {
      const list = await apiFetch<StudentRecord[]>('/api/students');
      setStudents(list);
    } catch {
      // ignore
    }
  }, []);

  const loadTeachers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const list = await apiFetch<StaffUser[]>('/api/admin/teachers');
      setTeachers(list);
    } catch {
      // ignore
    }
  }, [isAdmin]);

  useEffect(() => {
    loadMonitoring();
    loadStudents();
    loadTeachers();
  }, [loadMonitoring, loadStudents, loadTeachers]);

  // Real-Time WebSocket Connection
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
        if (msg.type === 'auth:ok') {
          setWsConnected(true);
        } else if (msg.type === 'session:revoked') {
          onSessionRevoked(msg.reason || 'Sesi Anda berakhir karena login di perangkat lain.');
        } else if (msg.type === 'monitor:update' && msg.attempt) {
          setAttempts((prev) => {
            const exists = prev.some((a) => a.attempt_id === msg.attempt.attempt_id);
            if (exists) {
              return prev.map((a) =>
                a.attempt_id === msg.attempt.attempt_id ? msg.attempt : a
              );
            }
            return [msg.attempt, ...prev];
          });
        } else if (msg.type === 'monitor:cheat_alert' && msg.alert) {
          setLiveAlert(
            `PERINGATAN: ${msg.alert.student_name} (Kelas ${msg.alert.class_level} · ${msg.alert.nipd}) — ${msg.alert.detail}`
          );
          if (msg.attempt) {
            setAttempts((prev) => {
              const exists = prev.some((a) => a.attempt_id === msg.attempt.attempt_id);
              if (exists) {
                return prev.map((a) =>
                  a.attempt_id === msg.attempt.attempt_id ? msg.attempt : a
                );
              }
              return [msg.attempt, ...prev];
            });
          }
          loadMonitoring();
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => setWsConnected(false);
    return () => ws.close();
  }, [loadMonitoring, onSessionRevoked]);

  const handleUnlockAttempt = async (attemptId: number) => {
    await apiFetch(`/api/teacher/attempts/${attemptId}/unlock`, { method: 'POST' });
    await loadMonitoring();
  };

  const openInspectModal = async (attempt: MonitoringAttempt) => {
    setInspectAttempt(attempt);
    setLoadingInspect(true);
    try {
      const list = await apiFetch<AttemptAnswerDetail[]>(
        `/api/teacher/attempts/${attempt.attempt_id}/answers`
      );
      setInspectAnswers(list);
    } finally {
      setLoadingInspect(false);
    }
  };

  const handleGradeOverride = async (
    attemptId: number,
    questionId: number,
    pointsEarned: number,
    isCorrect: boolean
  ) => {
    await apiFetch(`/api/teacher/attempts/${attemptId}/grade-override`, {
      method: 'POST',
      body: JSON.stringify({
        question_id: questionId,
        points_earned: pointsEarned,
        is_correct: isCorrect,
      }),
    });
    const list = await apiFetch<AttemptAnswerDetail[]>(
      `/api/teacher/attempts/${attemptId}/answers`
    );
    setInspectAnswers(list);
    await loadMonitoring();
  };

  // Filtered Results for Spreadsheet & PDF
  const filteredResults = useMemo(() => {
    return attempts.filter((a) => {
      if (filterClass !== 'ALL' && a.class_level !== filterClass) return false;
      if (filterSearch.trim()) {
        const q = filterSearch.trim().toLowerCase();
        const match =
          a.nipd.toLowerCase().includes(q) ||
          a.student_name.toLowerCase().includes(q) ||
          a.exam_code.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [attempts, filterClass, filterSearch]);

  const filterLabel = useMemo(() => {
    const parts: string[] = [];
    parts.push(filterClass === 'ALL' ? 'Semua Kelas (VII, VIII, IX)' : `Kelas ${filterClass}`);
    if (filterSearch.trim()) parts.push(`Individu "${filterSearch.trim()}"`);
    return parts.join(' - ');
  }, [filterClass, filterSearch]);

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setStudentMsg(null);
    try {
      await apiFetch('/api/students', {
        method: 'POST',
        body: JSON.stringify({
          nipd: newNipd.trim(),
          full_name: newStudentName.trim(),
          class_level: newStudentClass,
        }),
      });
      setNewNipd('');
      setNewStudentName('');
      setStudentMsg('Data murid berhasil ditambahkan.');
      await loadStudents();
    } catch (err: any) {
      setStudentMsg(err.message);
    }
  };

  const handleImportStudents = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStudentMsg(null);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('defaultClass', importDefaultClass);
    try {
      const res = await apiFetch<{ inserted: number; updated: number }>('/api/students/import', {
        method: 'POST',
        body: fd,
      });
      setStudentMsg(
        `Import selesai: ${res.inserted} murid baru ditambahkan, ${res.updated} murid diperbarui.`
      );
      await loadStudents();
    } catch (err: any) {
      setStudentMsg(err.message);
    } finally {
      e.target.value = '';
    }
  };

  const handleDeleteStudent = async (id: number) => {
    await apiFetch(`/api/students/${id}`, { method: 'DELETE' });
    await loadStudents();
  };

  const handleAddTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    setTeacherMsg(null);
    try {
      await apiFetch('/api/admin/teachers', {
        method: 'POST',
        body: JSON.stringify({
          username: tUsername.trim(),
          full_name: tFullName.trim(),
          subject: tSubject.trim(),
          password: tPassword,
        }),
      });
      setTUsername('');
      setTFullName('');
      setTPassword('');
      setTeacherMsg('Akun guru berhasil ditambahkan.');
      await loadTeachers();
    } catch (err: any) {
      setTeacherMsg(err.message);
    }
  };

  const handleToggleTeacher = async (t: StaffUser) => {
    await apiFetch(`/api/admin/teachers/${t.id}`, {
      method: 'PUT',
      body: JSON.stringify({ active: t.active ? 0 : 1 }),
    });
    await loadTeachers();
  };

  const handleDeleteTeacher = async (id: number) => {
    await apiFetch(`/api/admin/teachers/${id}`, { method: 'DELETE' });
    await loadTeachers();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsSavedMsg(null);
    const updated = await apiFetch<SchoolSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(sForm),
    });
    onSettingsUpdated(updated);
    setSettingsSavedMsg('Pengaturan sekolah & Kop Surat berhasil disimpan.');
  };

  const handleUploadSchoolLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('image', file);
    const res = await apiFetch<{ logo_path: string }>('/api/settings/upload-logo', {
      method: 'POST',
      body: fd,
    });
    onSettingsUpdated({ ...settings, logo_path: res.logo_path });
    setSettingsSavedMsg('Logo sekolah berhasil diperbarui.');
  };

  const handleUploadKopImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('image', file);
    const res = await apiFetch<{ kop_image_path: string }>('/api/settings/upload-kop', {
      method: 'POST',
      body: fd,
    });
    onSettingsUpdated({ ...settings, kop_image_path: res.kop_image_path });
    setSettingsSavedMsg('Gambar Kop Surat resmi berhasil diunggah.');
  };

  const handleSyncWebhook = async () => {
    setSyncMessage(null);
    try {
      const res = await apiFetch<{ syncedCount: number }>('/api/teacher/sync-spreadsheet', {
        method: 'POST',
        body: JSON.stringify({ records: filteredResults }),
      });
      setSyncMessage(`Berhasil mengirim ${res.syncedCount} baris data ke Spreadsheet tujuan.`);
    } catch (err: any) {
      setSyncMessage(err.message);
    }
  };

  const navItems: Array<{ id: DashboardTab; label: string; icon: React.ReactNode }> = [
    { id: 'monitoring', label: 'Monitoring Real-Time', icon: <Activity className="h-4 w-4" /> },
    { id: 'exams', label: 'Bank Soal & AI', icon: <BookOpen className="h-4 w-4" /> },
    { id: 'students', label: 'Data Murid (NIPD)', icon: <Users className="h-4 w-4" /> },
    { id: 'results', label: 'Hasil & Spreadsheet', icon: <FileSpreadsheet className="h-4 w-4" /> },
    ...(isAdmin
      ? [{ id: 'teachers' as DashboardTab, label: 'Manajemen Guru', icon: <UserPlus className="h-4 w-4" /> }]
      : []),
    { id: 'settings', label: 'Pengaturan Sekolah', icon: <Settings className="h-4 w-4" /> },
  ];

  const activeCount = attempts.filter((a) => a.status === 'in_progress').length;
  const submittedCount = attempts.filter((a) => a.status === 'submitted').length;
  const totalCheatEvents = attempts.reduce((acc, a) => acc + a.cheat_count + a.relogin_attempts, 0);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6 lg:py-7">
      {/* Live Cheat / Relogin Alert Banner */}
      {liveAlert && (
        <div className="mb-5 flex items-start justify-between gap-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-900">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <span>{liveAlert}</span>
          </div>
          <button
            type="button"
            onClick={() => setLiveAlert(null)}
            className="text-xs font-bold text-red-800 hover:underline whitespace-nowrap shrink-0"
          >
            Tandai Dibaca
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Responsive Sidebar / Mobile Tab Navigation */}
        <aside className="lg:col-span-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-2 lg:p-3">
            <div className="hidden border-b border-slate-100 px-3 pb-3 pt-1 lg:block">
              <p className="font-display text-sm font-bold text-slate-900">
                {isAdmin ? 'Panel Administrator' : 'Panel Guru Informatika'}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {wsConnected ? 'Koneksi Real-Time Terhubung' : 'Menghubungkan Real-Time...'}
              </p>
            </div>

            <nav className="flex gap-1 overflow-x-auto lg:mt-2 lg:flex-col">
              {navItems.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`flex min-h-[42px] shrink-0 items-center gap-2.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors sm:text-sm whitespace-nowrap ${
                      active
                        ? 'bg-blue-900 text-white'
                        : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </aside>

        {/* Main Workspace Content */}
        <div className="space-y-6 lg:col-span-9">
          {/* TAB 1: MONITORING REAL-TIME */}
          {tab === 'monitoring' && (
            <div className="space-y-6">
              {/* KPI Summary Strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-medium text-slate-500">Sedang Ujian</span>
                  <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-blue-950">
                    {activeCount}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-medium text-slate-500">Sudah Submit</span>
                  <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
                    {submittedCount}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-medium text-slate-500">Total Pelanggaran</span>
                  <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-red-700">
                    {totalCheatEvents}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <span className="text-xs font-medium text-slate-500">Total Murid Terdata</span>
                  <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
                    {students.length}
                  </p>
                </div>
              </div>

              {/* Live Student Table */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Pemantauan Pekerjaan Murid Real-Time
                    </h2>
                    <p className="text-xs text-slate-500">
                      Pantau progres, deteksi kecurangan, dan kontrol izin ujian ulang murid.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={loadMonitoring}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Segarkan
                  </button>
                </div>

                {attempts.length === 0 ? (
                  <p className="py-8 text-center text-sm text-slate-500">
                    Belum ada murid yang memulai ujian.
                  </p>
                ) : (
                  <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500">
                          <th className="py-2.5 pr-4 font-semibold">Murid & NIPD</th>
                          <th className="py-2.5 px-3 font-semibold">Kelas</th>
                          <th className="py-2.5 px-3 font-semibold">Kode Soal</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Progres</th>
                          <th className="py-2.5 px-3 font-semibold text-right">Pelanggaran</th>
                          <th className="py-2.5 px-3 font-semibold">Status</th>
                          <th className="py-2.5 pl-3 font-semibold text-right">Kontrol Guru</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {attempts.map((a) => (
                          <tr key={a.attempt_id} className="hover:bg-slate-50/70">
                            <td className="py-3 pr-4">
                              <div className="font-semibold text-slate-900">{a.student_name}</div>
                              <div className="font-mono text-xs text-slate-500">{a.nipd}</div>
                            </td>
                            <td className="py-3 px-3 font-mono font-semibold text-slate-800">
                              {a.class_level}
                            </td>
                            <td className="py-3 px-3 font-mono text-xs text-slate-700">
                              {a.exam_code}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                              {a.answered_count}/{a.total_questions}
                            </td>
                            <td className="py-3 px-3 text-right font-mono tabular-nums">
                              <span
                                className={
                                  a.cheat_count + a.relogin_attempts > 0
                                    ? 'font-bold text-red-700'
                                    : 'text-slate-600'
                                }
                              >
                                {a.cheat_count}
                                {a.relogin_attempts > 0 ? ` (+${a.relogin_attempts} login ulang)` : ''}
                              </span>
                            </td>
                            <td className="py-3 px-3">
                              {a.status === 'submitted' ? (
                                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Selesai
                                </span>
                              ) : a.status === 'unlocked' ? (
                                <span className="font-semibold text-amber-700">Diizinkan Ulang</span>
                              ) : (
                                <span className="font-semibold text-blue-900">
                                  Aktif (No. {a.current_question_index + 1})
                                </span>
                              )}
                            </td>
                            <td className="py-3 pl-3 text-right">
                              {a.status === 'submitted' ? (
                                <button
                                  type="button"
                                  onClick={() => handleUnlockAttempt(a.attempt_id)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 whitespace-nowrap"
                                >
                                  <Unlock className="h-3.5 w-3.5" />
                                  Izinkan Ulang
                                </button>
                              ) : (
                                <span className="text-xs text-slate-400">Terbuka</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Cheat & Relogin Log Feed */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <h3 className="font-display text-base font-bold text-slate-900">
                  Log Deteksi Kecurangan & Percobaan Login Ulang
                </h3>
                {cheatLogs.length === 0 ? (
                  <p className="mt-3 text-xs text-slate-500">
                    Belum ada catatan pelanggaran atau percobaan login ulang.
                  </p>
                ) : (
                  <div className="mt-3 max-h-64 divide-y divide-slate-100 overflow-y-auto text-xs">
                    {cheatLogs.map((log) => (
                      <div key={log.id} className="flex items-start justify-between gap-4 py-2.5">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                          <div>
                            <span className="font-semibold text-slate-900">
                              {log.student_name} (Kelas {log.class_level} · {log.nipd})
                            </span>
                            <span className="mx-1.5 text-slate-400">·</span>
                            <span className="text-slate-700">{log.detail}</span>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-slate-500">
                          {new Date(log.created_at).toLocaleTimeString('id-ID')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: BANK SOAL & AI */}
          {tab === 'exams' && <ExamBankPanel settings={settings} />}

          {/* TAB 3: DATA MURID */}
          {tab === 'students' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Manual Add Student with Auto Dropdown VII, VIII, IX */}
                <form
                  onSubmit={handleAddStudent}
                  className="rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-6 space-y-3"
                >
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Tambah Data Murid Manual
                  </h2>
                  {studentMsg && (
                    <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-medium text-blue-900">
                      {studentMsg}
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">NIPD</label>
                      <input
                        type="text"
                        required
                        value={newNipd}
                        onChange={(e) => setNewNipd(e.target.value)}
                        placeholder="Contoh: 2607003"
                        className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Kelas (Dropdown)
                      </label>
                      <select
                        value={newStudentClass}
                        onChange={(e) => setNewStudentClass(e.target.value as ClassLevel)}
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium"
                      >
                        <option value="VII">VII</option>
                        <option value="VIII">VIII</option>
                        <option value="IX">IX</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Nama Lengkap</label>
                    <input
                      type="text"
                      required
                      value={newStudentName}
                      onChange={(e) => setNewStudentName(e.target.value)}
                      placeholder="Nama lengkap murid"
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                  <button
                    type="submit"
                    className="min-h-[42px] rounded-xl bg-blue-900 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-950"
                  >
                    Simpan Murid
                  </button>
                </form>

                {/* Bulk Upload NIPD Excel/CSV */}
                <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-6 space-y-4">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      Upload Data Murid (Excel / CSV)
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      Unggah file .xlsx atau .csv berisi kolom NIPD, Nama Lengkap, dan Kelas (VII, VIII, IX).
                    </p>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Kelas Default (Jika kolom Kelas kosong)
                      </label>
                      <select
                        value={importDefaultClass}
                        onChange={(e) => setImportDefaultClass(e.target.value as ClassLevel)}
                        className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-medium"
                      >
                        <option value="VII">VII</option>
                        <option value="VIII">VIII</option>
                        <option value="IX">IX</option>
                      </select>
                    </div>

                    <div className="flex flex-wrap gap-2.5">
                      <label className="inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl bg-blue-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-950">
                        <Upload className="h-4 w-4" />
                        <span>Upload File NIPD (.xlsx / .csv)</span>
                        <input
                          type="file"
                          accept=".xlsx,.xls,.csv"
                          className="hidden"
                          onChange={handleImportStudents}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={downloadStudentTemplateXlsx}
                        className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Download className="h-4 w-4" />
                        <span>Unduh Template Excel</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Student Roster Table */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Daftar Murid Terdaftar ({students.length})
                  </h3>
                  <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1">
                    {(['ALL', 'VII', 'VIII', 'IX'] as const).map((cls) => (
                      <button
                        key={cls}
                        type="button"
                        onClick={() => setStudentClassFilter(cls)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          studentClassFilter === cls
                            ? 'bg-white text-blue-950 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {cls === 'ALL' ? 'Semua' : `Kelas ${cls}`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2.5 pr-4 font-semibold">NIPD</th>
                        <th className="py-2.5 px-3 font-semibold">Nama Lengkap</th>
                        <th className="py-2.5 px-3 font-semibold">Kelas</th>
                        <th className="py-2.5 pl-3 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {students
                        .filter(
                          (s) =>
                            studentClassFilter === 'ALL' || s.class_level === studentClassFilter
                        )
                        .map((s) => (
                          <tr key={s.id} className="hover:bg-slate-50">
                            <td className="py-2.5 pr-4 font-mono font-semibold text-slate-900">
                              {s.nipd}
                            </td>
                            <td className="py-2.5 px-3 text-slate-800">{s.full_name}</td>
                            <td className="py-2.5 px-3 font-mono font-semibold text-blue-950">
                              {s.class_level}
                            </td>
                            <td className="py-2.5 pl-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeleteStudent(s.id)}
                                className="text-xs font-semibold text-red-700 hover:underline"
                              >
                                Hapus
                              </button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: HASIL & SPREADSHEET + PDF LAPORAN */}
          {tab === 'results' && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <h2 className="font-display text-lg font-bold text-slate-900">
                      Database Hasil Ujian & Spreadsheet Nilai
                    </h2>
                    <p className="text-xs text-slate-500">
                      Filter per kelas (VII, VIII, IX) atau per individu untuk mengunduh PDF ber-Kop maupun ekspor spreadsheet.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadResultsPdf(filteredResults, filterLabel, settings)}
                      disabled={filteredResults.length === 0}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-950 disabled:opacity-50"
                    >
                      <FileText className="h-4 w-4" />
                      Download Laporan PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => exportResultsToXlsx(filteredResults, filterLabel)}
                      disabled={filteredResults.length === 0}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <FileSpreadsheet className="h-4 w-4 text-emerald-700" />
                      Excel (.xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={() => exportResultsToCsv(filteredResults, filterLabel)}
                      disabled={filteredResults.length === 0}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      CSV
                    </button>
                    {settings.spreadsheet_webhook_url && (
                      <button
                        type="button"
                        onClick={handleSyncWebhook}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-blue-300 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-950 hover:bg-blue-100"
                      >
                        Sync Google Sheet
                      </button>
                    )}
                  </div>
                </div>

                {syncMessage && (
                  <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs text-blue-900">
                    {syncMessage}
                  </div>
                )}

                {/* Filters: Per Kelas & Per Individu */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1">
                    {(['ALL', 'VII', 'VIII', 'IX'] as const).map((cls) => (
                      <button
                        key={cls}
                        type="button"
                        onClick={() => setFilterClass(cls)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                          filterClass === cls
                            ? 'bg-white text-blue-950 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {cls === 'ALL' ? 'Semua Kelas' : `Kelas ${cls}`}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full sm:w-72">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={filterSearch}
                      onChange={(e) => setFilterSearch(e.target.value)}
                      placeholder="Cari individu (NIPD / Nama / Kode)..."
                      className="w-full rounded-xl border border-slate-300 py-2 pl-9 pr-3.5 text-xs sm:text-sm"
                    />
                  </div>
                </div>

                {/* Spreadsheet Grid View */}
                <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold">No</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold">NIPD</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold">Nama Murid</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold">Kelas</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold">Kode Soal</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold text-right">Benar</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold text-right">Skor</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold text-right">Nilai (0-100)</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold text-right">Durasi</th>
                        <th className="border-r border-slate-200 px-3 py-2.5 font-semibold text-right">Curang</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Koreksi & Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {filteredResults.length === 0 ? (
                        <tr>
                          <td colSpan={11} className="px-4 py-8 text-center text-slate-500">
                            Tidak ada data hasil ujian yang sesuai filter.
                          </td>
                        </tr>
                      ) : (
                        filteredResults.map((r, idx) => {
                          const nilai100 =
                            r.max_score > 0 ? ((r.total_score / r.max_score) * 100).toFixed(1) : '0.0';
                          const mins = Math.floor(r.duration_seconds / 60);
                          const secs = r.duration_seconds % 60;
                          return (
                            <tr key={r.attempt_id} className="hover:bg-blue-50/30">
                              <td className="border-r border-slate-200 px-3 py-2 font-mono tabular-nums text-slate-500">
                                {idx + 1}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 font-mono text-slate-900">
                                {r.nipd}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 font-medium text-slate-900">
                                {r.student_name}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 font-mono font-semibold text-blue-950">
                                {r.class_level}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 font-mono text-slate-700">
                                {r.exam_code}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 text-right font-mono tabular-nums">
                                {r.correct_count}/{r.total_questions}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 text-right font-mono tabular-nums">
                                {r.total_score}/{r.max_score}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 text-right font-mono font-bold tabular-nums text-blue-950">
                                {nilai100}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                                {r.duration_seconds > 0 ? `${mins}m ${secs}d` : '-'}
                              </td>
                              <td className="border-r border-slate-200 px-3 py-2 text-right font-mono tabular-nums">
                                <span className={r.cheat_count > 0 ? 'font-bold text-red-700' : 'text-slate-500'}>
                                  {r.cheat_count}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
                                <button
                                  type="button"
                                  onClick={() => openInspectModal(r)}
                                  className="font-semibold text-blue-900 hover:underline whitespace-nowrap"
                                >
                                  Detail AI
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: MANAJEMEN GURU (ADMIN ONLY) */}
          {tab === 'teachers' && isAdmin && (
            <div className="space-y-6">
              <form
                onSubmit={handleAddTeacher}
                className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
              >
                <h2 className="font-display text-lg font-bold text-slate-900">
                  Tambah Akun Guru Baru
                </h2>
                {teacherMsg && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-medium text-blue-900">
                    {teacherMsg}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Username / NIP</label>
                    <input
                      type="text"
                      required
                      value={tUsername}
                      onChange={(e) => setTUsername(e.target.value)}
                      placeholder="guru.informatika"
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Nama Lengkap</label>
                    <input
                      type="text"
                      required
                      value={tFullName}
                      onChange={(e) => setTFullName(e.target.value)}
                      placeholder="Nama Guru"
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Mata Pelajaran</label>
                    <input
                      type="text"
                      value={tSubject}
                      onChange={(e) => setTSubject(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Kata Sandi</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={tPassword}
                      onChange={(e) => setTPassword(e.target.value)}
                      placeholder="Min. 6 karakter"
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  className="min-h-[42px] rounded-xl bg-blue-900 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-950"
                >
                  Simpan Akun Guru
                </button>
              </form>

              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <h3 className="font-display text-base font-bold text-slate-900">
                  Daftar Akun Guru ({teachers.length})
                </h3>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2.5 pr-4 font-semibold">Username</th>
                        <th className="py-2.5 px-3 font-semibold">Nama Guru</th>
                        <th className="py-2.5 px-3 font-semibold">Mapel</th>
                        <th className="py-2.5 px-3 font-semibold">Status</th>
                        <th className="py-2.5 pl-3 font-semibold text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {teachers.map((t) => (
                        <tr key={t.id}>
                          <td className="py-2.5 pr-4 font-mono text-slate-900">{t.username}</td>
                          <td className="py-2.5 px-3 font-medium text-slate-900">{t.full_name}</td>
                          <td className="py-2.5 px-3 text-slate-600">{t.subject}</td>
                          <td className="py-2.5 px-3">
                            <span className={t.active ? 'font-semibold text-emerald-700' : 'text-slate-400'}>
                              {t.active ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </td>
                          <td className="py-2.5 pl-3 text-right space-x-3">
                            <button
                              type="button"
                              onClick={() => handleToggleTeacher(t)}
                              className="text-xs font-semibold text-blue-900 hover:underline"
                            >
                              {t.active ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteTeacher(t.id)}
                              className="text-xs font-semibold text-red-700 hover:underline"
                            >
                              Hapus
                            </button>
                          </td>
                        </tr>
                      ))}
                      {teachers.length === 0 && (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">
                            Belum ada akun guru tambahan. Tambahkan melalui formulir di atas.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: PENGATURAN SEKOLAH, LOGO, KOP & SPREADSHEET WEBHOOK */}
          {tab === 'settings' && (
            <div className="space-y-6">
              <form
                onSubmit={handleSaveSettings}
                className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5"
              >
                <div>
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    Identitas Sekolah, Kop Surat PDF & Integrasi Spreadsheet
                  </h2>
                  <p className="text-xs text-slate-500">
                    Sesuaikan logo sekolah, gambar Kop Surat resmi SMP Kristen Aletheia Jember, serta URL Webhook Spreadsheet.
                  </p>
                </div>

                {settingsSavedMsg && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
                    {settingsSavedMsg}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Nama Sekolah</label>
                    <input
                      type="text"
                      value={sForm.school_name}
                      onChange={(e) => setSForm({ ...sForm, school_name: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Mata Pelajaran</label>
                    <input
                      type="text"
                      value={sForm.subject_name}
                      onChange={(e) => setSForm({ ...sForm, subject_name: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Alamat Sekolah</label>
                    <input
                      type="text"
                      value={sForm.school_address}
                      onChange={(e) => setSForm({ ...sForm, school_address: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Kontak / Telepon</label>
                    <input
                      type="text"
                      value={sForm.school_phone}
                      onChange={(e) => setSForm({ ...sForm, school_phone: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Tahun Ajaran</label>
                    <input
                      type="text"
                      value={sForm.academic_year}
                      onChange={(e) => setSForm({ ...sForm, academic_year: e.target.value })}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      URL Webhook Google Spreadsheet (Opsional)
                    </label>
                    <input
                      type="url"
                      value={sForm.spreadsheet_webhook_url || ''}
                      onChange={(e) =>
                        setSForm({ ...sForm, spreadsheet_webhook_url: e.target.value })
                      }
                      placeholder="https://script.google.com/macros/s/.../exec"
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                    />
                  </div>
                </div>

                {/* Upload Custom Logo & Kop Surat Image */}
                <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <span className="block text-xs font-bold text-slate-800">Logo Sekolah Aktif</span>
                    <div className="mt-3 flex items-center gap-4">
                      <img
                        src={settings.logo_path}
                        alt="Logo Sekolah"
                        className="h-16 w-16 rounded-lg border border-slate-200 bg-white object-contain p-1"
                      />
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                        <Upload className="h-3.5 w-3.5" />
                        <span>Ganti Logo Sekolah</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={handleUploadSchoolLogo}
                        />
                      </label>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <span className="block text-xs font-bold text-slate-800">
                      Gambar Kop Surat Resmi (Opsional)
                    </span>
                    <p className="mt-1 text-xs text-slate-500">
                      Jika diunggah, semua PDF akan memakai gambar Kop Surat ini secara penuh.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                        <Upload className="h-3.5 w-3.5" />
                        <span>{settings.kop_image_path ? 'Ganti Gambar Kop' : 'Upload Gambar Kop'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={handleUploadKopImage}
                        />
                      </label>
                      {settings.kop_image_path && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch('/api/settings/kop', { method: 'DELETE' });
                            onSettingsUpdated({ ...settings, kop_image_path: null });
                          }}
                          className="text-xs font-semibold text-red-700 hover:underline"
                        >
                          Pakai Kop Otomatis
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  className="min-h-[44px] rounded-xl bg-blue-900 px-6 py-2.5 text-sm font-semibold text-white hover:bg-blue-950"
                >
                  Simpan Pengaturan
                </button>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Inspect Student Answers & AI Grading Override Modal */}
      {inspectAttempt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/50 p-4">
          <div className="my-auto max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Hasil Koreksi — {inspectAttempt.student_name}
                </h3>
                <p className="text-xs text-slate-500">
                  NIPD {inspectAttempt.nipd} · Kelas {inspectAttempt.class_level} · Skor:{' '}
                  <span className="font-mono font-bold text-blue-950">
                    {inspectAttempt.total_score}/{inspectAttempt.max_score}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectAttempt(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700"
              >
                Tutup
              </button>
            </div>

            {loadingInspect ? (
              <p className="py-8 text-center text-sm text-slate-500">Memuat rincian jawaban...</p>
            ) : (
              <div className="mt-4 divide-y divide-slate-100">
                {inspectAnswers.map((item) => (
                  <div key={item.id} className="py-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-blue-950">
                        Soal No. {item.order_index} · {QUESTION_TYPE_LABELS[item.type]}
                      </span>
                      <span className="font-mono text-xs font-bold text-slate-800">
                        Skor: {item.points_earned}/{item.points} ({item.graded_by})
                      </span>
                    </div>
                    <p className="text-sm text-slate-900">{item.prompt_text}</p>
                    <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
                      <span className="font-semibold text-slate-900">Jawaban Murid: </span>
                      {item.answer.textAnswer ||
                        item.answer.selectedChoiceId?.toUpperCase() ||
                        (typeof item.answer.selectedBoolean === 'boolean'
                          ? item.answer.selectedBoolean
                            ? 'Benar'
                            : 'Salah'
                          : item.answer.pairs
                          ? JSON.stringify(item.answer.pairs)
                          : item.answer.order
                          ? item.answer.order.join(' -> ')
                          : '(Kosong)')}
                    </div>
                    {item.ai_feedback && (
                      <p className="text-xs text-slate-600">
                        <span className="font-semibold">Catatan Koreksi:</span> {item.ai_feedback}
                      </p>
                    )}

                    {(item.type === 'esai' || item.type === 'uraian') && (
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleGradeOverride(
                              inspectAttempt.attempt_id,
                              item.question_id,
                              item.points,
                              true
                            )
                          }
                          className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800"
                        >
                          Nilai Penuh ({item.points})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleGradeOverride(
                              inspectAttempt.attempt_id,
                              item.question_id,
                              Math.round((item.points / 2) * 10) / 10,
                              true
                            )
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700"
                        >
                          Setengah ({Math.round((item.points / 2) * 10) / 10})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleGradeOverride(
                              inspectAttempt.attempt_id,
                              item.question_id,
                              0,
                              false
                            )
                          }
                          className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700"
                        >
                          Nol (0)
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
