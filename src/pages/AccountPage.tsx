import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Info,
  KeyRound,
  Mail,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  changeOwnEmailSchema,
  changeOwnPasswordSchema,
  type AuthUser,
  type UserAccountDetailsDto,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

export function AccountPage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode, updateCurrentUser } = useAuth();
  const queryClient = useQueryClient();

  const [emailInput, setEmailInput] = useState(user?.email ?? '');
  const [emailFeedback, setEmailFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordFeedback, setPasswordFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const accountQuery = useQuery<{ account: UserAccountDetailsDto }>({
    queryKey: ['auth', 'account'],
    enabled: !isPreviewMode && Boolean(user) && !user?.forcePasswordChange,
    queryFn: () => apiRequest<{ account: UserAccountDetailsDto }>('/api/auth/account'),
  });

  const accountDetails: UserAccountDetailsDto | null = isPreviewMode
    ? user
      ? {
          ...user,
          teacherProfile:
            user.role === 'teacher'
              ? {
                  teacherId: 'preview-teacher',
                  employeeCode: 'TCH-101',
                  specialization: 'Mathematics',
                  phone: '+971 50 555 0101',
                }
              : null,
          studentProfile:
            user.role === 'student'
              ? {
                  studentId: 'preview-student',
                  studentCode: 'STD-1001',
                  dateOfBirth: '2010-04-12',
                  groupId: null,
                  groupName: 'Grade 10 - A',
                }
              : null,
          emailVerificationSupported: false,
        }
      : null
    : (accountQuery.data?.account ?? null);

  useEffect(() => {
    if (accountDetails?.email) {
      setEmailInput(accountDetails.email);
    } else if (user?.email) {
      setEmailInput(user.email);
    }
  }, [accountDetails?.email, user?.email]);

  const emailMutation = useMutation({
    mutationFn: (email: string) =>
      apiRequest<{
        user: AuthUser;
        changed: boolean;
        emailVerificationSupported: boolean;
      }>('/api/auth/email', {
        method: 'PATCH',
        body: { email },
      }),
    onSuccess: (res) => {
      updateCurrentUser(res.user);
      void queryClient.invalidateQueries({ queryKey: ['auth', 'account'] });
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      setEmailInput(res.user.email);
      setEmailFeedback({
        type: res.changed ? 'success' : 'info',
        message: res.changed ? t('account.emailUpdated') : t('account.emailUnchanged'),
      });
    },
    onError: (err) => {
      setEmailFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : t('common.error'),
      });
    },
  });

  const passwordMutation = useMutation({
    mutationFn: (payload: { currentPassword: string; newPassword: string }) =>
      apiRequest<{ ok: true }>('/api/auth/password', {
        method: 'PATCH',
        body: payload,
      }),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      if (user?.forcePasswordChange) {
        updateCurrentUser({ ...user, forcePasswordChange: false });
      }
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      void queryClient.invalidateQueries({ queryKey: ['auth', 'account'] });
      setPasswordFeedback({
        type: 'success',
        message: t('account.passwordUpdated'),
      });
    },
    onError: (err) => {
      setPasswordFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : t('common.error'),
      });
    },
  });

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setEmailFeedback(null);

    const parsed = changeOwnEmailSchema.safeParse({ email: emailInput });
    if (!parsed.success) {
      setEmailFeedback({
        type: 'error',
        message: parsed.error.issues[0]?.message ?? t('account.invalidEmail'),
      });
      return;
    }

    if (isPreviewMode && user) {
      const normalized = parsed.data.email.trim().toLowerCase();
      if (normalized === user.email.toLowerCase()) {
        setEmailFeedback({ type: 'info', message: t('account.emailUnchanged') });
        return;
      }
      updateCurrentUser({ ...user, email: normalized });
      setEmailFeedback({ type: 'success', message: t('account.emailUpdated') });
      return;
    }

    await emailMutation.mutateAsync(parsed.data.email);
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordFeedback(null);

    const parsed = changeOwnPasswordSchema.safeParse({
      currentPassword,
      newPassword,
    });
    if (!parsed.success) {
      setPasswordFeedback({
        type: 'error',
        message: parsed.error.issues[0]?.message ?? t('common.error'),
      });
      return;
    }

    if (newPassword !== confirmPassword) {
      setPasswordFeedback({
        type: 'error',
        message: t('account.passwordMismatch'),
      });
      return;
    }

    if (isPreviewMode) {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordFeedback({ type: 'success', message: t('account.passwordUpdated') });
      return;
    }

    await passwordMutation.mutateAsync(parsed.data);
  };

  const displayUser = accountDetails ?? user;
  const formattedCreatedAt = displayUser?.createdAt
    ? new Date(displayUser.createdAt).toLocaleDateString(
        i18n.language === 'ar' ? 'ar-SA' : 'en-US',
        { year: 'numeric', month: 'short', day: 'numeric' },
      )
    : '—';

  return (
    <Layout pageTitle={t('account.title')}>
      <div className="space-y-6">
        {user?.forcePasswordChange && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              يجب تغيير كلمة المرور قبل استخدام بقية أقسام النظام.
            </span>
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="text-sm text-slate-600 dark:text-slate-400">{t('account.subtitle')}</p>
          </div>
          {user?.role === 'admin' && (
            <Link
              to="/users"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Users className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              <span>{t('account.manageAllUsersLink')}</span>
            </Link>
          )}
        </div>

        {/* Personal Account Details */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
                <UserCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('account.detailsTitle')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t('account.detailsSubtitle')}
                </p>
              </div>
            </div>
            {displayUser && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{displayUser.isActive ? t('users.active') : t('users.inactive')}</span>
              </span>
            )}
          </div>

          {!isPreviewMode && accountQuery.isLoading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : (
            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('auth.fullNameLabel')}
                </dt>
                <dd className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {displayUser?.fullName ?? '—'}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('dashboard.username')}
                </dt>
                <dd className="mt-1 text-sm font-mono text-slate-900 dark:text-slate-100">
                  {displayUser?.username ?? '—'}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('dashboard.email')}
                </dt>
                <dd className="mt-1 text-sm font-mono text-slate-900 dark:text-slate-100 break-all">
                  {displayUser?.email ?? '—'}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('users.roleLabel')}
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                  {displayUser ? t(`roles.${displayUser.role}`) : '—'}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('dashboard.language')}
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                  {displayUser?.preferredLang === 'ar'
                    ? t('settings.audit.values.ar')
                    : t('settings.audit.values.en')}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {t('dashboard.memberSince')}
                </dt>
                <dd className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100 tabular-nums">
                  {formattedCreatedAt}
                </dd>
              </div>

              {accountDetails?.teacherProfile && (
                <>
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t('teachers.employeeCodeLabel')}
                    </dt>
                    <dd className="mt-1 text-sm font-mono text-slate-900 dark:text-slate-100">
                      {accountDetails.teacherProfile.employeeCode}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t('teachers.specializationLabel')}
                    </dt>
                    <dd className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                      {accountDetails.teacherProfile.specialization || '—'}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t('teachers.phoneLabel')}
                    </dt>
                    <dd className="mt-1 text-sm font-mono text-slate-900 dark:text-slate-100">
                      {accountDetails.teacherProfile.phone || '—'}
                    </dd>
                  </div>
                </>
              )}

              {accountDetails?.studentProfile && (
                <>
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t('account.studentCodeLabel')}
                    </dt>
                    <dd className="mt-1 text-sm font-mono text-slate-900 dark:text-slate-100">
                      {accountDetails.studentProfile.studentCode}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t('parentLinks.groupLabel')}
                    </dt>
                    <dd className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
                      {accountDetails.studentProfile.groupName || t('parentLinks.unassignedGroup')}
                    </dd>
                  </div>
                  <div className="rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t('account.dateOfBirthLabel')}
                    </dt>
                    <dd className="mt-1 text-sm font-mono text-slate-900 dark:text-slate-100">
                      {accountDetails.studentProfile.dateOfBirth || '—'}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          )}
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Change Email Section */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                <Mail className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('account.changeEmailTitle')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t('account.changeEmailSubtitle')}
                </p>
              </div>
            </div>

            {emailFeedback && (
              <div
                role={emailFeedback.type === 'error' ? 'alert' : 'status'}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs ${
                  emailFeedback.type === 'error'
                    ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                    : emailFeedback.type === 'success'
                      ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                      : 'border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-200'
                }`}
              >
                {emailFeedback.type === 'error' ? (
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{emailFeedback.message}</span>
              </div>
            )}

            <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="account-email-input"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('auth.emailLabel')}
                </label>
                <input
                  id="account-email-input"
                  type="email"
                  autoComplete="email"
                  value={emailInput}
                  onChange={(e) => {
                    setEmailInput(e.target.value);
                    setEmailFeedback(null);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 px-3 py-2.5 text-xs text-slate-600 dark:text-slate-400">
                <Info className="h-4 w-4 shrink-0 mt-0.5 text-slate-500" aria-hidden="true" />
                <span>{t('account.emailVerificationNote')}</span>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={!isPreviewMode && emailMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {!isPreviewMode && emailMutation.isPending
                    ? t('common.saving')
                    : t('account.saveEmailButton')}
                </button>
              </div>
            </form>
          </section>

          {/* Change Password Section */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                <KeyRound className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('account.changePasswordTitle')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t('account.changePasswordSubtitle')}
                </p>
              </div>
            </div>

            {passwordFeedback && (
              <div
                role={passwordFeedback.type === 'error' ? 'alert' : 'status'}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs ${
                  passwordFeedback.type === 'error'
                    ? 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                    : 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                }`}
              >
                {passwordFeedback.type === 'error' ? (
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>{passwordFeedback.message}</span>
              </div>
            )}

            <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="account-current-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('account.currentPasswordLabel')}
                </label>
                <input
                  id="account-current-password"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    setPasswordFeedback(null);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="account-new-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('account.newPasswordLabel')}
                </label>
                <input
                  id="account-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    setPasswordFeedback(null);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="account-confirm-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('account.confirmPasswordLabel')}
                </label>
                <input
                  id="account-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setPasswordFeedback(null);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={!isPreviewMode && passwordMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {!isPreviewMode && passwordMutation.isPending
                    ? t('common.saving')
                    : t('account.savePasswordButton')}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </Layout>
  );
}
