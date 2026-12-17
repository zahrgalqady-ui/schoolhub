import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Pencil, Plus, RefreshCw, Trash2, UsersRound, WifiOff, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  createGroupSchema,
  type AcademicYearDto,
  type CreateGroupInput,
  type GroupDto,
  type GroupStudentDto,
  type PaginatedResponse,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useSync } from '../contexts/SyncContext.tsx';
import { groupRepo } from '../core/repositories/repositories.ts';
import { ApiError, apiRequest } from '../lib/api.ts';

const PAGE_LIMIT = 12;

type GroupFormValues = z.input<typeof createGroupSchema>;

const INITIAL_PREVIEW_GROUPS: GroupDto[] = [
  {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'Grade 10 - Section A',
    gradeLevel: 'Grade 10',
    academicYearId: '30000000-0000-4000-8000-000000000001',
    academicYear: '2026-2027',
    studentCount: 2,
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '20000000-0000-4000-8000-000000000002',
    name: 'Grade 10 - Section B',
    gradeLevel: 'Grade 10',
    academicYearId: '30000000-0000-4000-8000-000000000001',
    academicYear: '2026-2027',
    studentCount: 1,
    createdAt: '2026-09-01T08:15:00.000Z',
    updatedAt: '2026-09-01T08:15:00.000Z',
  },
];

const INITIAL_PREVIEW_STUDENTS: GroupStudentDto[] = [
  {
    id: '40000000-0000-4000-8000-000000000001',
    userId: '10000000-0000-4000-8000-000000000004',
    groupId: '20000000-0000-4000-8000-000000000001',
    groupName: 'Grade 10 - Section A',
    studentCode: 'STD-1001',
    dateOfBirth: '2010-04-12',
    fullName: 'Nour Al-Ali',
    username: 's.nour',
    email: 'nour@schoolhub.local',
    isActive: true,
  },
  {
    id: '40000000-0000-4000-8000-000000000002',
    userId: '10000000-0000-4000-8000-000000000006',
    groupId: '20000000-0000-4000-8000-000000000001',
    groupName: 'Grade 10 - Section A',
    studentCode: 'STD-1002',
    dateOfBirth: '2010-06-21',
    fullName: 'Omar Al-Harbi',
    username: 's.omar',
    email: 'omar@schoolhub.local',
    isActive: true,
  },
  {
    id: '40000000-0000-4000-8000-000000000003',
    userId: '10000000-0000-4000-8000-000000000007',
    groupId: '20000000-0000-4000-8000-000000000002',
    groupName: 'Grade 10 - Section B',
    studentCode: 'STD-1003',
    dateOfBirth: '2010-08-03',
    fullName: 'Yara Mansour',
    username: 's.yara',
    email: 'yara@schoolhub.local',
    isActive: true,
  },
];

