import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ClipboardCopy,
  ExternalLink,
  Search,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  APPLICATION_STATUSES,
  enrollApplicationSchema,
  type ApplicationsListResponseDto,
  type ApplicationStatus,
  type GroupDto,
  type StudentApplicationDto,
} from '../../shared/schemas.ts';

type EnrollApplicationFormValues = z.input<typeof enrollApplicationSchema>;
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';

const STATUS_BADGE_CLASS: Record<ApplicationStatus, string> = {
  pending:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
  under_review:
    'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900',
  approved:
    'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
  rejected:
    'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900',
  enrolled:
    'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-900',
};

function buildSuggestedUsername(app: StudentApplicationDto): string {
  const refSlug = app.referenceCode.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `stu_${refSlug.slice(-8)}`;
}

export function AdmissionsPage() {
  const { t, i18n } = useTranslation();
  const { isPreviewMode } = useAuth();
  const queryClient = useQueryClient();
  const isAr = i18n.language === 'ar';

  const [statusFilter, setStatusFilter] = useState<ApplicationStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  const [selectedApp, setSelectedApp] = useState<StudentApplicationDto | null>(null);
  const [reviewStatus, setReviewStatus] = useState<'pending' | 'under_review' | 'approved' | 'rejected'>('under_review');
  const [reviewNotes, setReviewNotes] = useState('');

  const [enrollTarget, setEnrollTarget] = useState<StudentApplicationDto | null>(null);

  const publicApplyUrl = useMemo(() => {
    if (typeof window === 'undefined') return '/apply';
    return `${window.location.origin}/apply`;
  }, []);

  const applicationsQuery = useQuery<ApplicationsListResponseDto>({
    queryKey: ['admissions', statusFilter, searchQuery.trim()],
    enabled: !isPreviewMode,
    queryFn: () => {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (searchQuery.trim()) params.set('search', searchQuery.trim());
      const qs = params.toString();
      return apiRequest<ApplicationsListResponseDto>(`/api/admissions${qs ? `?${qs}` : ''}`);
    },
  });

  const groupsQuery = useQuery<{ items: GroupDto[] }>({
    queryKey: ['groups', 'for-admissions'],
    enabled: !isPreviewMode && Boolean(enrollTarget),
    queryFn: () => apiRequest<{ items: GroupDto[] }>('/api/groups?limit=100&offset=0'),
  });

  const enrollForm = useForm<EnrollApplicationFormValues>({
    resolver: zodResolver(enrollApplicationSchema),
    defaultValues: {
      username: '',
      email: '',
      password: '',
      studentCode: '',
      groupId: '',
      preferredLang: 'ar',
      reviewNotes: '',
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: (payload: {
      id: string;
      status: 'pending' | 'under_review' | 'approved' | 'rejected';
      reviewNotes: string;
    }) =>
      apiRequest<{ application: StudentApplicationDto }>(`/api/admissions/${payload.id}`, {
        method: 'PATCH',
        body: { status: payload.status, reviewNotes: payload.reviewNotes },
      }),
    onSuccess: () => {
      setFeedback({ type: 'success', text: t('admissions.reviewSaved') });
      setSelectedApp(null);
      void queryClient.invalidateQueries({ queryKey: ['admissions'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : t('common.error'),
      });
    },
  });

  const enrollMutation = useMutation({
    mutationFn: (payload: { id: string; input: EnrollApplicationFormValues }) =>
      apiRequest<{ ok: true; studentId: string; application: StudentApplicationDto }>(
        `/api/admissions/${payload.id}/enroll`,
        {
          method: 'POST',
          body: payload.input,
        },
      ),
    onSuccess: () => {
      setFeedback({ type: 'success', text: t('admissions.enrollSuccess') });
      setEnrollTarget(null);
      enrollForm.reset();
      void queryClient.invalidateQueries({ queryKey: ['admissions'] });
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'recipients'] });
    },
    onError: (err) => {
      setFeedback({
        type: 'error',
        text: err instanceof ApiError ? err.message : t('common.error'),
      });
    },
  });

  const handleCopyPublicLink = async () => {
    try {
      await navigator.clipboard.writeText(publicApplyUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const openReviewModal = (app: StudentApplicationDto) => {
    setSelectedApp(app);
    setReviewStatus(app.status === 'enrolled' ? 'approved' : app.status);
    setReviewNotes(app.reviewNotes ?? '');
    setFeedback(null);
  };

  const openEnrollModal = (app: StudentApplicationDto) => {
    setEnrollTarget(app);
    setFeedback(null);
    enrollForm.reset({
      username: buildSuggestedUsername(app),
      email: app.guardianEmail,
      password: '',
      studentCode: `ST-${app.referenceCode.slice(-6)}`,
      groupId: '',
      preferredLang: isAr ? 'ar' : 'en',
      reviewNotes: app.reviewNotes ?? '',
    });
  };

  const items = applicationsQuery.data?.items ?? [];
  const counts = applicationsQuery.data?.counts ?? {
    pending: 0,
    under_review: 0,
    approved: 0,
    rejected: 0,
    enrolled: 0,
  };
  const totalCount =
    counts.pending + counts.under_review + counts.approved + counts.rejected + counts.enrolled;

  return (
    <Layout pageTitle={t('admissions.adminTitle')}>
      <div className="space-y-6">
        {/* Shareable public link card */}
        <section className="rounded-2xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <h2 className="text-sm font-bold text-blue-950 dark:text-blue-200 flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>{t('admissions.shareLinkTitle')}</span>
            </h2>
            <p className="text-xs text-blue-900/80 dark:text-blue-300/80">
              {t('admissions.shareLinkSubtitle')}
            </p>
            <p className="font-mono text-xs bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 rounded-lg px-3 py-2 text-slate-800 dark:text-slate-200 truncate" dir="ltr">
              {publicApplyUrl}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyPublicLink()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              <span>{copiedLink ? t('admissions.copied') : t('admissions.copyLink')}</span>
            </button>
            <a
              href="/apply"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 dark:border-blue-700 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{t('admissions.openPublicForm')}</span>
            </a>
          </div>
        </section>

        {feedback && (
          <div
            className={`rounded-xl border px-4 py-3 text-sm ${
              feedback.type === 'success'
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {applicationsQuery.isError && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
            {applicationsQuery.error instanceof ApiError
              ? applicationsQuery.error.message
              : t('common.error')}
          </div>
        )}

        {/* Status counts */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={`rounded-xl border p-3.5 text-start transition-colors cursor-pointer ${
              statusFilter === 'all'
                ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300'
            }`}
          >
            <p className="text-xs text-slate-500 dark:text-slate-400">{t('admissions.filterAll')}</p>
            <p className="text-xl font-bold tabular-nums mt-1">{totalCount}</p>
          </button>
          {APPLICATION_STATUSES.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-xl border p-3.5 text-start transition-colors cursor-pointer ${
                statusFilter === st
                  ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/30'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300'
              }`}
            >
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {t(`admissions.statuses.${st}`)}
              </p>
              <p className="text-xl font-bold tabular-nums mt-1">{counts[st]}</p>
            </button>
          ))}
        </div>

        {/* Search & Table */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="h-4 w-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('admissions.searchPlaceholder')}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-9 pe-3 py-2 text-xs focus-visible:outline-2 focus-visible:outline-blue-600"
              />
            </div>
          </div>

          {applicationsQuery.isLoading ? (
            <div className="p-8 text-center text-sm text-slate-500">{t('common.loading')}</div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                {t('admissions.emptyTitle')}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('admissions.emptyBody')}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-3 text-start font-semibold">{t('admissions.referenceCode')}</th>
                    <th className="px-4 py-3 text-start font-semibold">{t('admissions.studentFullName')}</th>
                    <th className="px-4 py-3 text-start font-semibold">{t('admissions.requestedGrade')}</th>
                    <th className="px-4 py-3 text-start font-semibold">{t('admissions.guardianName')}</th>
                    <th className="px-4 py-3 text-start font-semibold">{t('admissions.status')}</th>
                    <th className="px-4 py-3 text-start font-semibold">{t('admissions.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((app) => (
                    <tr key={app.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {app.referenceCode}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-900 dark:text-slate-100">
                        {app.studentFullName}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                        {app.requestedGrade}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                        <div>{app.guardianName}</div>
                        <div className="font-mono text-[11px] text-slate-400" dir="ltr">
                          {app.guardianPhone}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${STATUS_BADGE_CLASS[app.status]}`}
                        >
                          {t(`admissions.statuses.${app.status}`)}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openReviewModal(app)}
                            className="rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {t('admissions.reviewAction')}
                          </button>
                          {app.status !== 'enrolled' && app.status !== 'rejected' && (
                            <button
                              type="button"
                              onClick={() => openEnrollModal(app)}
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
                            >
                              <UserCheck className="h-3 w-3" />
                              <span>{t('admissions.enrollAction')}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Review Modal */}
      {selectedApp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <p className="font-mono text-xs text-slate-500">{selectedApp.referenceCode}</p>
                <h3 className="text-base font-bold">{selectedApp.studentFullName}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedApp(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <span className="text-slate-500">{t('admissions.requestedGrade')}:</span>{' '}
                <span className="font-semibold">{selectedApp.requestedGrade}</span>
              </div>
              <div>
                <span className="text-slate-500">{t('admissions.dateOfBirth')}:</span>{' '}
                <span className="font-semibold">{selectedApp.dateOfBirth || '—'}</span>
              </div>
              <div>
                <span className="text-slate-500">{t('admissions.guardianName')}:</span>{' '}
                <span className="font-semibold">{selectedApp.guardianName}</span>
              </div>
              <div>
                <span className="text-slate-500">{t('admissions.guardianPhone')}:</span>{' '}
                <span className="font-mono font-semibold" dir="ltr">
                  {selectedApp.guardianPhone}
                </span>
              </div>
              <div className="sm:col-span-2">
                <span className="text-slate-500">{t('admissions.guardianEmail')}:</span>{' '}
                <span className="font-mono font-semibold" dir="ltr">
                  {selectedApp.guardianEmail}
                </span>
              </div>
              {selectedApp.previousSchool && (
                <div className="sm:col-span-2">
                  <span className="text-slate-500">{t('admissions.previousSchool')}:</span>{' '}
                  <span className="font-semibold">{selectedApp.previousSchool}</span>
                </div>
              )}
              {selectedApp.address && (
                <div className="sm:col-span-2">
                  <span className="text-slate-500">{t('admissions.address')}:</span>{' '}
                  <span className="font-semibold">{selectedApp.address}</span>
                </div>
              )}
              {selectedApp.notes && (
                <div className="sm:col-span-2 rounded-lg bg-slate-50 dark:bg-slate-950 p-3">
                  <p className="text-slate-500 mb-1">{t('admissions.notes')}:</p>
                  <p>{selectedApp.notes}</p>
                </div>
              )}
            </div>

            {selectedApp.status !== 'enrolled' && (
              <div className="space-y-3 border-t border-slate-100 dark:border-slate-800 pt-4">
                <div>
                  <label
                    htmlFor="review-status"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('admissions.status')}
                  </label>
                  <select
                    id="review-status"
                    value={reviewStatus}
                    onChange={(e) =>
                      setReviewStatus(
                        e.target.value as 'pending' | 'under_review' | 'approved' | 'rejected',
                      )
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  >
                    <option value="pending">{t('admissions.statuses.pending')}</option>
                    <option value="under_review">{t('admissions.statuses.under_review')}</option>
                    <option value="approved">{t('admissions.statuses.approved')}</option>
                    <option value="rejected">{t('admissions.statuses.rejected')}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="review-notes"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('admissions.reviewNotes')}
                  </label>
                  <textarea
                    id="review-notes"
                    rows={3}
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedApp(null)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={updateStatusMutation.isPending}
                    onClick={() =>
                      updateStatusMutation.mutate({
                        id: selectedApp.id,
                        status: reviewStatus,
                        reviewNotes,
                      })
                    }
                    className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    {t('common.save')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Enroll Modal */}
      {enrollTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={enrollForm.handleSubmit((input) =>
              enrollMutation.mutate({ id: enrollTarget.id, input }),
            )}
            className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold">{t('admissions.enrollModalTitle')}</h3>
                <p className="text-xs text-slate-500">{enrollTarget.studentFullName}</p>
              </div>
              <button
                type="button"
                onClick={() => setEnrollTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold mb-1">{t('users.username')} *</label>
                <input
                  type="text"
                  dir="ltr"
                  {...enrollForm.register('username')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
                {enrollForm.formState.errors.username && (
                  <p className="text-[11px] text-rose-600 mt-1">
                    {enrollForm.formState.errors.username.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1">
                  {t('admissions.studentCode')} *
                </label>
                <input
                  type="text"
                  dir="ltr"
                  {...enrollForm.register('studentCode')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
                {enrollForm.formState.errors.studentCode && (
                  <p className="text-[11px] text-rose-600 mt-1">
                    {enrollForm.formState.errors.studentCode.message}
                  </p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold mb-1">{t('users.email')} *</label>
                <input
                  type="email"
                  dir="ltr"
                  {...enrollForm.register('email')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
                {enrollForm.formState.errors.email && (
                  <p className="text-[11px] text-rose-600 mt-1">
                    {enrollForm.formState.errors.email.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1">{t('auth.passwordLabel')} *</label>
                <input
                  type="password"
                  {...enrollForm.register('password')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                />
                {enrollForm.formState.errors.password && (
                  <p className="text-[11px] text-rose-600 mt-1">
                    {enrollForm.formState.errors.password.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1">{t('admissions.assignGroup')}</label>
                <select
                  {...enrollForm.register('groupId')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
                >
                  <option value="">{t('admissions.noGroupYet')}</option>
                  {(groupsQuery.data?.items ?? []).map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setEnrollTarget(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                disabled={enrollMutation.isPending}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                {enrollMutation.isPending ? t('common.loading') : t('admissions.confirmEnroll')}
              </button>
            </div>
          </form>
        </div>
      )}
    </Layout>
  );
}
