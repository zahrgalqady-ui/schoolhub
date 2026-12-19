import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { UserRole } from '../shared/schemas.ts';
import { Layout } from './components/Layout.tsx';
import { AuthProvider, useAuth } from './contexts/AuthContext.tsx';
import { SyncProvider } from './contexts/SyncContext.tsx';
import { ThemeProvider } from './contexts/ThemeContext.tsx';

const LoginPage = lazy(() =>
  import('./pages/LoginPage.tsx').then((m) => ({ default: m.LoginPage })),
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage.tsx').then((m) => ({ default: m.DashboardPage })),
);
const TimetablePage = lazy(() =>
  import('./pages/TimetablePage.tsx').then((m) => ({ default: m.TimetablePage })),
);
const LessonsPage = lazy(() =>
  import('./pages/LessonsPage.tsx').then((m) => ({ default: m.LessonsPage })),
);
const AttendancePage = lazy(() =>
  import('./pages/AttendancePage.tsx').then((m) => ({ default: m.AttendancePage })),
);
const MessagesPage = lazy(() =>
  import('./pages/MessagesPage.tsx').then((m) => ({ default: m.MessagesPage })),
);
const GroupsPage = lazy(() =>
  import('./pages/GroupsPage.tsx').then((m) => ({ default: m.GroupsPage })),
);
const TeachersPage = lazy(() =>
  import('./pages/TeachersPage.tsx').then((m) => ({ default: m.TeachersPage })),
);
const SubjectsPage = lazy(() =>
  import('./pages/SubjectsPage.tsx').then((m) => ({ default: m.SubjectsPage })),
);
const SetupPage = lazy(() =>
  import('./pages/SetupPage.tsx').then((m) => ({ default: m.SetupPage })),
);
const UsersPage = lazy(() =>
  import('./pages/UsersPage.tsx').then((m) => ({ default: m.UsersPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage })),
);
const AccountPage = lazy(() =>
  import('./pages/AccountPage.tsx').then((m) => ({ default: m.AccountPage })),
);
const SchoolHubCatalog = lazy(() => import('./pages/CatalogPage.tsx'));
const ApplyPage = lazy(() =>
  import('./pages/ApplyPage.tsx').then((m) => ({ default: m.ApplyPage })),
);
const AdmissionsPage = lazy(() =>
  import('./pages/AdmissionsPage.tsx').then((m) => ({ default: m.AdmissionsPage })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

const CHUNK_RELOAD_TIMESTAMP_KEY = 'schoolhub_chunk_last_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 10_000;

class ChunkErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[ChunkErrorBoundary caught error]:', error, errorInfo);
    const chunkFailedMessage =
      /loading (?:css )?chunk|failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed/i.test(
        error.message,
      );
    if (!chunkFailedMessage) {
      return;
    }
    try {
      const now = Date.now();
      const rawLastReload = sessionStorage.getItem(CHUNK_RELOAD_TIMESTAMP_KEY);
      const lastReload = rawLastReload ? Number(rawLastReload) : 0;
      const withinCooldown = Number.isFinite(lastReload) && lastReload > 0 && now - lastReload < CHUNK_RELOAD_COOLDOWN_MS;
      if (!withinCooldown) {
        sessionStorage.setItem(CHUNK_RELOAD_TIMESTAMP_KEY, String(now));
        window.location.reload();
      }
    } catch {
      // If sessionStorage is unavailable, fall through to showing the Arabic retry UI.
    }
  }

  handleRetry = () => {
    try {
      sessionStorage.setItem(CHUNK_RELOAD_TIMESTAMP_KEY, String(Date.now()));
    } catch {
      // Ignore storage errors and still attempt reload.
    }
    this.setState({ hasError: false });
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090d16] p-4 text-center">
          <div className="max-w-md w-full rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 shadow-xl space-y-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              حدث خطأ في تحميل الصفحة
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              ربما تم تحديث النظام بنسخة جديدة. يرجى المحاولة مرة أخرى لتحديث الموارد.
            </p>
            <button
              type="button"
              onClick={this.handleRetry}
              className="rounded-xl bg-blue-600 hover:bg-blue-700 px-5 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              إعادة المحاولة
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function RouteLoadingFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090d16] text-sm font-medium text-slate-600 dark:text-slate-400">
      <div className="flex items-center gap-2">
        <span className="h-4 w-4 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
        <span>جاري التحميل...</span>
      </div>
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <RouteLoadingFallback />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.forcePasswordChange && location.pathname !== '/account') {
    return <Navigate to="/account" replace />;
  }

  return <>{children}</>;
}

function RequireRole({
  allowed,
  children,
}: {
  allowed: readonly UserRole[];
  children: ReactNode;
}) {
  const { user } = useAuth();
  const { t } = useTranslation();

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!allowed.includes(user.role)) {
    return (
      <Layout pageTitle={t('users.forbiddenTitle')}>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-2">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {t('users.forbiddenTitle')}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {t('users.forbiddenBody')}
          </p>
        </div>
      </Layout>
    );
  }

  return <>{children}</>;
}

export default function App() {
  return (
    <ChunkErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <SyncProvider>
              <BrowserRouter>
                <Suspense fallback={<RouteLoadingFallback />}>
                  <Routes>
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/apply" element={<ApplyPage />} />
                    <Route
                      path="/"
                      element={
                        <RequireAuth>
                          <DashboardPage />
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/timetable"
                      element={
                        <RequireAuth>
                          <TimetablePage />
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/lessons"
                      element={
                        <RequireAuth>
                          <LessonsPage />
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/attendance"
                      element={
                        <RequireAuth>
                          <AttendancePage />
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/messages"
                      element={
                        <RequireAuth>
                          <MessagesPage />
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/groups"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin', 'teacher']}>
                            <GroupsPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/teachers"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin', 'teacher']}>
                            <TeachersPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/subjects"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin', 'teacher']}>
                            <SubjectsPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/setup"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin', 'teacher']}>
                            <SetupPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/admissions"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin']}>
                            <AdmissionsPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/users"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin']}>
                            <UsersPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/settings"
                      element={
                        <RequireAuth>
                          <RequireRole allowed={['admin']}>
                            <SettingsPage />
                          </RequireRole>
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/account"
                      element={
                        <RequireAuth>
                          <AccountPage />
                        </RequireAuth>
                      }
                    />
                    <Route
                      path="/catalog"
                      element={
                        <RequireAuth>
                          <SchoolHubCatalog />
                        </RequireAuth>
                      }
                    />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </BrowserRouter>
            </SyncProvider>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ChunkErrorBoundary>
  );
}
