import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Pencil, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  createTeacherSchema,
  updateTeacherSchema,
  type CreateTeacherInput,
  type PaginatedResponse,
  type SubjectDto,
  type TeacherDto,
  type UpdateTeacherInput,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

const PAGE_LIMIT = 12;

type CreateTeacherFormValues = z.input<typeof createTeacherSchema>;
type UpdateTeacherFormValues = z.input<typeof updateTeacherSchema>;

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

const INITIAL_PREVIEW_TEACHERS: TeacherDto[] = [
  {
    id: '60000000-0000-4000-8000-000000000001',
    userId: '10000000-0000-4000-8000-000000000002',
    fullName: 'Tariq Al-Sayed',
    username: 't.tariq',
    email: 'tariq@schoolhub.local',
    isActive: true,
    employeeCode: 'TCH-101',
    specialization: 'Mathematics & Physics',
    phone: '+971 50 555 0101',
    subjects: [INITIAL_PREVIEW_SUBJECTS[0], INITIAL_PREVIEW_SUBJECTS[1]],
    createdAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '60000000-0000-4000-8000-000000000002',
    userId: '10000000-0000-4000-8000-000000000003',
    fullName: 'Salma Haddad',
    username: 't.salma',
    email: 'salma@schoolhub.local',
    isActive: true,
    employeeCode: 'TCH-102',
    specialization: 'Arabic Literature',
    phone: '+971 50 555 0102',
    subjects: [INITIAL_PREVIEW_SUBJECTS[2]],
    createdAt: '2026-09-01T08:10:00.000Z',
  },
];

