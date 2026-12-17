import { useCallback, useEffect, useState } from 'react';
import { resolveAccessKey } from './api';
import { AdminPanel } from './components/AdminPanel';
import { KeyGate } from './components/KeyGate';
import { Workspace } from './components/Workspace';
import { useTheme } from './theme';
import type { AdminProject, AuthRole, ProjectSummary } from './types';

const STORAGE_KEY = 'texlite_access_key';
const STORAGE_NAME = 'texlite_display_name';

type SessionState =
  | { view: 'gate' }
  | { view: 'admin'; key: string }
  | {
      view: 'workspace';
      key: string;
      role: AuthRole;
      project: ProjectSummary;
      fromAdmin: boolean;
    };

export function App() {
  const { mode: themeMode, resolvedTheme, cycleTheme } = useTheme();
  const [session, setSession] = useState<SessionState>({ view: 'gate' });
  const [displayName, setDisplayName] = useState<string>(
    () => localStorage.getItem(STORAGE_NAME) || '',
  );
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(
    null,
  );

  const showToast = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  const authenticate = useCallback(async (key: string, name?: string) => {
    const trimmedKey = key.trim();
    if (!trimmedKey) return;

    setAuthLoading(true);
    setAuthError(null);

    if (name !== undefined) {
      setDisplayName(name);
      localStorage.setItem(STORAGE_NAME, name);
    }

    try {
      const res = await resolveAccessKey(trimmedKey);
      sessionStorage.setItem(STORAGE_KEY, trimmedKey);

      if (res.role === 'admin') {
        setSession({ view: 'admin', key: trimmedKey });
      } else if (res.project) {
        setSession({
          view: 'workspace',
          key: trimmedKey,
          role: res.role,
          project: res.project,
          fromAdmin: false,
        });
      }
    } catch (err) {
      sessionStorage.removeItem(STORAGE_KEY);
      setSession({ view: 'gate' });
      setAuthError(
        err instanceof Error ? err.message : 'Xác thực Access Key thất bại.',
      );
    } finally {
      setAuthLoading(false);
    }
  }, []);

  // Auto-resolve from ?key=... URL param (then scrub URL immediately) or sessionStorage
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlKey = params.get('key');
    if (urlKey) {
      params.delete('key');
      const nextSearch = params.toString();
      const cleanUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', cleanUrl);
      void authenticate(urlKey);
      return;
    }

    const savedKey = sessionStorage.getItem(STORAGE_KEY);
    if (savedKey) {
      void authenticate(savedKey);
    }
  }, [authenticate]);

  const handleLogout = useCallback((reason?: string) => {
    sessionStorage.removeItem(STORAGE_KEY);
    setSession({ view: 'gate' });
    setAuthError(reason || null);
  }, []);

  const handleOpenFromAdmin = useCallback((project: AdminProject) => {
    setSession((prev) => {
      if (prev.view !== 'admin') return prev;
      return {
        view: 'workspace',
        key: prev.key,
        role: 'admin',
        project,
        fromAdmin: true,
      };
    });
  }, []);

  const handleBackToAdmin = useCallback(() => {
    setSession((prev) => {
      if (prev.view !== 'workspace' || !prev.fromAdmin) return prev;
      return { view: 'admin', key: prev.key };
    });
  }, []);

  return (
    <>
      {session.view === 'gate' && (
        <KeyGate
          initialName={displayName}
          initialError={authError}
          loading={authLoading}
          themeMode={themeMode}
          onCycleTheme={cycleTheme}
          onSubmit={(k, name) => void authenticate(k, name)}
        />
      )}

      {session.view === 'admin' && (
        <AdminPanel
          adminKey={session.key}
          themeMode={themeMode}
          onCycleTheme={cycleTheme}
          onOpenProject={handleOpenFromAdmin}
          onLogout={() => handleLogout()}
          onToast={showToast}
        />
      )}

      {session.view === 'workspace' && (
        <Workspace
          key={session.project.id}
          accessKey={session.key}
          initialRole={session.role}
          initialProject={session.project}
          displayName={displayName}
          themeMode={themeMode}
          resolvedTheme={resolvedTheme}
          onCycleTheme={cycleTheme}
          onBackToAdmin={session.fromAdmin ? handleBackToAdmin : undefined}
          onLogout={handleLogout}
          onToast={showToast}
        />
      )}

      {toast && (
        <div className={`toast ${toast.isError ? 'error' : ''}`}>
          {toast.msg}
        </div>
      )}
    </>
  );
}
