import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  createSubjectSchema,
  SUBJECT_COLOR_PALETTE,
  type CreateSubjectInput,
  type PaginatedResponse,
  type SubjectDto,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

const PAGE_LIMIT = 15;

type SubjectFormValues = z.input<typeof createSubjectSchema>;

const INITIAL_PREVIEW_SUBJECTS: SubjectDto[] = [
  {
    id: '50000000-0000-4000-8000-000000000001',
    name: 'Mathematics',
    nameAr: 'الرياضيات',
    code: 'MATH101',
    color: '#2563EB',
    createdAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '50000000-0000-4000-8000-000000000002',
    name: 'Physics',
    nameAr: 'الفيزياء',
    code: 'PHYS101',
    color: '#059669',
    createdAt: '2026-09-01T08:05:00.000Z',
  },
  {
    id: '50000000-0000-4000-8000-000000000003',
    name: 'Arabic Language',
    nameAr: 'اللغة العربية',
    code: 'ARAB101',
    color: '#D97706',
    createdAt: '2026-09-01T08:10:00.000Z',
  },
  {
    id: '50000000-0000-4000-8000-000000000004',
    name: 'Computer Science',
    nameAr: 'علوم الحاسب',
    code: 'CS101',
    color: '#7C3AED',
    createdAt: '2026-09-01T08:15:00.000Z',
  },
];

