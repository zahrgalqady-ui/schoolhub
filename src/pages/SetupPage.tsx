import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  createAcademicYearSchema,
  createPeriodSchema,
  createRoomSchema,
  DEFAULT_WEEK_DAYS,
  WEEK_DAYS,
  type AcademicYearDto,
  type CreateAcademicYearInput,
  type CreatePeriodInput,
  type CreateRoomInput,
  type PaginatedResponse,
  type PeriodDto,
  type RoomDto,
  type WeekDay,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

type SetupTab = 'rooms' | 'periods' | 'academicYears';

type RoomFormValues = z.input<typeof createRoomSchema>;
type PeriodFormValues = z.input<typeof createPeriodSchema>;
type AcademicYearFormValues = z.input<typeof createAcademicYearSchema>;

const INITIAL_PREVIEW_ROOMS: RoomDto[] = [
  {
    id: '70000000-0000-4000-8000-000000000001',
    name: 'Room 101',
    building: 'Main Wing',
    capacity: 30,
    createdAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '70000000-0000-4000-8000-000000000002',
    name: 'Physics Lab 204',
    building: 'Science Wing',
    capacity: 24,
    createdAt: '2026-09-01T08:05:00.000Z',
  },
];

const INITIAL_PREVIEW_PERIODS: PeriodDto[] = [
  {
    id: '80000000-0000-4000-8000-000000000001',
    orderIndex: 1,
    label: 'Period 1',
    labelAr: 'الحصة الأولى',
    startTime: '08:00',
    endTime: '08:45',
    isBreak: false,
    createdAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '80000000-0000-4000-8000-000000000002',
    orderIndex: 2,
    label: 'Period 2',
    labelAr: 'الحصة الثانية',
    startTime: '08:50',
    endTime: '09:35',
    isBreak: false,
    createdAt: '2026-09-01T08:05:00.000Z',
  },
  {
    id: '80000000-0000-4000-8000-000000000003',
    orderIndex: 3,
    label: 'Morning Break',
    labelAr: 'الفسحة الصباحية',
    startTime: '09:35',
    endTime: '09:55',
    isBreak: true,
    createdAt: '2026-09-01T08:10:00.000Z',
  },
];

const INITIAL_PREVIEW_YEARS: AcademicYearDto[] = [
  {
    id: '30000000-0000-4000-8000-000000000001',
    name: '2026-2027',
    startDate: '2026-09-01',
    endDate: '2027-06-15',
    isCurrent: true,
    weekDays: [...DEFAULT_WEEK_DAYS],
    createdAt: '2026-09-01T08:00:00.000Z',
  },
];

