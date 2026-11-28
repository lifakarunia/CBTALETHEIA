import { LogOut, ShieldCheck } from 'lucide-react';
import type { AuthSessionInfo, SchoolSettings } from '../types';

interface SchoolHeaderProps {
  settings: SchoolSettings;
  auth: AuthSessionInfo;
  activePortalTab: 'student' | 'staff';
  onSelectPortalTab: (tab: 'student' | 'staff') => void;
  onLogout: () => void;
  compact?: boolean;
}

export function SchoolHeader({
  settings,
  auth,
  activePortalTab,
  onSelectPortalTab,
  onLogout,
  compact = false,
}: SchoolHeaderProps) {
  const isStaffLoggedIn =
    auth.authenticated && (auth.principalType === 'admin' || auth.principalType === 'teacher');
  const isStudentLoggedIn = auth.authenticated && auth.principalType === 'student';

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-4 px-4 py-3 sm:gap-8 sm:px-6">
        {/* Zone 1: Brand with School Crest */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white">
            <img
              src={settings.logo_path}
              alt={`Logo ${settings.school_name}`}
              referrerPolicy="no-referrer"
              className="h-9 w-9 object-contain"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          </div>
          <span className="truncate font-display text-base font-bold tracking-tight text-slate-900 sm:text-lg whitespace-nowrap">
            {settings.school_name}
          </span>
        </div>

        {/* Zone 2: Portal Navigation (Strictly isolated by active session / device lock) */}
        {!compact && (
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {!isStaffLoggedIn && !isStudentLoggedIn && (
              <>
                <button
                  type="button"
                  onClick={() => onSelectPortalTab('student')}
                  className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors ${
                    activePortalTab === 'student'
                      ? 'border-blue-900 text-blue-950 font-semibold'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Portal Murid
                </button>
                <button
                  type="button"
                  onClick={() => onSelectPortalTab('staff')}
                  className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors ${
                    activePortalTab === 'staff'
                      ? 'border-blue-900 text-blue-950 font-semibold'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Portal Guru & Admin
                </button>
              </>
            )}

            {isStaffLoggedIn && (
              <div className="flex items-center gap-3 text-xs text-slate-600">
                <span className="font-semibold text-slate-900 whitespace-nowrap">
                  {auth.user?.full_name}
                </span>
                <span aria-hidden="true">·</span>
                <span className="whitespace-nowrap">
                  {auth.principalType === 'admin' ? 'Administrator' : 'Guru Informatika'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-blue-900 whitespace-nowrap">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  1 Perangkat Terkunci ke Portal Staf
                </span>
              </div>
            )}
          </nav>
        )}

        {/* Zone 3: Single Primary Action */}
        <div className="flex shrink-0 items-center gap-3">
          {auth.authenticated ? (
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              Keluar Sesi
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                onSelectPortalTab(activePortalTab === 'student' ? 'staff' : 'student')
              }
              className="inline-flex min-h-[40px] items-center rounded-lg bg-blue-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-950 whitespace-nowrap shrink-0 md:hidden"
            >
              {activePortalTab === 'student' ? 'Login Guru' : 'Portal Murid'}
            </button>
          )}

          {!auth.authenticated && (
            <span className="hidden md:inline-block text-xs font-medium text-slate-500 whitespace-nowrap">
              Mapel {settings.subject_name} · TA {settings.academic_year}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