export function SubjectsPage() {
  const { t } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';

  const [offset, setOffset] = useState(0);
  const [editingSubject, setEditingSubject] = useState<SubjectDto | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewSubjects, setPreviewSubjects] = useState<SubjectDto[]>(INITIAL_PREVIEW_SUBJECTS);

  const subjectsQuery = useQuery<PaginatedResponse<SubjectDto>>({
    queryKey: ['subjects', { limit: PAGE_LIMIT, offset }],
    enabled: !isPreviewMode,
    queryFn: () =>
      apiRequest<PaginatedResponse<SubjectDto>>(
        `/api/subjects?limit=${PAGE_LIMIT}&offset=${offset}`,
      ),
  });

  const form = useForm<SubjectFormValues, unknown, CreateSubjectInput>({
    resolver: zodResolver(createSubjectSchema),
    defaultValues: {
      name: '',
      nameAr: '',
      code: '',
      color: '#2563EB',
    },
  });

  const selectedColor = form.watch('color') ?? '#2563EB';

  const saveMutation = useMutation({
    mutationFn: (input: CreateSubjectInput) => {
      if (editingSubject) {
        return apiRequest<{ subject: SubjectDto }>(`/api/subjects/${editingSubject.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ subject: SubjectDto }>('/api/subjects', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['subjects'] });
      void queryClient.invalidateQueries({ queryKey: ['teachers'] });
      setIsModalOpen(false);
      setEditingSubject(null);
      setFormError(null);
      form.reset();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/subjects/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['subjects'] });
    },
    onError: (error) => {
      setActionError(error instanceof ApiError ? error.message : t('common.error'));
    },
  });

  const openCreateModal = () => {
    setEditingSubject(null);
    setFormError(null);
    form.reset({ name: '', nameAr: '', code: '', color: '#2563EB' });
    setIsModalOpen(true);
  };

  const openEditModal = (subject: SubjectDto) => {
    setEditingSubject(subject);
    setFormError(null);
    form.reset({
      name: subject.name,
      nameAr: subject.nameAr ?? '',
      code: subject.code,
      color: subject.color,
    });
    setIsModalOpen(true);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const normalizedCode = values.code.toUpperCase();
      const duplicate = previewSubjects.some(
        (s) => s.id !== editingSubject?.id && s.code.toUpperCase() === normalizedCode,
      );
      if (duplicate) {
        setFormError('Subject code already exists');
        return;
      }
      if (editingSubject) {
        setPreviewSubjects((prev) =>
          prev.map((s) =>
            s.id === editingSubject.id
              ? {
                  ...s,
                  name: values.name,
                  nameAr: values.nameAr || null,
                  code: normalizedCode,
                  color: values.color,
                }
              : s,
          ),
        );
      } else {
        setPreviewSubjects((prev) => [
          {
            id: crypto.randomUUID(),
            name: values.name,
            nameAr: values.nameAr || null,
            code: normalizedCode,
            color: values.color,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
      setIsModalOpen(false);
      setEditingSubject(null);
      return;
    }

    try {
      await saveMutation.mutateAsync(values);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  const handleDelete = (id: string) => {
    if (isPreviewMode) {
      setPreviewSubjects((prev) => prev.filter((s) => s.id !== id));
      return;
    }
    void deleteMutation.mutate(id);
  };

  const items = isPreviewMode
    ? previewSubjects.slice(offset, offset + PAGE_LIMIT)
    : (subjectsQuery.data?.items ?? []);
  const total = isPreviewMode ? previewSubjects.length : (subjectsQuery.data?.total ?? 0);
  const fromCount = total === 0 ? 0 : offset + 1;
  const toCount = Math.min(offset + PAGE_LIMIT, total);

  return (
    <Layout pageTitle={t('subjects.title')}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">{t('subjects.subtitle')}</p>
          {isAdmin && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('subjects.addSubject')}</span>
            </button>
          )}
        </div>

        {actionError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-xs text-red-800 dark:text-red-200"
          >
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(null)} className="underline">
              {t('common.cancel')}
            </button>
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {!isPreviewMode && subjectsQuery.isLoading ? (
            <div className="p-6 space-y-3 animate-pulse">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="h-11 rounded bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : !isPreviewMode && subjectsQuery.isError ? (
            <div className="p-8 text-center space-y-3">
              <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
              <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
              <button
                type="button"
                onClick={() => void subjectsQuery.refetch()}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.retry')}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('subjects.emptyTitle')}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('subjects.emptyDescription')}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('subjects.addSubject')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-start border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <th className="px-4 py-3 text-start">{t('subjects.columns.name')}</th>
                    <th className="px-4 py-3 text-start">{t('subjects.columns.nameAr')}</th>
                    <th className="px-4 py-3 text-start">{t('subjects.columns.code')}</th>
                    <th className="px-4 py-3 text-start">{t('subjects.columns.color')}</th>
                    {isAdmin && (
                      <th className="px-4 py-3 text-end">{t('subjects.columns.actions')}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((subject) => (
                    <tr
                      key={subject.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {subject.name}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {subject.nameAr ?? '—'}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {subject.code}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-2 font-mono text-xs text-slate-600 dark:text-slate-300">
                          <span
                            className="h-3.5 w-3.5 rounded-sm shrink-0 border border-black/10"
                            style={{ backgroundColor: subject.color }}
                            aria-hidden="true"
                          />
                          <span>{subject.color}</span>
                        </span>
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-3 text-end whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => openEditModal(subject)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                              aria-label={t('common.edit')}
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(subject.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                              aria-label={t('common.delete')}
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex items-center justify-between gap-4 px-4 py-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
            <span className="tabular-nums">
              {t('users.showing', { from: fromCount, to: toCount, total })}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={offset === 0}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                className="rounded-md border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                {t('users.previous')}
              </button>
              <button
                type="button"
                disabled={offset + PAGE_LIMIT >= total}
                onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
                className="rounded-md border border-slate-200 dark:border-slate-700 px-3 py-1.5 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                {t('users.next')}
              </button>
            </div>
          </div>
        </div>
      </div>

      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="subject-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <h2 id="subject-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingSubject ? t('subjects.editSubject') : t('subjects.addSubject')}
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label={t('common.cancel')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-200"
              >
                {formError}
              </div>
            )}

            <form onSubmit={onSubmit} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="subject-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('subjects.nameLabel')}
                </label>
                <input
                  id="subject-name"
                  type="text"
                  placeholder={t('subjects.namePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('name')}
                />
                {form.formState.errors.name && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.name.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="subject-name-ar"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('subjects.nameArLabel')}
                </label>
                <input
                  id="subject-name-ar"
                  type="text"
                  dir="rtl"
                  placeholder={t('subjects.nameArPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('nameAr')}
                />
              </div>

              <div>
                <label
                  htmlFor="subject-code"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('subjects.codeLabel')}
                </label>
                <input
                  id="subject-code"
                  type="text"
                  placeholder={t('subjects.codePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('code')}
                />
                {form.formState.errors.code && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.code.message}
                  </p>
                )}
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                  {t('subjects.colorLabel')}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {SUBJECT_COLOR_PALETTE.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => form.setValue('color', hex, { shouldValidate: true })}
                      className={`h-8 w-8 rounded-lg border transition-transform ${
                        selectedColor.toUpperCase() === hex
                          ? 'ring-2 ring-blue-600 ring-offset-2 dark:ring-offset-slate-900 scale-105'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                      style={{ backgroundColor: hex }}
                      aria-label={hex}
                    />
                  ))}
                  <input
                    type="text"
                    aria-label={t('subjects.colorLabel')}
                    className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('color')}
                  />
                </div>
                {form.formState.errors.color && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.color.message}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && saveMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && saveMutation.isPending
                    ? t('common.saving')
                    : editingSubject
                      ? t('common.save')
                      : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
}
