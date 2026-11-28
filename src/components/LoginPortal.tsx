import { AlertTriangle, ArrowRight, CheckCircle2, KeyRound, Lock, Shield, UserCheck } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import type { AuthSessionInfo, SchoolSettings, StudentRecord } from '../types';
import { apiFetch, setAuthToken } from '../utils/api';

interface LoginPortalProps {
  settings: SchoolSettings;
  auth: AuthSessionInfo;
  activeTab: 'student' | 'staff';
  onChangeTab: (tab: 'student' | 'staff') => void;
  sessionNotice: string | null;
  onDismissNotice: () => void;
  onAuthSuccess: () => Promise<void>;
  onStartStudentExam: (token: string) => void;
}

export function LoginPortal({
  settings,
  auth,
  activeTab,
  onChangeTab,
  sessionNotice,
  onDismissNotice,
  onAuthSuccess,
  onStartStudentExam,
}: LoginPortalProps) {
  // Student Login States
  const [nipd, setNipd] = useState('');
  const [lookedUpStudent, setLookedUpStudent] = useState<StudentRecord | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [studentError, setStudentError] = useState<string | null>(null);
  const [examCode, setExamCode] = useState('');
  const [startingExam, setStartingExam] = useState(false);

  // Staff Login / First-run Admin Bootstrap States
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [staffLoading, setStaffLoading] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);

  const isFirstRunSetup = !auth.hasAdmin && !auth.envAdminConfigured;

  // Auto-lookup student when NIPD changes with debounce
  useEffect(() => {
    const trimmed = nipd.trim();
    if (trimmed.length < 4) {
      setLookedUpStudent(null);
      return;
    }
    const timer = setTimeout(async () => {
      setLookupLoading(true);
      setStudentError(null);
      try {
        const student = await apiFetch<StudentRecord>(
          `/api/student/lookup/${encodeURIComponent(trimmed)}`
        );
        setLookedUpStudent(student);
      } catch {
        setLookedUpStudent(null);
      } finally {
        setLookupLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [nipd]);

  const handleManualLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nipd.trim();
    if (!trimmed) {
      setStudentError('Masukkan Nomor Induk Peserta Didik (NIPD) terlebih dahulu.');
      return;
    }
    setLookupLoading(true);
    setStudentError(null);
    try {
      const student = await apiFetch<StudentRecord>(
        `/api/student/lookup/${encodeURIComponent(trimmed)}`
      );
      setLookedUpStudent(student);
    } catch (err: any) {
      setLookedUpStudent(null);
      setStudentError(err.message || 'NIPD tidak terdaftar.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleStartExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookedUpStudent) {
      setStudentError('Pastikan NIPD Anda sudah terverifikasi.');
      return;
    }
    if (!examCode.trim()) {
      setStudentError('Masukkan Kode Soal dari guru pengawas.');
      return;
    }
    setStartingExam(true);
    setStudentError(null);
    try {
      const res = await apiFetch<{ token: string }>('/api/student/verify-start', {
        method: 'POST',
        body: JSON.stringify({
          nipd: lookedUpStudent.nipd,
          exam_code: examCode.trim().toUpperCase(),
        }),
      });
      setAuthToken(res.token);
      // Try requesting fullscreen right away
      try {
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        }
      } catch {
        // Fallback fullscreen gate inside StudentExamView handles browsers that block async fullscreen
      }
      onStartStudentExam(res.token);
    } catch (err: any) {
      setStudentError(err.message || 'Kode soal salah atau ujian terkunci.');
    } finally {
      setStartingExam(false);
    }
  };

  const handleStaffSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStaffLoading(true);
    setStaffError(null);
    try {
      if (isFirstRunSetup) {
        const res = await apiFetch<{ token: string }>('/api/auth/bootstrap-admin', {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            full_name: fullName.trim(),
            password,
          }),
        });
        setAuthToken(res.token);
      } else {
        const res = await apiFetch<{ token: string }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            password,
          }),
        });
        setAuthToken(res.token);
      }
      await onAuthSuccess();
    } catch (err: any) {
      setStaffError(err.message || 'Gagal masuk ke portal.');
    } finally {
      setStaffLoading(false);
    }
  };

  return (
    <main className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 lg:py-10">
      {sessionNotice && (
        <div className="mb-6 flex items-start justify-between gap-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <p>{sessionNotice}</p>
          </div>
          <button
            type="button"
            onClick={onDismissNotice}
            className="text-xs font-semibold text-amber-800 hover:underline whitespace-nowrap shrink-0"
          >
            Tutup
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12 lg:gap-8">
        {/* Left: Institutional Showcase */}
        <section className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white lg:col-span-7">
          <div className="p-6 sm:p-8">
            <div className="flex items-center gap-4">
              <img
                src={settings.logo_path}
                alt={`Logo ${settings.school_name}`}
                referrerPolicy="no-referrer"
                className="h-16 w-16 shrink-0 rounded-xl border border-slate-200 bg-white object-contain p-1 sm:h-20 sm:w-20"
              />
              <div>
                <p className="text-xs font-semibold text-blue-900">
                  Portal Asesmen Digital · Mapel {settings.subject_name}
                </p>
                <h1 className="mt-1 font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
                  {settings.school_name}
                </h1>
                <p className="mt-1 text-xs text-slate-500 sm:text-sm">
                  {settings.school_address}
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium text-slate-600">
              <span>Responsif Laptop & Ponsel</span>
              <span aria-hidden="true">·</span>
              <span>Mode Layar Penuh</span>
              <span aria-hidden="true">·</span>
              <span>Pemantauan Real-Time</span>
              <span aria-hidden="true">·</span>
              <span>1 Perangkat 1 Sesi Aktif</span>
            </div>
          </div>

          <div className="relative h-48 w-full overflow-hidden border-t border-slate-200 bg-slate-900 sm:h-64 lg:h-72">
            <img
              src="/src/assets/images/hero_cbt_informatics_1795880354453.jpg"
              alt="Laboratorium Komputer Informatika SMP Kristen Aletheia Jember"
              referrerPolicy="no-referrer"
              className="w-[728.333px] h-[259.333px] pl-0 object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-transparent" />
            <div className="absolute bottom-0 left-0 right-0 p-5 text-white sm:p-6">
              <p className="font-display text-base font-semibold sm:text-lg">
                Ujian Berbasis Komputer (CBT) Terintegrasi
              </p>
              <p className="mt-1 max-w-xl text-xs text-slate-200 sm:text-sm">
                Mendukung soal Pilihan Ganda, Benar/Salah, Menjodohkan, Mengurutkan, Esai, dan Uraian dengan koreksi otomatis.
              </p>
            </div>
          </div>
        </section>

        {/* Right: Segmented Portal Card */}
        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 lg:col-span-5">
          <div>
            {/* Segmented Control */}
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => onChangeTab('student')}
                className={`min-h-[42px] rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm whitespace-nowrap ${
                  activeTab === 'student'
                    ? 'bg-white text-blue-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Portal Murid
              </button>
              <button
                type="button"
                onClick={() => onChangeTab('staff')}
                className={`min-h-[42px] rounded-lg px-3 py-2 text-xs font-semibold transition-colors sm:text-sm whitespace-nowrap ${
                  activeTab === 'staff'
                    ? 'bg-white text-blue-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Portal Guru & Admin
              </button>
            </div>

            {activeTab === 'student' ? (
              <div className="mt-6">
                <h2 className="font-display text-xl font-bold text-slate-900">
                  Masuk Ruang Ujian Murid
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  Masukkan NIPD Anda untuk menampilkan nama dan kelas otomatis, lalu masukkan Kode Soal.
                </p>

                {studentError && (
                  <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs font-medium text-red-800 sm:text-sm">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <span>{studentError}</span>
                  </div>
                )}

                <form onSubmit={lookedUpStudent ? handleStartExam : handleManualLookup} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="nipd-input" className="block text-xs font-semibold text-slate-700">
                      Nomor Induk Peserta Didik (NIPD)
                    </label>
                    <div className="mt-1.5 flex gap-2">
                      <input
                        id="nipd-input"
                        type="text"
                        inputMode="numeric"
                        value={nipd}
                        onChange={(e) => setNipd(e.target.value)}
                        placeholder="Contoh: 2607001"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15"
                        required
                      />
                      <button
                        type="button"
                        onClick={handleManualLookup}
                        disabled={lookupLoading}
                        className="min-h-[44px] shrink-0 rounded-xl border border-slate-300 bg-slate-50 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60 whitespace-nowrap"
                      >
                        {lookupLoading ? 'Mencari...' : 'Cek NIPD'}
                      </button>
                    </div>
                  </div>

                  {/* Auto-generated Student Identity Card */}
                  {lookedUpStudent && (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                        <span>Identitas Murid Terverifikasi</span>
                      </div>
                      <div className="mt-2.5 grid grid-cols-2 gap-3 text-sm">
                        <div>
                          <span className="block text-xs text-slate-500">Nama Lengkap</span>
                          <span className="font-semibold text-slate-900">
                            {lookedUpStudent.full_name}
                          </span>
                        </div>
                        <div>
                          <span className="block text-xs text-slate-500">Kelas</span>
                          <span className="font-mono font-bold text-blue-950">
                            Kelas {lookedUpStudent.class_level}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Exam Code Input */}
                  <div>
                    <label htmlFor="exam-code-input" className="block text-xs font-semibold text-slate-700">
                      Kode Soal Verifikasi
                    </label>
                    <div className="relative mt-1.5">
                      <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="exam-code-input"
                        type="text"
                        value={examCode}
                        onChange={(e) => setExamCode(e.target.value.toUpperCase())}
                        placeholder="Contoh: INF-ALETHEIA-01"
                        disabled={!lookedUpStudent}
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 font-mono text-sm uppercase text-slate-900 placeholder:normal-case placeholder:text-slate-400 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15 disabled:bg-slate-100 disabled:text-slate-400"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!lookedUpStudent || startingExam}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-blue-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-950 disabled:cursor-not-allowed disabled:bg-slate-300"
                  >
                    <span>{startingExam ? 'Memverifikasi Sesi...' : 'Mulai Mengerjakan'}</span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </form>
              </div>
            ) : (
              <div className="mt-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-900">
                  <Shield className="h-4 w-4" />
                  <span>
                    {isFirstRunSetup ? 'Aktivasi Awal Sistem' : 'Akses Terbatas Guru & Admin'}
                  </span>
                </div>
                <h2 className="mt-1 font-display text-xl font-bold text-slate-900">
                  {isFirstRunSetup ? 'Buat Akun Admin Pertama' : 'Login Portal Guru & Admin'}
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                  {isFirstRunSetup
                    ? 'Tentukan kredensial Administrator sekolah untuk mengelola guru, soal, dan pengawasan ujian.'
                    : 'Masuk untuk membuat soal AI, memantau ujian real-time, dan mengunduh laporan PDF.'}
                </p>

                {staffError && (
                  <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs font-medium text-red-800 sm:text-sm">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <span>{staffError}</span>
                  </div>
                )}

                <form onSubmit={handleStaffSubmit} className="mt-5 space-y-4">
                  <div>
                    <label htmlFor="staff-username" className="block text-xs font-semibold text-slate-700">
                      Username / NIP
                    </label>
                    <div className="relative mt-1.5">
                      <UserCheck className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="staff-username"
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder={isFirstRunSetup ? 'Contoh: admin' : 'Masukkan username / NIP'}
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 text-sm text-slate-900 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15"
                        required
                      />
                    </div>
                  </div>

                  {isFirstRunSetup && (
                    <div>
                      <label htmlFor="admin-fullname" className="block text-xs font-semibold text-slate-700">
                        Nama Lengkap Administrator
                      </label>
                      <input
                        id="admin-fullname"
                        type="text"
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Nama lengkap admin / guru koordinator"
                        className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15"
                        required
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="staff-password" className="block text-xs font-semibold text-slate-700">
                      Kata Sandi
                    </label>
                    <div className="relative mt-1.5">
                      <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="staff-password"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Minimal 6 karakter"
                        className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-10 pr-3.5 text-sm text-slate-900 focus:border-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-900/15"
                        required
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={staffLoading}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-blue-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-950 disabled:opacity-60"
                  >
                    <span>
                      {staffLoading
                        ? 'Memproses...'
                        : isFirstRunSetup
                        ? 'Simpan & Aktifkan Admin'
                        : 'Masuk Portal Guru / Admin'}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                </form>
              </div>
            )}
          </div>

          <div className="mt-6 border-t border-slate-100 pt-4 text-xs text-slate-500">
            Aturan Sesi: Satu perangkat hanya dapat membuka satu portal aktif. Login pada perangkat lain otomatis mengakhiri sesi sebelumnya.
          </div>
        </section>
      </div>
    </main>
  );
}
