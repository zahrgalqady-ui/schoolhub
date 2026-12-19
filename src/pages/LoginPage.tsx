import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowRight, BookOpenCheck, Database, Languages, Moon, Sun, UserPlus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, Navigate } from 'react-router-dom';
import {
  bootstrapAdminSchema,
  loginSchema,
  USER_ROLES,
  type BootstrapAdminInput,
  type DbHealthResponse,
  type LoginInput,
  type SetupStatusResponse,
  type SupportedLang,
} from '../../shared/schemas.ts';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useTheme } from '../contexts/ThemeContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

export function LoginPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const {
    user,
    isLoading: authLoading,
    login,
    bootstrapAdmin,
    switchLanguage,
    enterPreview,
  } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    // Prefetch DashboardPage in background upon loading login page
    void import('./DashboardPage.tsx');
  }, []);

  const healthQuery = useQuery<DbHealthResponse>({
    queryKey: ['health', 'db'],
    queryFn: () => apiRequest<DbHealthResponse>('/api/health/db'),
    retry: false,
  });

  const setupQuery = useQuery<SetupStatusResponse>({
    queryKey: ['auth', 'setup-status'],
    queryFn: () => apiRequest<SetupStatusResponse>('/api/auth/setup-status'),
    enabled: healthQuery.data?.ok === true,
    retry: false,
  });

  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);

  const reconnectMutation = useMutation({
    mutationFn: () =>
      apiRequest<{ ok: boolean; detached: boolean; reason?: string }>('/api/health/db/connection', {
        method: 'POST',
        body: { detached: false },
      }),
    onSuccess: (result) => {
      if (!result.ok && result.reason) {
        setReconnectNotice(result.reason);
      } else {
        setReconnectNotice(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['health', 'db'] });
    },
  });

  const loginForm = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { identifier: '', password: '' },
  });

  const setupForm = useForm<BootstrapAdminInput>({
    resolver: zodResolver(bootstrapAdminSchema),
    defaultValues: { username: 'admin', email: '', fullName: '', password: '' },
  });

  if (!authLoading && user) {
    return <Navigate to="/" replace />;
  }

  const currentLang: SupportedLang = i18n.language === 'ar' ? 'ar' : 'en';
  const nextLang: SupportedLang = currentLang === 'en' ? 'ar' : 'en';

  const handleLoginSubmit = loginForm.handleSubmit(async (values) => {
    setServerError(null);
    try {
      await login(values);
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.status === 401 ? t('auth.invalidCredentials') : error.message);
      } else {
        setServerError(t('common.error'));
      }
    }
  });

  const handleSetupSubmit = setupForm.handleSubmit(async (values) => {
    setServerError(null);
    try {
      await bootstrapAdmin(values);
    } catch (error) {
      if (error instanceof ApiError) {
        setServerError(error.message);
      } else {
        setServerError(t('common.error'));
      }
    }
  });

  const isDetached = healthQuery.data?.detached === true;
  const needsSetup = setupQuery.data?.needsSetup === true;
  const dbDown = !isDetached && (healthQuery.isError || healthQuery.data?.ok === false);
  const dbReason =
    healthQuery.data?.reason ??
    (healthQuery.error instanceof ApiError ? healthQuery.error.message : undefined);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#090d16] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="w-full max-w-5xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
            <BookOpenCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <span className="text-lg font-bold tracking-tight">{t('app.name')}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void switchLanguage(nextLang)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Languages className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t(`lang.${nextLang}`)}</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600"
            aria-label={theme === 'dark' ? t('theme.light') : t('theme.dark')}
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {isDetached
                ? t('auth.previewTitle')
                : needsSetup
                  ? t('auth.setupTitle')
                  : t('auth.signInTitle')}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {isDetached
                ? t('auth.previewSubtitle')
                : needsSetup
                  ? t('auth.setupSubtitle')
                  : t('auth.signInSubtitle')}
            </p>
          </div>

          {isDetached ? (
            <div className="space-y-5">
              <div className="flex items-start gap-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 p-3.5 text-sm text-slate-700 dark:text-slate-300">
                <Database className="h-4 w-4 shrink-0 mt-0.5 text-slate-500" aria-hidden="true" />
                <div className="space-y-1">
                  <p>{t('auth.dbDetachedNotice')}</p>
                  {(reconnectNotice ?? healthQuery.data?.reason) &&
                    healthQuery.data?.reason !== 'Database connection is detached for UI preview.' && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {reconnectNotice ?? healthQuery.data?.reason}
                      </p>
                    )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                {USER_ROLES.map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => enterPreview(role)}
                    className={`flex items-center justify-between rounded-lg px-4 py-3 text-sm font-semibold transition-colors min-h-[44px] focus-visible:outline-2 focus-visible:outline-blue-600 ${
                      role === 'admin'
                        ? 'bg-blue-600 hover:bg-blue-700 text-white'
                        : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>{t('auth.enterAsRole', { role: t(`roles.${role}`) })}</span>
                    <ArrowRight className="h-4 w-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
                  </button>
                ))}
              </div>

              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex justify-end">
                <button
                  type="button"
                  disabled={reconnectMutation.isPending}
                  onClick={() => void reconnectMutation.mutateAsync()}
                  className="text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 underline underline-offset-4"
                >
                  {t('auth.reconnectDb')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {dbDown && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3.5 text-sm text-red-800 dark:text-red-200"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1">
                    <p>{t('auth.dbUnavailable')}</p>
                    {dbReason && <p className="text-xs opacity-90">{dbReason}</p>}
                  </div>
                </div>
              )}

              {serverError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3.5 text-sm text-red-800 dark:text-red-200"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{serverError}</span>
                </div>
              )}

              {needsSetup ? (
                <form onSubmit={handleSetupSubmit} className="space-y-4" noValidate>
                  <div>
                    <label
                      htmlFor="setup-fullname"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('auth.fullNameLabel')}
                    </label>
                    <input
                      id="setup-fullname"
                      type="text"
                      autoComplete="name"
                      placeholder={t('auth.fullNamePlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600"
                      {...setupForm.register('fullName')}
                    />
                    {setupForm.formState.errors.fullName && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {setupForm.formState.errors.fullName.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="setup-username"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('auth.usernameLabel')}
                    </label>
                    <input
                      id="setup-username"
                      type="text"
                      autoComplete="username"
                      placeholder={t('auth.usernamePlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600"
                      {...setupForm.register('username')}
                    />
                    {setupForm.formState.errors.username && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {setupForm.formState.errors.username.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="setup-email"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('auth.emailLabel')}
                    </label>
                    <input
                      id="setup-email"
                      type="email"
                      autoComplete="email"
                      placeholder={t('auth.emailPlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600"
                      {...setupForm.register('email')}
                    />
                    {setupForm.formState.errors.email && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {setupForm.formState.errors.email.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="setup-password"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('auth.passwordLabel')}
                    </label>
                    <input
                      id="setup-password"
                      type="password"
                      autoComplete="new-password"
                      placeholder={t('auth.passwordPlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600"
                      {...setupForm.register('password')}
                    />
                    {setupForm.formState.errors.password && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {setupForm.formState.errors.password.message}
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={setupForm.formState.isSubmitting || dbDown}
                    className="w-full rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition-colors min-h-[44px] focus-visible:outline-2 focus-visible:outline-blue-600"
                  >
                    {setupForm.formState.isSubmitting
                      ? t('auth.creatingAdmin')
                      : t('auth.createAdminButton')}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleLoginSubmit} className="space-y-4" noValidate>
                  <div>
                    <label
                      htmlFor="login-identifier"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('auth.identifierLabel')}
                    </label>
                    <input
                      id="login-identifier"
                      type="text"
                      autoComplete="username"
                      placeholder={t('auth.identifierPlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600"
                      {...loginForm.register('identifier')}
                    />
                    {loginForm.formState.errors.identifier && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {loginForm.formState.errors.identifier.message}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="login-password"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {t('auth.passwordLabel')}
                    </label>
                    <input
                      id="login-password"
                      type="password"
                      autoComplete="current-password"
                      placeholder={t('auth.passwordPlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600"
                      {...loginForm.register('password')}
                    />
                    {loginForm.formState.errors.password && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {loginForm.formState.errors.password.message}
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={loginForm.formState.isSubmitting || dbDown}
                    className="w-full rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-white transition-colors min-h-[44px] focus-visible:outline-2 focus-visible:outline-blue-600"
                  >
                    {loginForm.formState.isSubmitting
                      ? t('auth.signingIn')
                      : t('auth.signInButton')}
                  </button>
                </form>
              )}
            </>
          )}

          <div className="pt-4 mt-4 border-t border-slate-200 dark:border-slate-800">
            <Link
              to="/apply"
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 px-4 py-2.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100/80 dark:hover:bg-blue-900/50 transition-colors"
            >
              <UserPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('admissions.loginCta')}</span>
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
