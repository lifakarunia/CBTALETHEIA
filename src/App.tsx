/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { LoginPortal } from './components/LoginPortal';
import { SchoolHeader } from './components/SchoolHeader';
import { StudentExamView } from './components/StudentExamView';
import { TeacherDashboard } from './components/TeacherDashboard';
import type { AuthSessionInfo, SchoolSettings } from './types';
import { apiFetch, setAuthToken } from './utils/api';

const DEFAULT_SETTINGS: SchoolSettings = {
  id: 1,
  school_name: 'SMP Kristen Aletheia Jember',
  school_address: 'Jalan Kertanegara 1 no 9, Jember',
  school_phone: 'Telp. (0331) 485221 · Email: info@smpkaletheiajember.sch.id',
  subject_name: 'Informatika',
  academic_year: '2026/2027',
  headmaster_name: 'Kepala SMP Kristen Aletheia Jember',
  logo_path: '/src/assets/images/school_logo_aletheia_1795880353781.jpg',
  kop_image_path: null,
  spreadsheet_webhook_url: null,
};

export default function App() {
  const [settings, setSettings] = useState<SchoolSettings>(DEFAULT_SETTINGS);
  const [auth, setAuth] = useState<AuthSessionInfo>({
    authenticated: false,
    principalType: null,
    deviceLockedPortal: null,
    hasAdmin: true,
    envAdminConfigured: false,
  });
  const [loadingInit, setLoadingInit] = useState(true);
  const [activePortalTab, setActivePortalTab] = useState<'student' | 'staff'>('student');
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    const [settingsRes, authRes] = await Promise.all([
      apiFetch<SchoolSettings>('/api/settings').catch(() => DEFAULT_SETTINGS),
      apiFetch<AuthSessionInfo>('/api/auth/status'),
    ]);
    setSettings(settingsRes);
    setAuth(authRes);
  }, []);

  useEffect(() => {
    refreshStatus().finally(() => setLoadingInit(false));
  }, [refreshStatus]);

  // Keep tabs on the same browser synchronized (1 device = 1 active session/portal)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('aletheia_cbt_portal');
    channel.onmessage = (e) => {
      if (e.data?.type === 'session_changed') {
        if (auth.authenticated) {
          setAuthToken(null);
          setSessionNotice(
            'Sesi di tab ini ditutup karena ada aktivitas login baru pada perangkat yang sama.'
          );
          refreshStatus();
        }
      }
    };
    return () => channel.close();
  }, [auth.authenticated, refreshStatus]);

  const notifyOtherTabs = () => {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('aletheia_cbt_portal');
      channel.postMessage({ type: 'session_changed' });
      channel.close();
    }
  };

  const handleLogout = useCallback(async (notice?: string) => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    if (notice) setSessionNotice(notice);
    await refreshStatus();
  }, [refreshStatus]);

  const handleStartStudentExam = useCallback(
    async (token: string) => {
      setAuthToken(token);
      notifyOtherTabs();
      await refreshStatus();
    },
    [refreshStatus]
  );

  const handleStaffAuthSuccess = useCallback(async () => {
    notifyOtherTabs();
    await refreshStatus();
  }, [refreshStatus]);

  if (loadingInit) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="text-center">
          <div className="mx-auto h-9 w-9 animate-spin rounded-full border-4 border-slate-200 border-t-blue-900" />
          <p className="mt-3 text-sm font-medium text-slate-600">
            Menyiapkan Portal CBT Informatika...
          </p>
        </div>
      </div>
    );
  }

  // Student Active CBT Mode (Fullscreen + Locked to Student Portal)
  if (auth.authenticated && auth.principalType === 'student') {
    return (
      <StudentExamView
        settings={settings}
        onFinishToLogin={(notice) => {
          handleLogout(notice);
          setActivePortalTab('student');
        }}
      />
    );
  }

  // Staff Active Dashboard Mode (Locked to Staff Portal — cannot open Student portal)
  if (
    auth.authenticated &&
    (auth.principalType === 'admin' || auth.principalType === 'teacher')
  ) {
    return (
      <div className="min-h-screen bg-slate-50">
        <SchoolHeader
          settings={settings}
          auth={auth}
          activePortalTab="staff"
          onSelectPortalTab={() => {}}
          onLogout={() => handleLogout()}
        />
        <TeacherDashboard
          auth={auth}
          settings={settings}
          onSettingsUpdated={(next) => setSettings(next)}
          onSessionRevoked={(reason) => handleLogout(reason)}
        />
      </div>
    );
  }

  // Unauthenticated Entry Portal
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-between">
      <div>
        <SchoolHeader
          settings={settings}
          auth={auth}
          activePortalTab={activePortalTab}
          onSelectPortalTab={(t) => {
            setSessionNotice(null);
            setActivePortalTab(t);
          }}
          onLogout={() => handleLogout()}
        />
        <LoginPortal
          settings={settings}
          auth={auth}
          activeTab={activePortalTab}
          onChangeTab={(t) => {
            setSessionNotice(null);
            setActivePortalTab(t);
          }}
          sessionNotice={sessionNotice}
          onDismissNotice={() => setSessionNotice(null)}
          onAuthSuccess={handleStaffAuthSuccess}
          onStartStudentExam={handleStartStudentExam}
        />
      </div>

      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
        © {new Date().getFullYear()} {settings.school_name} · Sistem Ujian Online Informatika
      </footer>
    </div>
  );
}