export function SetupPage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';
  const isArabic = i18n.language === 'ar';

  const [activeTab, setActiveTab] = useState<SetupTab>('rooms');
  const [actionError, setActionError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Preview state
  const [previewRooms, setPreviewRooms] = useState<RoomDto[]>(INITIAL_PREVIEW_ROOMS);
  const [previewPeriods, setPreviewPeriods] = useState<PeriodDto[]>(INITIAL_PREVIEW_PERIODS);
  const [previewYears, setPreviewYears] = useState<AcademicYearDto[]>(INITIAL_PREVIEW_YEARS);

  // Room modal state
  const [isRoomModalOpen, setIsRoomModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<RoomDto | null>(null);

  // Period modal state
  const [isPeriodModalOpen, setIsPeriodModalOpen] = useState(false);
  const [editingPeriod, setEditingPeriod] = useState<PeriodDto | null>(null);

  // Academic Year modal state
  const [isYearModalOpen, setIsYearModalOpen] = useState(false);
  const [editingYear, setEditingYear] = useState<AcademicYearDto | null>(null);

  // Queries
  const roomsQuery = useQuery<PaginatedResponse<RoomDto>>({
    queryKey: ['rooms'],
    enabled: !isPreviewMode,
    queryFn: () => apiRequest<PaginatedResponse<RoomDto>>('/api/rooms?limit=100&offset=0'),
  });

  const periodsQuery = useQuery<PaginatedResponse<PeriodDto>>({
    queryKey: ['periods'],
    enabled: !isPreviewMode,
    queryFn: () => apiRequest<PaginatedResponse<PeriodDto>>('/api/periods?limit=100&offset=0'),
  });

  const yearsQuery = useQuery<PaginatedResponse<AcademicYearDto>>({
    queryKey: ['academic-years'],
    enabled: !isPreviewMode,
    queryFn: () =>
      apiRequest<PaginatedResponse<AcademicYearDto>>('/api/academic-years?limit=100&offset=0'),
  });

  // Forms
  const roomForm = useForm<RoomFormValues, unknown, CreateRoomInput>({
    resolver: zodResolver(createRoomSchema),
    defaultValues: { name: '', building: '', capacity: 30 },
  });

  const periodForm = useForm<PeriodFormValues, unknown, CreatePeriodInput>({
    resolver: zodResolver(createPeriodSchema),
    defaultValues: {
      orderIndex: 1,
      label: '',
      labelAr: '',
      startTime: '08:00',
      endTime: '08:45',
      isBreak: false,
    },
  });

  const yearForm = useForm<AcademicYearFormValues, unknown, CreateAcademicYearInput>({
    resolver: zodResolver(createAcademicYearSchema),
    defaultValues: {
      name: '',
      startDate: '2026-09-01',
      endDate: '2027-06-15',
      isCurrent: false,
      weekDays: [...DEFAULT_WEEK_DAYS],
    },
  });

  // Mutations - Rooms
  const saveRoomMutation = useMutation({
    mutationFn: (input: CreateRoomInput) => {
      if (editingRoom) {
        return apiRequest<{ room: RoomDto }>(`/api/rooms/${editingRoom.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ room: RoomDto }>('/api/rooms', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['rooms'] });
      setIsRoomModalOpen(false);
      setEditingRoom(null);
      setFormError(null);
    },
  });

  const deleteRoomMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/rooms/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['rooms'] });
    },
    onError: (error) => {
      setActionError(error instanceof ApiError ? error.message : t('common.error'));
    },
  });

  // Mutations - Periods
  const savePeriodMutation = useMutation({
    mutationFn: (input: CreatePeriodInput) => {
      if (editingPeriod) {
        return apiRequest<{ period: PeriodDto }>(`/api/periods/${editingPeriod.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ period: PeriodDto }>('/api/periods', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['periods'] });
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
      void queryClient.invalidateQueries({ queryKey: ['lessons'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setIsPeriodModalOpen(false);
      setEditingPeriod(null);
      setFormError(null);
    },
  });

  const deletePeriodMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/periods/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['periods'] });
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
      void queryClient.invalidateQueries({ queryKey: ['lessons'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (error) => {
      setActionError(error instanceof ApiError ? error.message : t('common.error'));
    },
  });

  // Mutations - Academic Years
  const saveYearMutation = useMutation({
    mutationFn: (input: CreateAcademicYearInput) => {
      if (editingYear) {
        return apiRequest<{ academicYear: AcademicYearDto }>(`/api/academic-years/${editingYear.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ academicYear: AcademicYearDto }>('/api/academic-years', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['academic-years'] });
      setIsYearModalOpen(false);
      setEditingYear(null);
      setFormError(null);
    },
  });

  const setCurrentYearMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ academicYear: AcademicYearDto }>(`/api/academic-years/${id}`, {
        method: 'PATCH',
        body: { isCurrent: true },
      }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['academic-years'] });
    },
    onError: (error) => {
      setActionError(error instanceof ApiError ? error.message : t('common.error'));
    },
  });

  const deleteYearMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/academic-years/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['academic-years'] });
    },
    onError: (error) => {
      setActionError(error instanceof ApiError ? error.message : t('common.error'));
    },
  });

  // Handlers - Rooms
  const openCreateRoom = () => {
    setEditingRoom(null);
    setFormError(null);
    roomForm.reset({ name: '', building: '', capacity: 30 });
    setIsRoomModalOpen(true);
  };

  const openEditRoom = (room: RoomDto) => {
    setEditingRoom(room);
    setFormError(null);
    roomForm.reset({
      name: room.name,
      building: room.building ?? '',
      capacity: room.capacity,
    });
    setIsRoomModalOpen(true);
  };

  const handleRoomSubmit = roomForm.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const duplicate = previewRooms.some(
        (r) => r.id !== editingRoom?.id && r.name.toLowerCase() === values.name.toLowerCase(),
      );
      if (duplicate) {
        setFormError('Room name already exists');
        return;
      }
      if (editingRoom) {
        setPreviewRooms((prev) =>
          prev.map((r) =>
            r.id === editingRoom.id
              ? {
                  ...r,
                  name: values.name,
                  building: values.building || null,
                  capacity: values.capacity,
                }
              : r,
          ),
        );
      } else {
        setPreviewRooms((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            name: values.name,
            building: values.building || null,
            capacity: values.capacity,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      setIsRoomModalOpen(false);
      setEditingRoom(null);
      return;
    }

    try {
      await saveRoomMutation.mutateAsync(values);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  // Handlers - Periods
  const periodItems = isPreviewMode
    ? [...previewPeriods].sort((a, b) => a.orderIndex - b.orderIndex)
    : (periodsQuery.data?.items ?? []);

  const openCreatePeriod = () => {
    setEditingPeriod(null);
    setFormError(null);
    const nextOrder =
      periodItems.length > 0 ? Math.max(...periodItems.map((p) => p.orderIndex)) + 1 : 1;
    periodForm.reset({
      orderIndex: nextOrder,
      label: '',
      labelAr: '',
      startTime: '08:00',
      endTime: '08:45',
      isBreak: false,
    });
    setIsPeriodModalOpen(true);
  };

  const openEditPeriod = (period: PeriodDto) => {
    setEditingPeriod(period);
    setFormError(null);
    periodForm.reset({
      orderIndex: period.orderIndex,
      label: period.label,
      labelAr: period.labelAr ?? '',
      startTime: period.startTime,
      endTime: period.endTime,
      isBreak: period.isBreak,
    });
    setIsPeriodModalOpen(true);
  };

  const handlePeriodSubmit = periodForm.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const duplicate = previewPeriods.some(
        (p) => p.id !== editingPeriod?.id && p.orderIndex === values.orderIndex,
      );
      if (duplicate) {
        setFormError('A period with this order number already exists');
        return;
      }
      if (editingPeriod) {
        setPreviewPeriods((prev) =>
          prev.map((p) =>
            p.id === editingPeriod.id
              ? {
                  ...p,
                  orderIndex: values.orderIndex,
                  label: values.label,
                  labelAr: values.labelAr || null,
                  startTime: values.startTime,
                  endTime: values.endTime,
                  isBreak: values.isBreak,
                }
              : p,
          ),
        );
      } else {
        setPreviewPeriods((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            orderIndex: values.orderIndex,
            label: values.label,
            labelAr: values.labelAr || null,
            startTime: values.startTime,
            endTime: values.endTime,
            isBreak: values.isBreak,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      setIsPeriodModalOpen(false);
      setEditingPeriod(null);
      return;
    }

    try {
      await savePeriodMutation.mutateAsync(values);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  // Handlers - Academic Years
  const openCreateYear = () => {
    setEditingYear(null);
    setFormError(null);
    yearForm.reset({
      name: '',
      startDate: '2026-09-01',
      endDate: '2027-06-15',
      isCurrent: false,
      weekDays: [...DEFAULT_WEEK_DAYS],
    });
    setIsYearModalOpen(true);
  };

  const openEditYear = (year: AcademicYearDto) => {
    setEditingYear(year);
    setFormError(null);
    yearForm.reset({
      name: year.name,
      startDate: year.startDate,
      endDate: year.endDate,
      isCurrent: year.isCurrent,
      weekDays: year.weekDays,
    });
    setIsYearModalOpen(true);
  };

  const toggleWeekDay = (day: WeekDay) => {
    const current = yearForm.getValues('weekDays') ?? [];
    const next = current.includes(day)
      ? current.filter((d) => d !== day)
      : WEEK_DAYS.filter((d) => current.includes(d) || d === day);
    yearForm.setValue('weekDays', next, { shouldValidate: true });
  };

  const handleYearSubmit = yearForm.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const duplicate = previewYears.some(
        (y) => y.id !== editingYear?.id && y.name.toLowerCase() === values.name.toLowerCase(),
      );
      if (duplicate) {
        setFormError('An academic year with this name already exists');
        return;
      }
      if (editingYear) {
        setPreviewYears((prev) =>
          prev.map((y) => {
            if (y.id === editingYear.id) {
              return {
                ...y,
                name: values.name,
                startDate: values.startDate,
                endDate: values.endDate,
                isCurrent: values.isCurrent,
                weekDays: values.weekDays,
              };
            }
            return values.isCurrent ? { ...y, isCurrent: false } : y;
          }),
        );
      } else {
        setPreviewYears((prev) => [
          ...(values.isCurrent ? prev.map((y) => ({ ...y, isCurrent: false })) : prev),
          {
            id: crypto.randomUUID(),
            name: values.name,
            startDate: values.startDate,
            endDate: values.endDate,
            isCurrent: values.isCurrent,
            weekDays: values.weekDays,
            createdAt: new Date().toISOString(),
          },
        ]);
      }
      setIsYearModalOpen(false);
      setEditingYear(null);
      return;
    }

    try {
      await saveYearMutation.mutateAsync(values);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : t('common.error'));
    }
  });

  const roomItems = isPreviewMode ? previewRooms : (roomsQuery.data?.items ?? []);
  const yearItems = isPreviewMode ? previewYears : (yearsQuery.data?.items ?? []);
  const watchedWeekDays = yearForm.watch('weekDays') ?? [];

  const primaryActionHandler =
    activeTab === 'rooms'
      ? openCreateRoom
      : activeTab === 'periods'
        ? openCreatePeriod
        : openCreateYear;

  const primaryActionLabel =
    activeTab === 'rooms'
      ? t('setup.rooms.add')
      : activeTab === 'periods'
        ? t('setup.periods.add')
        : t('setup.academicYears.add');

  return (
    <Layout pageTitle={t('setup.title')}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">{t('setup.subtitle')}</p>
          {isAdmin && (
            <button
              type="button"
              onClick={primaryActionHandler}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{primaryActionLabel}</span>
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

        {/* Section Tabs */}
        <div
          role="tablist"
          aria-label={t('setup.title')}
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800"
        >
          {(['rooms', 'periods', 'academicYears'] as const).map((tabKey) => (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={activeTab === tabKey}
              onClick={() => {
                setActiveTab(tabKey);
                setActionError(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tabKey
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {t(`setup.tabs.${tabKey}`)}
            </button>
          ))}
        </div>

        {/* Rooms Tab */}
        {activeTab === 'rooms' && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {!isPreviewMode && roomsQuery.isLoading ? (
              <div className="p-6 space-y-3 animate-pulse">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div key={idx} className="h-11 rounded bg-slate-100 dark:bg-slate-800" />
                ))}
              </div>
            ) : !isPreviewMode && roomsQuery.isError ? (
              <div className="p-8 text-center space-y-3">
                <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
                <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
                <button
                  type="button"
                  onClick={() => void roomsQuery.refetch()}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.retry')}
                </button>
              </div>
            ) : roomItems.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('setup.rooms.emptyTitle')}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {t('setup.rooms.emptyDescription')}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={openCreateRoom}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('setup.rooms.add')}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <th className="px-4 py-3 text-start">{t('setup.rooms.nameLabel')}</th>
                      <th className="px-4 py-3 text-start">{t('setup.rooms.buildingLabel')}</th>
                      <th className="px-4 py-3 text-start">{t('setup.rooms.capacityLabel')}</th>
                      {isAdmin && <th className="px-4 py-3 text-end">{t('users.columns.actions')}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {roomItems.map((room) => (
                      <tr
                        key={room.id}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {room.name}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {room.building ?? '—'}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {t('setup.rooms.seats', { count: room.capacity })}
                        </td>
                        {isAdmin && (
                          <td className="px-4 py-3 text-end whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => openEditRoom(room)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                aria-label={t('common.edit')}
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (isPreviewMode) {
                                    setPreviewRooms((prev) => prev.filter((r) => r.id !== room.id));
                                  } else {
                                    void deleteRoomMutation.mutate(room.id);
                                  }
                                }}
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
          </div>
        )}

        {/* Bell Periods Tab */}
        {activeTab === 'periods' && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {!isPreviewMode && periodsQuery.isLoading ? (
              <div className="p-6 space-y-3 animate-pulse">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div key={idx} className="h-11 rounded bg-slate-100 dark:bg-slate-800" />
                ))}
              </div>
            ) : !isPreviewMode && periodsQuery.isError ? (
              <div className="p-8 text-center space-y-3">
                <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
                <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
                <button
                  type="button"
                  onClick={() => void periodsQuery.refetch()}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.retry')}
                </button>
              </div>
            ) : periodItems.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('setup.periods.emptyTitle')}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {t('setup.periods.emptyDescription')}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={openCreatePeriod}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('setup.periods.add')}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <th className="px-4 py-3 text-start">{t('setup.periods.orderLabel')}</th>
                      <th className="px-4 py-3 text-start">{t('setup.periods.labelEn')}</th>
                      <th className="px-4 py-3 text-start">{t('setup.periods.labelAr')}</th>
                      <th className="px-4 py-3 text-start">
                        {t('setup.periods.startTimeLabel')} – {t('setup.periods.endTimeLabel')}
                      </th>
                      <th className="px-4 py-3 text-start">{t('users.columns.status')}</th>
                      {isAdmin && <th className="px-4 py-3 text-end">{t('users.columns.actions')}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {periodItems.map((period) => (
                      <tr
                        key={period.id}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          #{period.orderIndex}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {period.label}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {period.labelAr ?? '—'}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {period.startTime} – {period.endTime}
                        </td>
                        <td className="px-4 py-3 text-xs font-medium whitespace-nowrap">
                          <span
                            className={
                              period.isBreak
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-blue-700 dark:text-blue-400'
                            }
                          >
                            {period.isBreak ? t('setup.periods.breakTag') : t('setup.periods.teachingTag')}
                          </span>
                        </td>
                        {isAdmin && (
                          <td className="px-4 py-3 text-end whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => openEditPeriod(period)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                aria-label={t('common.edit')}
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (isPreviewMode) {
                                    setPreviewPeriods((prev) => prev.filter((p) => p.id !== period.id));
                                  } else {
                                    void deletePeriodMutation.mutate(period.id);
                                  }
                                }}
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
          </div>
        )}

        {/* Academic Years Tab */}
        {activeTab === 'academicYears' && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            {!isPreviewMode && yearsQuery.isLoading ? (
              <div className="p-6 space-y-3 animate-pulse">
                {Array.from({ length: 3 }).map((_, idx) => (
                  <div key={idx} className="h-12 rounded bg-slate-100 dark:bg-slate-800" />
                ))}
              </div>
            ) : !isPreviewMode && yearsQuery.isError ? (
              <div className="p-8 text-center space-y-3">
                <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
                <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
                <button
                  type="button"
                  onClick={() => void yearsQuery.refetch()}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.retry')}
                </button>
              </div>
            ) : yearItems.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('setup.academicYears.emptyTitle')}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {t('setup.academicYears.emptyDescription')}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={openCreateYear}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('setup.academicYears.add')}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {yearItems.map((year) => (
                  <div
                    key={year.id}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 px-5 py-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          {year.name}
                        </h3>
                        {year.isCurrent && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                            <span aria-hidden="true">·</span>
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t('setup.academicYears.currentTag')}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        <span className="font-mono tabular-nums">
                          {year.startDate} – {year.endDate}
                        </span>
                        <span aria-hidden="true" className="mx-2">
                          ·
                        </span>
                        <span>
                          {year.weekDays.map((day) => t(`days.${day}`)).join(isArabic ? '، ' : ', ')}
                        </span>
                      </p>
                    </div>

                    {isAdmin && (
                      <div className="flex items-center gap-2 shrink-0">
                        {!year.isCurrent && (
                          <button
                            type="button"
                            onClick={() => {
                              if (isPreviewMode) {
                                setPreviewYears((prev) =>
                                  prev.map((y) => ({ ...y, isCurrent: y.id === year.id })),
                                );
                              } else {
                                void setCurrentYearMutation.mutate(year.id);
                              }
                            }}
                            className="rounded-md border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            {t('setup.academicYears.setCurrent')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditYear(year)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                          aria-label={t('common.edit')}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (isPreviewMode) {
                              setPreviewYears((prev) => prev.filter((y) => y.id !== year.id));
                            } else {
                              void deleteYearMutation.mutate(year.id);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                          aria-label={t('common.delete')}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Room Modal */}
      {isRoomModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="room-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <h2 id="room-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingRoom ? t('setup.rooms.edit') : t('setup.rooms.add')}
              </h2>
              <button
                type="button"
                onClick={() => setIsRoomModalOpen(false)}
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

            <form onSubmit={handleRoomSubmit} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="room-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.rooms.nameLabel')}
                </label>
                <input
                  id="room-name"
                  type="text"
                  placeholder={t('setup.rooms.namePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...roomForm.register('name')}
                />
                {roomForm.formState.errors.name && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {roomForm.formState.errors.name.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="room-building"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.rooms.buildingLabel')}
                </label>
                <input
                  id="room-building"
                  type="text"
                  placeholder={t('setup.rooms.buildingPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...roomForm.register('building')}
                />
              </div>

              <div>
                <label
                  htmlFor="room-capacity"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.rooms.capacityLabel')}
                </label>
                <input
                  id="room-capacity"
                  type="number"
                  min={1}
                  max={500}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...roomForm.register('capacity')}
                />
                {roomForm.formState.errors.capacity && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {roomForm.formState.errors.capacity.message}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsRoomModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && saveRoomMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && saveRoomMutation.isPending
                    ? t('common.saving')
                    : editingRoom
                      ? t('common.save')
                      : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Period Modal */}
      {isPeriodModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="period-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <h2 id="period-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingPeriod ? t('setup.periods.edit') : t('setup.periods.add')}
              </h2>
              <button
                type="button"
                onClick={() => setIsPeriodModalOpen(false)}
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

            <form onSubmit={handlePeriodSubmit} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="period-order"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.periods.orderLabel')}
                </label>
                <input
                  id="period-order"
                  type="number"
                  min={1}
                  max={24}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...periodForm.register('orderIndex')}
                />
                {periodForm.formState.errors.orderIndex && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {periodForm.formState.errors.orderIndex.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="period-label-en"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.periods.labelEn')}
                </label>
                <input
                  id="period-label-en"
                  type="text"
                  placeholder={t('setup.periods.labelEnPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...periodForm.register('label')}
                />
                {periodForm.formState.errors.label && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {periodForm.formState.errors.label.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="period-label-ar"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.periods.labelAr')}
                </label>
                <input
                  id="period-label-ar"
                  type="text"
                  dir="rtl"
                  placeholder={t('setup.periods.labelArPlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...periodForm.register('labelAr')}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="period-start"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('setup.periods.startTimeLabel')}
                  </label>
                  <input
                    id="period-start"
                    type="time"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...periodForm.register('startTime')}
                  />
                  {periodForm.formState.errors.startTime && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {periodForm.formState.errors.startTime.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="period-end"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('setup.periods.endTimeLabel')}
                  </label>
                  <input
                    id="period-end"
                    type="time"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...periodForm.register('endTime')}
                  />
                  {periodForm.formState.errors.endTime && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {periodForm.formState.errors.endTime.message}
                    </p>
                  )}
                </div>
              </div>

              <label className="flex items-center gap-2.5 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  {...periodForm.register('isBreak')}
                />
                <span>{t('setup.periods.isBreakLabel')}</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsPeriodModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && savePeriodMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && savePeriodMutation.isPending
                    ? t('common.saving')
                    : editingPeriod
                      ? t('common.save')
                      : t('common.create')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Academic Year Modal */}
      {isYearModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="year-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <h2 id="year-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingYear ? t('setup.academicYears.edit') : t('setup.academicYears.add')}
              </h2>
              <button
                type="button"
                onClick={() => setIsYearModalOpen(false)}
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

            <form onSubmit={handleYearSubmit} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="year-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('setup.academicYears.nameLabel')}
                </label>
                <input
                  id="year-name"
                  type="text"
                  placeholder={t('setup.academicYears.namePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...yearForm.register('name')}
                />
                {yearForm.formState.errors.name && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {yearForm.formState.errors.name.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="year-start"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('setup.academicYears.startDateLabel')}
                  </label>
                  <input
                    id="year-start"
                    type="date"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...yearForm.register('startDate')}
                  />
                  {yearForm.formState.errors.startDate && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {yearForm.formState.errors.startDate.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="year-end"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('setup.academicYears.endDateLabel')}
                  </label>
                  <input
                    id="year-end"
                    type="date"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...yearForm.register('endDate')}
                  />
                  {yearForm.formState.errors.endDate && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {yearForm.formState.errors.endDate.message}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                  {t('setup.academicYears.weekDaysLabel')}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {WEEK_DAYS.map((day) => {
                    const active = watchedWeekDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleWeekDay(day)}
                        className={`px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                          active
                            ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-500'
                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {t(`days.${day}`)}
                      </button>
                    );
                  })}
                </div>
                {yearForm.formState.errors.weekDays && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {yearForm.formState.errors.weekDays.message}
                  </p>
                )}
              </div>

              <label className="flex items-center gap-2.5 pt-1 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  {...yearForm.register('isCurrent')}
                />
                <span>{t('setup.academicYears.isCurrentLabel')}</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsYearModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && saveYearMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && saveYearMutation.isPending
                    ? t('common.saving')
                    : editingYear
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