export function TeachersPage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';
  const isArabic = i18n.language === 'ar';

  const [offset, setOffset] = useState(0);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingTeacher, setEditingTeacher] = useState<TeacherDto | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [previewTeachers, setPreviewTeachers] = useState<TeacherDto[]>(INITIAL_PREVIEW_TEACHERS);

  const teachersQuery = useQuery<PaginatedResponse<TeacherDto>>({
    queryKey: ['teachers', { limit: PAGE_LIMIT, offset }],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: () =>
      apiRequest<PaginatedResponse<TeacherDto>>(
        `/api/teachers?limit=${PAGE_LIMIT}&offset=${offset}`,
      ),
  });

  const subjectsQuery = useQuery<PaginatedResponse<SubjectDto>>({
    queryKey: ['subjects', 'lookup'],
    enabled: !isPreviewMode,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<SubjectDto>>('/api/subjects?limit=100&offset=0'),
  });

  const createForm = useForm<CreateTeacherFormValues, unknown, CreateTeacherInput>({
    resolver: zodResolver(createTeacherSchema),
    defaultValues: {
      fullName: '',
      username: '',
      email: '',
      password: '',
      preferredLang: 'en',
      employeeCode: '',
      specialization: '',
      phone: '',
      subjectIds: [],
    },
  });

  const editForm = useForm<UpdateTeacherFormValues, unknown, UpdateTeacherInput>({
    resolver: zodResolver(updateTeacherSchema),
    defaultValues: {
      fullName: '',
      employeeCode: '',
      specialization: '',
      phone: '',
      subjectIds: [],
    },
  });

  const createMutation = useMutation({
    mutationFn: (input: CreateTeacherInput) =>
      apiRequest<{ teacher: TeacherDto }>('/api/teachers', {
        method: 'POST',
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['teachers'] });
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'recipients'] });
      setIsCreateOpen(false);
      setFormError(null);
      createForm.reset();
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateTeacherInput }) =>
      apiRequest<{ teacher: TeacherDto }>(`/api/teachers/${id}`, {
        method: 'PATCH',
        body: input,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['teachers'] });
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      setEditingTeacher(null);
      setFormError(null);
    },
  });

  const availableSubjects = isPreviewMode
    ? INITIAL_PREVIEW_SUBJECTS
    : (subjectsQuery.data?.items ?? []);

  const openCreateModal = () => {
    setFormError(null);
    createForm.reset({
      fullName: '',
      username: '',
      email: '',
      password: '',
      preferredLang: isArabic ? 'ar' : 'en',
      employeeCode: '',
      specialization: '',
      phone: '',
      subjectIds: [],
    });
    setIsCreateOpen(true);
  };

  const openEditModal = (teacher: TeacherDto) => {
    setFormError(null);
    setEditingTeacher(teacher);
    editForm.reset({
      fullName: teacher.fullName,
      employeeCode: teacher.employeeCode,
      specialization: teacher.specialization ?? '',
      phone: teacher.phone ?? '',
      subjectIds: teacher.subjects.map((s) => s.id),
    });
  };

  const toggleCreateSubject = (subjectId: string) => {
    const current = createForm.getValues('subjectIds') ?? [];
    const next = current.includes(subjectId)
      ? current.filter((id) => id !== subjectId)
      : [...current, subjectId];
    createForm.setValue('subjectIds', next, { shouldDirty: true });
  };

  const toggleEditSubject = (subjectId: string) => {
    const current = editForm.getValues('subjectIds') ?? [];
    const next = current.includes(subjectId)
      ? current.filter((id) => id !== subjectId)
      : [...current, subjectId];
    editForm.setValue('subjectIds', next, { shouldDirty: true });
  };

  const handleCreateSubmit = createForm.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const codeUpper = values.employeeCode.toUpperCase();
      const duplicate = previewTeachers.some(
        (item) =>
          item.employeeCode === codeUpper ||
          item.username === values.username.toLowerCase() ||
          item.email === values.email.toLowerCase(),
      );
      if (duplicate) {
        setFormError('Username, email, or employee code already exists');
        return;
      }
      const selectedSubjects = availableSubjects.filter((s) => values.subjectIds.includes(s.id));
      setPreviewTeachers((prev) => [
        {
          id: crypto.randomUUID(),
          userId: crypto.randomUUID(),
          fullName: values.fullName,
          username: values.username.toLowerCase(),
          email: values.email.toLowerCase(),
          isActive: true,
          employeeCode: codeUpper,
          specialization: values.specialization || null,
          phone: values.phone || null,
          subjects: selectedSubjects.map((s) => ({
            id: s.id,
            name: s.name,
            nameAr: s.nameAr,
            code: s.code,
            color: s.color,
          })),
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setIsCreateOpen(false);
      return;
    }

    try {
      await createMutation.mutateAsync(values);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  const handleEditSubmit = editForm.handleSubmit(async (values) => {
    if (!editingTeacher) {
      return;
    }
    setFormError(null);
    if (isPreviewMode) {
      const nextCode = (values.employeeCode ?? editingTeacher.employeeCode).toUpperCase();
      const duplicate = previewTeachers.some(
        (item) => item.id !== editingTeacher.id && item.employeeCode === nextCode,
      );
      if (duplicate) {
        setFormError('Employee code already exists');
        return;
      }
      const selectedSubjectIds = values.subjectIds ?? [];
      const selectedSubjects = availableSubjects.filter((s) => selectedSubjectIds.includes(s.id));
      setPreviewTeachers((prev) =>
        prev.map((item) =>
          item.id === editingTeacher.id
            ? {
                ...item,
                fullName: values.fullName ?? item.fullName,
                employeeCode: nextCode,
                specialization:
                  values.specialization !== undefined
                    ? values.specialization || null
                    : item.specialization,
                phone: values.phone !== undefined ? values.phone || null : item.phone,
                subjects: selectedSubjects.map((s) => ({
                  id: s.id,
                  name: s.name,
                  nameAr: s.nameAr,
                  code: s.code,
                  color: s.color,
                })),
              }
            : item,
        ),
      );
      setEditingTeacher(null);
      return;
    }

    try {
      await updateMutation.mutateAsync({ id: editingTeacher.id, input: values });
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  const items = isPreviewMode
    ? previewTeachers.slice(offset, offset + PAGE_LIMIT)
    : (teachersQuery.data?.items ?? []);
  const total = isPreviewMode ? previewTeachers.length : (teachersQuery.data?.total ?? 0);
  const fromCount = total === 0 ? 0 : offset + 1;
  const toCount = Math.min(offset + PAGE_LIMIT, total);
  const watchedCreateSubjects = createForm.watch('subjectIds') ?? [];
  const watchedEditSubjects = editForm.watch('subjectIds') ?? [];

  return (
    <Layout pageTitle={t('teachers.title')}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">{t('teachers.subtitle')}</p>
          {isAdmin && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('teachers.addTeacher')}</span>
            </button>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {!isPreviewMode && teachersQuery.isLoading ? (
            <div className="p-6 space-y-3 animate-pulse">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="h-11 rounded bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : !isPreviewMode && teachersQuery.isError ? (
            <div className="p-8 text-center space-y-3">
              <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
              <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
              <button
                type="button"
                onClick={() => void teachersQuery.refetch()}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.retry')}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('teachers.emptyTitle')}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('teachers.emptyDescription')}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('teachers.addTeacher')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-start border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <th className="px-4 py-3 text-start">{t('teachers.columns.name')}</th>
                    <th className="px-4 py-3 text-start">{t('teachers.columns.code')}</th>
                    <th className="px-4 py-3 text-start">{t('teachers.columns.specialization')}</th>
                    <th className="px-4 py-3 text-start">{t('teachers.columns.subjects')}</th>
                    <th className="px-4 py-3 text-start">{t('teachers.columns.status')}</th>
                    {isAdmin && (
                      <th className="px-4 py-3 text-end">{t('teachers.columns.actions')}</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((teacher) => (
                    <tr
                      key={teacher.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {teacher.fullName}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {teacher.email}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {teacher.employeeCode}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {teacher.specialization ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        {teacher.subjects.length === 0 ? (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {t('teachers.noSubjectsAssigned')}
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700 dark:text-slate-200">
                            {teacher.subjects.map((subj, idx) => (
                              <span key={subj.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                {idx > 0 && (
                                  <span aria-hidden="true" className="text-slate-400">
                                    ·
                                  </span>
                                )}
                                <span
                                  className="h-2.5 w-2.5 rounded-xs shrink-0"
                                  style={{ backgroundColor: subj.color }}
                                  aria-hidden="true"
                                />
                                <span>{isArabic && subj.nameAr ? subj.nameAr : subj.name}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-xs font-medium">
                        <span
                          className={
                            teacher.isActive
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {teacher.isActive ? t('users.active') : t('users.inactive')}
                        </span>
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-3 text-end whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEditModal(teacher)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                            aria-label={t('common.edit')}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t('common.edit')}</span>
                          </button>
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

      {/* Create Teacher Modal */}
      {isCreateOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-teacher-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 my-8">
            <div className="flex items-center justify-between gap-4">
              <h2 id="create-teacher-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {t('teachers.addTeacher')}
              </h2>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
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

            <form onSubmit={handleCreateSubmit} className="space-y-3.5" noValidate>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="teacher-fullname"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.fullNameLabel')}
                  </label>
                  <input
                    id="teacher-fullname"
                    type="text"
                    placeholder={t('auth.fullNamePlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('fullName')}
                  />
                  {createForm.formState.errors.fullName && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {createForm.formState.errors.fullName.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="teacher-code"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('teachers.employeeCodeLabel')}
                  </label>
                  <input
                    id="teacher-code"
                    type="text"
                    placeholder={t('teachers.employeeCodePlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('employeeCode')}
                  />
                  {createForm.formState.errors.employeeCode && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {createForm.formState.errors.employeeCode.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="teacher-username"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.usernameLabel')}
                  </label>
                  <input
                    id="teacher-username"
                    type="text"
                    placeholder={t('auth.usernamePlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('username')}
                  />
                  {createForm.formState.errors.username && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {createForm.formState.errors.username.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="teacher-email"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.emailLabel')}
                  </label>
                  <input
                    id="teacher-email"
                    type="email"
                    placeholder={t('auth.emailPlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('email')}
                  />
                  {createForm.formState.errors.email && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {createForm.formState.errors.email.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="teacher-password"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.passwordLabel')}
                  </label>
                  <input
                    id="teacher-password"
                    type="password"
                    placeholder={t('auth.passwordPlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('password')}
                  />
                  {createForm.formState.errors.password && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {createForm.formState.errors.password.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="teacher-lang"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('users.langLabel')}
                  </label>
                  <select
                    id="teacher-lang"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('preferredLang')}
                  >
                    <option value="en">English</option>
                    <option value="ar">العربية</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="teacher-spec"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('teachers.specializationLabel')}
                  </label>
                  <input
                    id="teacher-spec"
                    type="text"
                    placeholder={t('teachers.specializationPlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('specialization')}
                  />
                </div>

                <div>
                  <label
                    htmlFor="teacher-phone"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('teachers.phoneLabel')}
                  </label>
                  <input
                    id="teacher-phone"
                    type="text"
                    placeholder={t('teachers.phonePlaceholder')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...createForm.register('phone')}
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                  {t('teachers.subjectsLabel')}
                </span>
                {availableSubjects.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('teachers.noSubjectsDefined')}
                  </p>
                ) : (
                  <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    {availableSubjects.map((subject) => (
                      <label
                        key={subject.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer py-1 px-1.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <input
                          type="checkbox"
                          checked={watchedCreateSubjects.includes(subject.id)}
                          onChange={() => toggleCreateSubject(subject.id)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                        />
                        <span
                          className="h-2.5 w-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: subject.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {isArabic && subject.nameAr ? subject.nameAr : subject.name}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && createMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && createMutation.isPending
                    ? t('common.saving')
                    : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Teacher Modal */}
      {editingTeacher && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-teacher-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 my-8">
            <div className="flex items-center justify-between gap-4">
              <h2 id="edit-teacher-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {t('teachers.editTeacher')}
              </h2>
              <button
                type="button"
                onClick={() => setEditingTeacher(null)}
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

            <form onSubmit={handleEditSubmit} className="space-y-3.5" noValidate>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-teacher-fullname"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.fullNameLabel')}
                  </label>
                  <input
                    id="edit-teacher-fullname"
                    type="text"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...editForm.register('fullName')}
                  />
                  {editForm.formState.errors.fullName && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {editForm.formState.errors.fullName.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="edit-teacher-code"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('teachers.employeeCodeLabel')}
                  </label>
                  <input
                    id="edit-teacher-code"
                    type="text"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...editForm.register('employeeCode')}
                  />
                  {editForm.formState.errors.employeeCode && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {editForm.formState.errors.employeeCode.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-teacher-spec"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('teachers.specializationLabel')}
                  </label>
                  <input
                    id="edit-teacher-spec"
                    type="text"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...editForm.register('specialization')}
                  />
                </div>

                <div>
                  <label
                    htmlFor="edit-teacher-phone"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('teachers.phoneLabel')}
                  </label>
                  <input
                    id="edit-teacher-phone"
                    type="text"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...editForm.register('phone')}
                  />
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                  {t('teachers.subjectsLabel')}
                </span>
                {availableSubjects.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('teachers.noSubjectsDefined')}
                  </p>
                ) : (
                  <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2 border border-slate-200 dark:border-slate-800 rounded-lg p-2.5">
                    {availableSubjects.map((subject) => (
                      <label
                        key={subject.id}
                        className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer py-1 px-1.5 rounded hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <input
                          type="checkbox"
                          checked={watchedEditSubjects.includes(subject.id)}
                          onChange={() => toggleEditSubject(subject.id)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                        />
                        <span
                          className="h-2.5 w-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: subject.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {isArabic && subject.nameAr ? subject.nameAr : subject.name}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setEditingTeacher(null)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && updateMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && updateMutation.isPending ? t('common.saving') : t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
}