export function GroupsPage() {
  const { t } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const sync = useSync();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';
  const useOfflineSync = sync.enabled && !isPreviewMode && Boolean(user?.id);

  const [offset, setOffset] = useState(0);
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [editingGroup, setEditingGroup] = useState<GroupDto | null>(null);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [rosterGroup, setRosterGroup] = useState<GroupDto | null>(null);
  const [groupPendingDelete, setGroupPendingDelete] = useState<GroupDto | null>(null);
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [previewGroups, setPreviewGroups] = useState<GroupDto[]>(INITIAL_PREVIEW_GROUPS);
  const [previewStudents, setPreviewStudents] =
    useState<GroupStudentDto[]>(INITIAL_PREVIEW_STUDENTS);

  const yearsQuery = useQuery<PaginatedResponse<AcademicYearDto>>({
    queryKey: ['academic-years', 'lookup'],
    enabled: !isPreviewMode,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<AcademicYearDto>>('/api/academic-years?limit=50&offset=0'),
  });

  const groupsQuery = useQuery<PaginatedResponse<GroupDto>>({
    queryKey: ['groups', { yearFilter, limit: PAGE_LIMIT, offset }],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: () => {
      const params = new URLSearchParams({
        limit: String(PAGE_LIMIT),
        offset: String(offset),
      });
      if (yearFilter !== 'all') {
        params.set('academicYear', yearFilter);
      }
      return apiRequest<PaginatedResponse<GroupDto>>(`/api/groups?${params.toString()}`);
    },
  });

  const allStudentsQuery = useQuery<PaginatedResponse<GroupStudentDto>>({
    queryKey: ['students', 'directory'],
    enabled: !isPreviewMode && rosterGroup !== null,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<GroupStudentDto>>('/api/students?limit=100&offset=0'),
  });

  const form = useForm<GroupFormValues, unknown, CreateGroupInput>({
    resolver: zodResolver(createGroupSchema),
    defaultValues: {
      name: '',
      gradeLevel: '',
      academicYear: '2026-2027',
      academicYearId: null,
    },
  });

  const saveGroupMutation = useMutation({
    mutationFn: (input: CreateGroupInput) => {
      if (editingGroup) {
        return apiRequest<{ group: GroupDto }>(`/api/groups/${editingGroup.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ group: GroupDto }>('/api/groups', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
      setIsGroupModalOpen(false);
      setEditingGroup(null);
      setFormError(null);
      form.reset();
    },
  });

  const deleteGroupMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setActionError(null);
      setGroupPendingDelete(null);
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
    },
    onError: (error) => {
      setGroupPendingDelete(null);
      setActionError(error instanceof ApiError ? error.message : t('common.error'));
    },
  });

  const saveRosterMutation = useMutation({
    mutationFn: ({ groupId, studentIds }: { groupId: string; studentIds: string[] }) =>
      apiRequest<{ ok: boolean }>(`/api/groups/${groupId}/students`, {
        method: 'PUT',
        body: { studentIds },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['groups'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
      setRosterGroup(null);
      setFormError(null);
    },
  });

  const openCreateModal = () => {
    setEditingGroup(null);
    setFormError(null);
    const currentYear = yearsQuery.data?.items.find((y) => y.isCurrent);
    form.reset({
      name: '',
      gradeLevel: '',
      academicYear: currentYear?.name ?? '2026-2027',
      academicYearId: currentYear?.id ?? null,
    });
    setIsGroupModalOpen(true);
  };

  const openEditModal = (group: GroupDto) => {
    setEditingGroup(group);
    setFormError(null);
    form.reset({
      name: group.name,
      gradeLevel: group.gradeLevel,
      academicYear: group.academicYear,
      academicYearId: group.academicYearId,
    });
    setIsGroupModalOpen(true);
  };

  const openRosterModal = async (group: GroupDto) => {
    setFormError(null);
    setRosterGroup(group);
    if (isPreviewMode) {
      setSelectedStudentIds(
        previewStudents.filter((s) => s.groupId === group.id).map((s) => s.id),
      );
      return;
    }
    try {
      const res = await apiRequest<{ items: GroupStudentDto[] }>(`/api/groups/${group.id}/students`);
      setSelectedStudentIds(res.items.map((s) => s.id));
    } catch {
      setSelectedStudentIds([]);
    }
  };

  const handleGroupSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const duplicate = previewGroups.some(
        (g) =>
          g.id !== editingGroup?.id &&
          g.name.toLowerCase() === values.name.toLowerCase() &&
          g.academicYear === values.academicYear,
      );
      if (duplicate) {
        setFormError('A group with this name already exists in this academic year');
        return;
      }
      if (editingGroup) {
        setPreviewGroups((prev) =>
          prev.map((g) =>
            g.id === editingGroup.id
              ? {
                  ...g,
                  name: values.name,
                  gradeLevel: values.gradeLevel,
                  academicYear: values.academicYear,
                  updatedAt: new Date().toISOString(),
                }
              : g,
          ),
        );
      } else {
        const now = new Date().toISOString();
        setPreviewGroups((prev) => [
          {
            id: crypto.randomUUID(),
            name: values.name,
            gradeLevel: values.gradeLevel,
            academicYearId: values.academicYearId ?? null,
            academicYear: values.academicYear,
            studentCount: 0,
            createdAt: now,
            updatedAt: now,
          },
          ...prev,
        ]);
      }
      setIsGroupModalOpen(false);
      setEditingGroup(null);
      return;
    }

    if (useOfflineSync && user) {
      try {
        const now = new Date().toISOString();
        const existingLocal = editingGroup ? await groupRepo.findById(editingGroup.id, user.id) : null;
        await groupRepo.save(
          {
            id: editingGroup?.id ?? crypto.randomUUID(),
            name: values.name,
            grade_level: values.gradeLevel,
            academic_year_id: values.academicYearId ?? existingLocal?.academic_year_id ?? '',
            academic_year: values.academicYear,
            created_at: existingLocal?.created_at ?? editingGroup?.createdAt ?? now,
            updated_at: now,
            deleted_at: null,
            device_id: existingLocal?.device_id ?? 'browser-web-client',
          },
          user.id,
        );
        void queryClient.invalidateQueries({ queryKey: ['groups'] });
        await sync.refreshStats();
        if (sync.isOnline) {
          void sync.triggerSync();
        }
        setIsGroupModalOpen(false);
        setEditingGroup(null);
        setFormError(null);
        form.reset();
      } catch (error) {
        setFormError(error instanceof Error ? error.message : t('common.error'));
      }
      return;
    }

    try {
      await saveGroupMutation.mutateAsync(values);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  const handleSaveRoster = async () => {
    if (!rosterGroup) {
      return;
    }
    setFormError(null);
    if (isPreviewMode) {
      const selectedSet = new Set(selectedStudentIds);
      const nextStudents = previewStudents.map((s) => {
        if (selectedSet.has(s.id)) {
          return { ...s, groupId: rosterGroup.id, groupName: rosterGroup.name };
        }
        if (s.groupId === rosterGroup.id) {
          return { ...s, groupId: null, groupName: null };
        }
        return s;
      });
      setPreviewStudents(nextStudents);
      setPreviewGroups((prev) =>
        prev.map((g) => ({
          ...g,
          studentCount: nextStudents.filter((s) => s.groupId === g.id).length,
        })),
      );
      setRosterGroup(null);
      return;
    }

    try {
      await saveRosterMutation.mutateAsync({
        groupId: rosterGroup.id,
        studentIds: selectedStudentIds,
      });
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  };

  const handleConfirmDeleteGroup = () => {
    if (!groupPendingDelete) {
      return;
    }
    const targetId = groupPendingDelete.id;
    if (isPreviewMode) {
      setPreviewStudents((prev) => prev.filter((s) => s.groupId !== targetId));
      setPreviewGroups((prev) => prev.filter((g) => g.id !== targetId));
      setGroupPendingDelete(null);
      return;
    }
    if (useOfflineSync && user) {
      void (async () => {
        try {
          await groupRepo.remove(targetId, user.id);
          setActionError(null);
          setGroupPendingDelete(null);
          void queryClient.invalidateQueries({ queryKey: ['groups'] });
          void queryClient.invalidateQueries({ queryKey: ['students'] });
          await sync.refreshStats();
          if (sync.isOnline) {
            void sync.triggerSync();
          }
        } catch (error) {
          setGroupPendingDelete(null);
          setActionError(error instanceof Error ? error.message : t('common.error'));
        }
      })();
      return;
    }
    void deleteGroupMutation.mutate(targetId);
  };

  const toggleStudentSelection = (studentId: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  };

  const selectedStudentIdSet = useMemo(() => new Set(selectedStudentIds), [selectedStudentIds]);

  const availableYears = useMemo(
    () =>
      isPreviewMode
        ? Array.from(new Set(previewGroups.map((g) => g.academicYear)))
        : Array.from(
            new Set([
              ...(yearsQuery.data?.items.map((y) => y.name) ?? []),
              ...(groupsQuery.data?.items.map((g) => g.academicYear) ?? []),
            ]),
          ),
    [groupsQuery.data?.items, isPreviewMode, previewGroups, yearsQuery.data?.items],
  );

  const filteredPreview = useMemo(
    () =>
      yearFilter === 'all'
        ? previewGroups
        : previewGroups.filter((g) => g.academicYear === yearFilter),
    [previewGroups, yearFilter],
  );

  const items = isPreviewMode
    ? filteredPreview.slice(offset, offset + PAGE_LIMIT)
    : (groupsQuery.data?.items ?? []);
  const total = isPreviewMode ? filteredPreview.length : (groupsQuery.data?.total ?? 0);
  const fromCount = total === 0 ? 0 : offset + 1;
  const toCount = Math.min(offset + PAGE_LIMIT, total);
  const rosterStudents = isPreviewMode ? previewStudents : (allStudentsQuery.data?.items ?? []);

  return (
    <Layout pageTitle={t('groups.title')}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">{t('groups.subtitle')}</p>
          {isAdmin && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('groups.addGroup')}</span>
            </button>
          )}
        </div>

        {sync.enabled && !isPreviewMode && (
          <div className="space-y-2">
            {(sync.schemaNotMigrated ||
              !sync.isOnline ||
              sync.isSyncing ||
              sync.pendingCount > 0 ||
              sync.failedCount > 0 ||
              sync.conflictCount > 0 ||
              sync.lastError) && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 px-4 py-2.5 text-xs text-slate-700 dark:text-slate-200"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {!sync.isOnline && <WifiOff className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />}
                  {sync.isSyncing && <RefreshCw className="h-3.5 w-3.5 animate-spin text-blue-600 dark:text-blue-400" aria-hidden="true" />}
                  {!sync.isOnline && <span className="font-medium">Offline mode — changes queued locally</span>}
                  {sync.schemaNotMigrated && (
                    <span className="font-medium text-amber-700 dark:text-amber-300">
                      Server sync schema not migrated yet (503). Pending changes are preserved safely.
                    </span>
                  )}
                  {sync.isOnline && !sync.schemaNotMigrated && sync.isSyncing && <span>Syncing…</span>}
                  {sync.pendingCount > 0 && (
                    <span className="tabular-nums text-slate-600 dark:text-slate-300">
                      {sync.pendingCount} pending
                    </span>
                  )}
                  {sync.failedCount > 0 && (
                    <span className="tabular-nums font-medium text-red-700 dark:text-red-300">
                      {sync.failedCount} failed
                    </span>
                  )}
                  {sync.conflictCount > 0 && (
                    <span className="tabular-nums font-medium text-amber-700 dark:text-amber-300">
                      {sync.conflictCount} conflicts
                    </span>
                  )}
                  {sync.lastError && !sync.schemaNotMigrated && (
                    <span className="text-red-700 dark:text-red-300">{sync.lastError}</span>
                  )}
                </div>
                {sync.isOnline && (
                  <button
                    type="button"
                    disabled={sync.isSyncing}
                    onClick={() => void sync.triggerSync()}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>Sync now</span>
                  </button>
                )}
              </div>
            )}

            {sync.unresolvedConflicts.map((conflict) => (
              <div
                key={conflict.id}
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-2.5 text-xs text-amber-900 dark:text-amber-200"
              >
                <span>
                  Sync conflict on {conflict.entity_type} <span className="font-mono">{conflict.entity_id.slice(0, 8)}</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void sync.resolveConflictKeepRemote(conflict.id)}
                    className="rounded-md border border-amber-300 dark:border-amber-800 px-2.5 py-1 font-medium hover:bg-amber-100 dark:hover:bg-amber-900/50"
                  >
                    Keep Remote
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void sync.resolveConflictKeepLocal(conflict.id).catch((err) => {
                        setActionError(err instanceof Error ? err.message : t('common.error'));
                      });
                    }}
                    className="rounded-md bg-amber-600 hover:bg-amber-700 text-white px-2.5 py-1 font-medium"
                  >
                    Keep Local
                  </button>
                </div>
              </div>
            ))}

            {sync.failedOperations.map((op) => (
              <div
                key={op.operation_id}
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-4 py-2.5 text-xs text-red-900 dark:text-red-200"
              >
                <span>
                  Failed {op.operation_type} on {op.entity_type} <span className="font-mono">{op.entity_id.slice(0, 8)}</span>
                  {op.error_message ? `: ${op.error_message}` : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void sync.retryFailed(op.operation_id)}
                    className="rounded-md border border-red-300 dark:border-red-800 px-2.5 py-1 font-medium hover:bg-red-100 dark:hover:bg-red-900/50"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => void sync.discardFailed(op.operation_id)}
                    className="rounded-md bg-red-600 hover:bg-red-700 text-white px-2.5 py-1 font-medium"
                  >
                    Discard
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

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

        {/* Academic Year Filter */}
        {availableYears.length > 0 && (
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                setYearFilter('all');
                setOffset(0);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                yearFilter === 'all'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {t('groups.filterAllYears')}
            </button>
            {availableYears.map((yr) => (
              <button
                key={yr}
                type="button"
                onClick={() => {
                  setYearFilter(yr);
                  setOffset(0);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  yearFilter === yr
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                {yr}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {!isPreviewMode && groupsQuery.isLoading ? (
            <div className="p-6 space-y-3 animate-pulse">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="h-11 rounded bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : !isPreviewMode && groupsQuery.isError ? (
            <div className="p-8 text-center space-y-3">
              <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
              <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
              <button
                type="button"
                onClick={() => void groupsQuery.refetch()}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.retry')}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('groups.emptyTitle')}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('groups.emptyDescription')}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('groups.addGroup')}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-start border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <th className="px-4 py-3 text-start">{t('groups.columns.name')}</th>
                    <th className="px-4 py-3 text-start">{t('groups.columns.gradeLevel')}</th>
                    <th className="px-4 py-3 text-start">{t('groups.columns.academicYear')}</th>
                    <th className="px-4 py-3 text-start">{t('groups.columns.students')}</th>
                    <th className="px-4 py-3 text-end">{t('groups.columns.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((group) => (
                    <tr
                      key={group.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {group.name}
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {group.gradeLevel}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {group.academicYear}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        {t('groups.studentsCount', { count: group.studentCount })}
                      </td>
                      <td className="px-4 py-3 text-end whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => void openRosterModal(group)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <UsersRound className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t('groups.manageStudents')}</span>
                          </button>
                          {isAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditModal(group)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                aria-label={t('common.edit')}
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setGroupPendingDelete(group)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                                aria-label={t('common.delete')}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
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

      {/* Add / Edit Group Modal */}
      {isGroupModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="group-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <h2 id="group-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingGroup ? t('groups.editGroup') : t('groups.addGroup')}
              </h2>
              <button
                type="button"
                onClick={() => setIsGroupModalOpen(false)}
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

            <form onSubmit={handleGroupSubmit} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="group-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('groups.nameLabel')}
                </label>
                <input
                  id="group-name"
                  type="text"
                  placeholder={t('groups.namePlaceholder')}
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
                  htmlFor="group-grade"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('groups.gradeLevelLabel')}
                </label>
                <input
                  id="group-grade"
                  type="text"
                  placeholder={t('groups.gradeLevelPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('gradeLevel')}
                />
                {form.formState.errors.gradeLevel && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.gradeLevel.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="group-year"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('groups.academicYearLabel')}
                </label>
                <input
                  id="group-year"
                  type="text"
                  placeholder={t('groups.academicYearPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('academicYear')}
                />
                {form.formState.errors.academicYear && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.academicYear.message}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsGroupModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && saveGroupMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && saveGroupMutation.isPending
                    ? t('common.saving')
                    : editingGroup
                      ? t('common.save')
                      : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage Group Student Roster Modal */}
      {rosterGroup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="roster-modal-title"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 id="roster-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {t('groups.rosterTitle', { name: rosterGroup.name })}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {t('groups.rosterHint')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRosterGroup(null)}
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

            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {!isPreviewMode && allStudentsQuery.isLoading ? (
                <div className="p-4 text-xs text-slate-500">{t('common.loading')}</div>
              ) : rosterStudents.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
                  {t('groups.noStudentsAvailable')}
                </div>
              ) : (
                rosterStudents.map((student) => {
                  const checked = selectedStudentIdSet.has(student.id);
                  return (
                    <label
                      key={student.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          disabled={!isAdmin}
                          checked={checked}
                          onChange={() => toggleStudentSelection(student.id)}
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {student.fullName}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            <span className="font-mono">{student.studentCode}</span>
                            <span aria-hidden="true" className="mx-1.5">
                              ·
                            </span>
                            <span>
                              {student.groupId === rosterGroup.id
                                ? t('groups.assignedHere')
                                : student.groupName
                                  ? t('groups.assignedElsewhere', { group: student.groupName })
                                  : t('groups.unassigned')}
                            </span>
                          </p>
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRosterGroup(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              {isAdmin && (
                <button
                  type="button"
                  disabled={!isPreviewMode && saveRosterMutation.isPending}
                  onClick={() => void handleSaveRoster()}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && saveRosterMutation.isPending
                    ? t('common.saving')
                    : t('groups.saveRoster')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Recoverable Group Soft-Archive Confirmation Modal */}
      {groupPendingDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-group-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-amber-200 dark:border-amber-900/60 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <h2
                  id="delete-group-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  Archive group &ldquo;{groupPendingDelete.name}&rdquo;?
                </h2>
              </div>
              <button
                type="button"
                disabled={!isPreviewMode && deleteGroupMutation.isPending}
                onClick={() => setGroupPendingDelete(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label={t('common.cancel')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              This group will be soft-archived (not permanently deleted) and can be restored later by an administrator on the server.{' '}
              {groupPendingDelete.studentCount > 0
                ? `${groupPendingDelete.studentCount} linked student record(s) remain preserved.`
                : ''}
            </p>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={!isPreviewMode && deleteGroupMutation.isPending}
                onClick={() => setGroupPendingDelete(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!isPreviewMode && deleteGroupMutation.isPending}
                onClick={handleConfirmDeleteGroup}
                className="rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
              >
                {!isPreviewMode && deleteGroupMutation.isPending ? 'Archiving…' : 'Archive group'}
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
