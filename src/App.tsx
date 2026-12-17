import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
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

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 30_000,
      gcTime: 300_000,
    },
  },
});

function RouteLoadingFallback() {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090d16] text-sm text-slate-600 dark:text-slate-400">
      {t('common.loading')}
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const { t } = useTranslation();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090d16] text-sm text-slate-600 dark:text-slate-400">
        {t('common.loading')}
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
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
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <SyncProvider>
            <BrowserRouter>
              <Suspense fallback={<RouteLoadingFallback />}>
                <Routes>
                  <Route path="/login" element={<LoginPage />} />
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
  );
}
