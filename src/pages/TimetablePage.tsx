import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, GripVertical, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  createTimetableEntrySchema,
  DEFAULT_WEEK_DAYS,
  type CreateTimetableEntryInput,
  type GroupDto,
  type PaginatedResponse,
  type PeriodDto,
  type RoomDto,
  type SubjectDto,
  type TeacherDto,
  type TimetableConflictDetail,
  type TimetableEntryDto,
  type TimetableResponseDto,
  type WeekDay,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

type TimetableViewMode = 'group' | 'teacher' | 'room';
type EntryFormValues = z.input<typeof createTimetableEntrySchema>;

const PREVIEW_GROUPS: GroupDto[] = [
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

const PREVIEW_PERIODS: PeriodDto[] = [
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
  {
    id: '80000000-0000-4000-8000-000000000004',
    orderIndex: 4,
    label: 'Period 3',
    labelAr: 'الحصة الثالثة',
    startTime: '10:00',
    endTime: '10:45',
    isBreak: false,
    createdAt: '2026-09-01T08:15:00.000Z',
  },
];

const PREVIEW_SUBJECTS: SubjectDto[] = [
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

const PREVIEW_TEACHERS: TeacherDto[] = [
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
    subjects: [PREVIEW_SUBJECTS[0], PREVIEW_SUBJECTS[1]],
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
    subjects: [PREVIEW_SUBJECTS[2]],
    createdAt: '2026-09-01T08:10:00.000Z',
  },
];

const PREVIEW_ROOMS: RoomDto[] = [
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

const INITIAL_PREVIEW_ENTRIES: TimetableEntryDto[] = [
  {
    id: '90000000-0000-4000-8000-000000000001',
    groupId: PREVIEW_GROUPS[0].id,
    groupName: PREVIEW_GROUPS[0].name,
    day: 'sun',
    periodId: PREVIEW_PERIODS[0].id,
    periodOrder: PREVIEW_PERIODS[0].orderIndex,
    periodLabel: PREVIEW_PERIODS[0].label,
    periodLabelAr: PREVIEW_PERIODS[0].labelAr,
    startTime: PREVIEW_PERIODS[0].startTime,
    endTime: PREVIEW_PERIODS[0].endTime,
    subjectId: PREVIEW_SUBJECTS[0].id,
    subjectName: PREVIEW_SUBJECTS[0].name,
    subjectNameAr: PREVIEW_SUBJECTS[0].nameAr,
    subjectCode: PREVIEW_SUBJECTS[0].code,
    subjectColor: PREVIEW_SUBJECTS[0].color,
    teacherId: PREVIEW_TEACHERS[0].id,
    teacherName: PREVIEW_TEACHERS[0].fullName,
    roomId: PREVIEW_ROOMS[0].id,
    roomName: PREVIEW_ROOMS[0].name,
    roomBuilding: PREVIEW_ROOMS[0].building,
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '90000000-0000-4000-8000-000000000002',
    groupId: PREVIEW_GROUPS[0].id,
    groupName: PREVIEW_GROUPS[0].name,
    day: 'mon',
    periodId: PREVIEW_PERIODS[1].id,
    periodOrder: PREVIEW_PERIODS[1].orderIndex,
    periodLabel: PREVIEW_PERIODS[1].label,
    periodLabelAr: PREVIEW_PERIODS[1].labelAr,
    startTime: PREVIEW_PERIODS[1].startTime,
    endTime: PREVIEW_PERIODS[1].endTime,
    subjectId: PREVIEW_SUBJECTS[1].id,
    subjectName: PREVIEW_SUBJECTS[1].name,
    subjectNameAr: PREVIEW_SUBJECTS[1].nameAr,
    subjectCode: PREVIEW_SUBJECTS[1].code,
    subjectColor: PREVIEW_SUBJECTS[1].color,
    teacherId: PREVIEW_TEACHERS[0].id,
    teacherName: PREVIEW_TEACHERS[0].fullName,
    roomId: PREVIEW_ROOMS[1].id,
    roomName: PREVIEW_ROOMS[1].name,
    roomBuilding: PREVIEW_ROOMS[1].building,
    createdAt: '2026-09-01T08:05:00.000Z',
    updatedAt: '2026-09-01T08:05:00.000Z',
  },
  {
    id: '90000000-0000-4000-8000-000000000003',
    groupId: PREVIEW_GROUPS[0].id,
    groupName: PREVIEW_GROUPS[0].name,
    day: 'tue',
    periodId: PREVIEW_PERIODS[0].id,
    periodOrder: PREVIEW_PERIODS[0].orderIndex,
    periodLabel: PREVIEW_PERIODS[0].label,
    periodLabelAr: PREVIEW_PERIODS[0].labelAr,
    startTime: PREVIEW_PERIODS[0].startTime,
    endTime: PREVIEW_PERIODS[0].endTime,
    subjectId: PREVIEW_SUBJECTS[2].id,
    subjectName: PREVIEW_SUBJECTS[2].name,
    subjectNameAr: PREVIEW_SUBJECTS[2].nameAr,
    subjectCode: PREVIEW_SUBJECTS[2].code,
    subjectColor: PREVIEW_SUBJECTS[2].color,
    teacherId: PREVIEW_TEACHERS[1].id,
    teacherName: PREVIEW_TEACHERS[1].fullName,
    roomId: PREVIEW_ROOMS[0].id,
    roomName: PREVIEW_ROOMS[0].name,
    roomBuilding: PREVIEW_ROOMS[0].building,
    createdAt: '2026-09-01T08:10:00.000Z',
    updatedAt: '2026-09-01T08:10:00.000Z',
  },
  {
    id: '90000000-0000-4000-8000-000000000004',
    groupId: PREVIEW_GROUPS[1].id,
    groupName: PREVIEW_GROUPS[1].name,
    day: 'wed',
    periodId: PREVIEW_PERIODS[1].id,
    periodOrder: PREVIEW_PERIODS[1].orderIndex,
    periodLabel: PREVIEW_PERIODS[1].label,
    periodLabelAr: PREVIEW_PERIODS[1].labelAr,
    startTime: PREVIEW_PERIODS[1].startTime,
    endTime: PREVIEW_PERIODS[1].endTime,
    subjectId: PREVIEW_SUBJECTS[0].id,
    subjectName: PREVIEW_SUBJECTS[0].name,
    subjectNameAr: PREVIEW_SUBJECTS[0].nameAr,
    subjectCode: PREVIEW_SUBJECTS[0].code,
    subjectColor: PREVIEW_SUBJECTS[0].color,
    teacherId: PREVIEW_TEACHERS[0].id,
    teacherName: PREVIEW_TEACHERS[0].fullName,
    roomId: PREVIEW_ROOMS[0].id,
    roomName: PREVIEW_ROOMS[0].name,
    roomBuilding: PREVIEW_ROOMS[0].building,
    createdAt: '2026-09-01T08:15:00.000Z',
    updatedAt: '2026-09-01T08:15:00.000Z',
  },
];

function makeSlotId(day: WeekDay, periodId: string): string {
  return `${day}::${periodId}`;
}

function parseSlotId(slotId: string): { day: WeekDay; periodId: string } | null {
  const parts = slotId.split('::');
  if (parts.length !== 2) {
    return null;
  }
  return { day: parts[0] as WeekDay, periodId: parts[1] };
}

interface EntryCardProps {
  entry: TimetableEntryDto;
  viewMode: TimetableViewMode;
  isAdmin: boolean;
  isArabic: boolean;
  onEdit: (entry: TimetableEntryDto) => void;
  isOverlay?: boolean;
}

function TimetableCardContent({
  entry,
  viewMode,
  isAdmin,
  isArabic,
  onEdit,
  dragHandleProps,
}: EntryCardProps & {
  dragHandleProps?: Record<string, unknown>;
}) {
  const { t } = useTranslation();
  const subjectTitle = isArabic && entry.subjectNameAr ? entry.subjectNameAr : entry.subjectName;

  const secondaryLeft = viewMode === 'group' ? entry.teacherName : entry.groupName;
  const secondaryRight = viewMode === 'room' ? entry.teacherName : entry.roomName;

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 overflow-hidden transition-colors">
      <div className="h-1 w-full" style={{ backgroundColor: entry.subjectColor }} />
      <div className="p-2.5 space-y-1">
        <div className="flex items-start justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            {isAdmin && (
              <button
                type="button"
                {...dragHandleProps}
                className="inline-flex h-5 w-4 shrink-0 items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-grab active:cursor-grabbing touch-none"
                aria-label={subjectTitle}
              >
                <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              {subjectTitle}
            </p>
          </div>
          {isAdmin && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(entry);
              }}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800"
              aria-label={t('common.edit')}
            >
              <Pencil className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
          <span>{secondaryLeft}</span>
          <span aria-hidden="true" className="mx-1">
            ·
          </span>
          <span>{secondaryRight}</span>
        </p>
      </div>
    </div>
  );
}

function DraggableEntryCard(props: EntryCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: props.entry.id,
    disabled: !props.isAdmin,
    data: { entry: props.entry },
  });

  const style = transform
    ? {
        transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
      }
    : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={isDragging ? 'opacity-35' : 'opacity-100'}
    >
      <TimetableCardContent {...props} dragHandleProps={{ ...attributes, ...listeners }} />
    </div>
  );
}

function DroppableSlotCell({
  day,
  periodId,
  isAdmin,
  isEmpty,
  onAdd,
  children,
}: {
  day: WeekDay;
  periodId: string;
  isAdmin: boolean;
  isEmpty: boolean;
  onAdd: (day: WeekDay, periodId: string) => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { isOver, setNodeRef } = useDroppable({
    id: makeSlotId(day, periodId),
    disabled: !isAdmin,
  });

  return (
    <td
      ref={setNodeRef}
      className={`p-2 align-top border-s border-slate-200 dark:border-slate-800 min-w-[165px] transition-colors ${
        isOver
          ? 'bg-blue-50/80 dark:bg-blue-950/40 ring-2 ring-inset ring-blue-500/60'
          : 'bg-white dark:bg-slate-900'
      }`}
    >
      <div className="min-h-[72px] flex flex-col justify-between gap-1.5">
        {children}
        {isEmpty && isAdmin && (
          <button
            type="button"
            onClick={() => onAdd(day, periodId)}
            className="w-full h-[72px] rounded-lg border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-400 dark:text-slate-500 hover:border-blue-400 hover:text-blue-600 dark:hover:border-blue-600 dark:hover:text-blue-400 hover:bg-blue-50/30 dark:hover:bg-blue-950/20 flex items-center justify-center gap-1 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('timetable.clickToSchedule')}</span>
          </button>
        )}
      </div>
    </td>
  );
}

export function TimetablePage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';
  const isStaff = user?.role === 'admin' || user?.role === 'teacher';
  const isArabic = i18n.language === 'ar';

  const [viewMode, setViewMode] = useState<TimetableViewMode>(
    user?.role === 'teacher' ? 'teacher' : 'group',
  );
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [selectedRoomId, setSelectedRoomId] = useState<string>('');

  const [previewEntries, setPreviewEntries] = useState<TimetableEntryDto[]>(INITIAL_PREVIEW_ENTRIES);
  const [activeDragEntry, setActiveDragEntry] = useState<TimetableEntryDto | null>(null);
  const [conflictState, setConflictState] = useState<{
    message: string;
    conflicts?: TimetableConflictDetail[];
  } | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<TimetableEntryDto | null>(null);
  const [modalError, setModalError] = useState<{
    message: string;
    conflicts?: TimetableConflictDetail[];
  } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor),
  );

  // Reference lookups
  const periodsQuery = useQuery<PaginatedResponse<PeriodDto>>({
    queryKey: ['periods', 'timetable'],
    enabled: !isPreviewMode,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<PeriodDto>>('/api/periods?limit=100&offset=0'),
  });

  const subjectsQuery = useQuery<PaginatedResponse<SubjectDto>>({
    queryKey: ['subjects', 'timetable'],
    enabled: !isPreviewMode && isStaff,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<SubjectDto>>('/api/subjects?limit=100&offset=0'),
  });

  const teachersQuery = useQuery<PaginatedResponse<TeacherDto>>({
    queryKey: ['teachers', 'timetable'],
    enabled: !isPreviewMode && isStaff,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<TeacherDto>>('/api/teachers?limit=100&offset=0'),
  });

  const roomsQuery = useQuery<PaginatedResponse<RoomDto>>({
    queryKey: ['rooms', 'timetable'],
    enabled: !isPreviewMode && isStaff,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<RoomDto>>('/api/rooms?limit=100&offset=0'),
  });

  const scopeQuery = useQuery<TimetableResponseDto>({
    queryKey: ['timetable-scope'],
    enabled: !isPreviewMode,
    staleTime: 30_000,
    queryFn: () => apiRequest<TimetableResponseDto>('/api/timetable?scopeOnly=true'),
  });

  const groupsList = isPreviewMode
    ? PREVIEW_GROUPS
    : (scopeQuery.data?.scopedGroups ?? []);
  const teachersList = isPreviewMode ? PREVIEW_TEACHERS : (teachersQuery.data?.items ?? []);
  const roomsList = isPreviewMode ? PREVIEW_ROOMS : (roomsQuery.data?.items ?? []);
  const subjectsList = isPreviewMode ? PREVIEW_SUBJECTS : (subjectsQuery.data?.items ?? []);
  const periodsList = useMemo(
    () =>
      [...(isPreviewMode ? PREVIEW_PERIODS : (periodsQuery.data?.items ?? []))].sort(
        (a, b) => a.orderIndex - b.orderIndex,
      ),
    [isPreviewMode, periodsQuery.data?.items],
  );
  const weekDays: WeekDay[] = isPreviewMode
    ? [...DEFAULT_WEEK_DAYS]
    : (scopeQuery.data?.weekDays ?? [...DEFAULT_WEEK_DAYS]);

  // Auto-select default entities when data loads
  useEffect(() => {
    if (!selectedGroupId && groupsList.length > 0) {
      setSelectedGroupId(groupsList[0].id);
    }
  }, [groupsList, selectedGroupId]);

  useEffect(() => {
    if (!selectedTeacherId) {
      if (!isPreviewMode && scopeQuery.data?.myTeacherId) {
        setSelectedTeacherId(scopeQuery.data.myTeacherId);
      } else if (teachersList.length > 0) {
        setSelectedTeacherId(teachersList[0].id);
      }
    }
  }, [isPreviewMode, scopeQuery.data?.myTeacherId, selectedTeacherId, teachersList]);

  useEffect(() => {
    if (!selectedRoomId && roomsList.length > 0) {
      setSelectedRoomId(roomsList[0].id);
    }
  }, [roomsList, selectedRoomId]);

  // Reset student/parent view mode cleanly if role switches in preview
  useEffect(() => {
    if (!isStaff) {
      setViewMode('group');
    } else if (user?.role === 'teacher' && scopeQuery.data?.myTeacherId) {
      setSelectedTeacherId(scopeQuery.data.myTeacherId);
    }
  }, [isStaff, scopeQuery.data?.myTeacherId, user?.role]);

  const activeFilterParams = useMemo(() => {
    if (!isStaff) {
      return selectedGroupId ? { groupId: selectedGroupId } : {};
    }
    if (viewMode === 'group' && selectedGroupId) {
      return { groupId: selectedGroupId };
    }
    if (viewMode === 'teacher' && selectedTeacherId) {
      return { teacherId: selectedTeacherId };
    }
    if (viewMode === 'room' && selectedRoomId) {
      return { roomId: selectedRoomId };
    }
    return {};
  }, [isStaff, selectedGroupId, selectedRoomId, selectedTeacherId, viewMode]);

  const timetableQueryKey = useMemo(
    () => ['timetable', activeFilterParams] as const,
    [activeFilterParams],
  );

  const canFetchGrid =
    !isPreviewMode &&
    (!isStaff ||
      (viewMode === 'group' && Boolean(selectedGroupId)) ||
      (viewMode === 'teacher' && Boolean(selectedTeacherId)) ||
      (viewMode === 'room' && Boolean(selectedRoomId)));

  const timetableQuery = useQuery<TimetableResponseDto>({
    queryKey: timetableQueryKey,
    enabled: canFetchGrid,
    staleTime: 15_000,
    queryFn: () => {
      const params = new URLSearchParams();
      if (activeFilterParams.groupId) params.set('groupId', activeFilterParams.groupId);
      if (activeFilterParams.teacherId) params.set('teacherId', activeFilterParams.teacherId);
      if (activeFilterParams.roomId) params.set('roomId', activeFilterParams.roomId);
      const qs = params.toString();
      return apiRequest<TimetableResponseDto>(`/api/timetable${qs ? `?${qs}` : ''}`);
    },
  });

  const form = useForm<EntryFormValues, unknown, CreateTimetableEntryInput>({
    resolver: zodResolver(createTimetableEntrySchema),
    defaultValues: {
      groupId: '',
      day: 'sun',
      periodId: '',
      subjectId: '',
      teacherId: '',
      roomId: '',
    },
  });

  const saveEntryMutation = useMutation({
    mutationFn: (input: CreateTimetableEntryInput) => {
      if (editingEntry) {
        return apiRequest<{ entry: TimetableEntryDto }>(`/api/timetable/${editingEntry.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ entry: TimetableEntryDto }>('/api/timetable', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
      void queryClient.invalidateQueries({ queryKey: ['timetable-scope'] });
      setIsModalOpen(false);
      setEditingEntry(null);
      setModalError(null);
    },
  });

  const deleteEntryMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean }>(`/api/timetable/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
      void queryClient.invalidateQueries({ queryKey: ['timetable-scope'] });
      setIsModalOpen(false);
      setEditingEntry(null);
      setModalError(null);
    },
  });

  const moveEntryMutation = useMutation({
    mutationFn: ({ id, day, periodId }: { id: string; day: WeekDay; periodId: string }) =>
      apiRequest<{ entry: TimetableEntryDto }>(`/api/timetable/${id}`, {
        method: 'PATCH',
        body: { day, periodId },
      }),
    onMutate: async ({ id, day, periodId }) => {
      setConflictState(null);
      await queryClient.cancelQueries({ queryKey: timetableQueryKey });
      const previousData = queryClient.getQueryData<TimetableResponseDto>(timetableQueryKey);
      const targetPeriod = periodsList.find((p) => p.id === periodId);

      if (previousData && targetPeriod) {
        queryClient.setQueryData<TimetableResponseDto>(timetableQueryKey, {
          ...previousData,
          items: previousData.items.map((item) =>
            item.id === id
              ? {
                  ...item,
                  day,
                  periodId,
                  periodOrder: targetPeriod.orderIndex,
                  periodLabel: targetPeriod.label,
                  periodLabelAr: targetPeriod.labelAr,
                  startTime: targetPeriod.startTime,
                  endTime: targetPeriod.endTime,
                }
              : item,
          ),
        });
      }
      return { previousData };
    },
    onError: (error, _vars, context) => {
      if (context?.previousData) {
        queryClient.setQueryData(timetableQueryKey, context.previousData);
      }
      if (error instanceof ApiError) {
        setConflictState({
          message: error.message,
          conflicts: error.conflicts,
        });
      } else {
        setConflictState({ message: t('common.error') });
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
    },
  });

  function detectPreviewConflicts(candidate: {
    excludeId?: string;
    groupId: string;
    teacherId: string;
    roomId: string;
    day: WeekDay;
    periodId: string;
  }): TimetableConflictDetail[] {
    const conflicts: TimetableConflictDetail[] = [];
    for (const existing of previewEntries) {
      if (existing.id === candidate.excludeId) continue;
      if (existing.day !== candidate.day || existing.periodId !== candidate.periodId) continue;

      if (existing.groupId === candidate.groupId) {
        conflicts.push({
          type: 'group',
          entityName: existing.groupName,
          day: candidate.day,
          periodId: candidate.periodId,
          periodLabel: isArabic && existing.periodLabelAr ? existing.periodLabelAr : existing.periodLabel,
          existingSubject: isArabic && existing.subjectNameAr ? existing.subjectNameAr : existing.subjectName,
          existingGroup: existing.groupName,
          existingTeacher: existing.teacherName,
          existingRoom: existing.roomName,
        });
      }
      if (existing.teacherId === candidate.teacherId) {
        conflicts.push({
          type: 'teacher',
          entityName: existing.teacherName,
          day: candidate.day,
          periodId: candidate.periodId,
          periodLabel: isArabic && existing.periodLabelAr ? existing.periodLabelAr : existing.periodLabel,
          existingSubject: isArabic && existing.subjectNameAr ? existing.subjectNameAr : existing.subjectName,
          existingGroup: existing.groupName,
          existingTeacher: existing.teacherName,
          existingRoom: existing.roomName,
        });
      }
      if (existing.roomId === candidate.roomId) {
        conflicts.push({
          type: 'room',
          entityName: existing.roomName,
          day: candidate.day,
          periodId: candidate.periodId,
          periodLabel: isArabic && existing.periodLabelAr ? existing.periodLabelAr : existing.periodLabel,
          existingSubject: isArabic && existing.subjectNameAr ? existing.subjectNameAr : existing.subjectName,
          existingGroup: existing.groupName,
          existingTeacher: existing.teacherName,
          existingRoom: existing.roomName,
        });
      }
    }
    return conflicts;
  }

  const openCreateModal = (day?: WeekDay, periodId?: string) => {
    setEditingEntry(null);
    setModalError(null);
    const firstTeachingPeriod = periodsList.find((p) => !p.isBreak);
    form.reset({
      groupId:
        viewMode === 'group' && selectedGroupId ? selectedGroupId : (groupsList[0]?.id ?? ''),
      day: day ?? weekDays[0] ?? 'sun',
      periodId: periodId ?? firstTeachingPeriod?.id ?? '',
      subjectId: subjectsList[0]?.id ?? '',
      teacherId:
        viewMode === 'teacher' && selectedTeacherId
          ? selectedTeacherId
          : (teachersList[0]?.id ?? ''),
      roomId: viewMode === 'room' && selectedRoomId ? selectedRoomId : (roomsList[0]?.id ?? ''),
    });
    setIsModalOpen(true);
  };

  const openEditModal = (entry: TimetableEntryDto) => {
    setEditingEntry(entry);
    setModalError(null);
    form.reset({
      groupId: entry.groupId,
      day: entry.day,
      periodId: entry.periodId,
      subjectId: entry.subjectId,
      teacherId: entry.teacherId,
      roomId: entry.roomId,
    });
    setIsModalOpen(true);
  };

  const handleModalSubmit = form.handleSubmit(async (values) => {
    setModalError(null);
    if (isPreviewMode) {
      const conflicts = detectPreviewConflicts({
        excludeId: editingEntry?.id,
        groupId: values.groupId,
        teacherId: values.teacherId,
        roomId: values.roomId,
        day: values.day,
        periodId: values.periodId,
      });
      if (conflicts.length > 0) {
        setModalError({
          message: t('timetable.conflictTitle'),
          conflicts,
        });
        return;
      }

      const grp = PREVIEW_GROUPS.find((g) => g.id === values.groupId);
      const per = PREVIEW_PERIODS.find((p) => p.id === values.periodId);
      const sub = PREVIEW_SUBJECTS.find((s) => s.id === values.subjectId);
      const tch = PREVIEW_TEACHERS.find((tc) => tc.id === values.teacherId);
      const rm = PREVIEW_ROOMS.find((r) => r.id === values.roomId);
      if (!grp || !per || !sub || !tch || !rm) return;

      const now = new Date().toISOString();
      const rebuilt: TimetableEntryDto = {
        id: editingEntry?.id ?? crypto.randomUUID(),
        groupId: grp.id,
        groupName: grp.name,
        day: values.day,
        periodId: per.id,
        periodOrder: per.orderIndex,
        periodLabel: per.label,
        periodLabelAr: per.labelAr,
        startTime: per.startTime,
        endTime: per.endTime,
        subjectId: sub.id,
        subjectName: sub.name,
        subjectNameAr: sub.nameAr,
        subjectCode: sub.code,
        subjectColor: sub.color,
        teacherId: tch.id,
        teacherName: tch.fullName,
        roomId: rm.id,
        roomName: rm.name,
        roomBuilding: rm.building,
        createdAt: editingEntry?.createdAt ?? now,
        updatedAt: now,
      };

      setPreviewEntries((prev) =>
        editingEntry ? prev.map((e) => (e.id === editingEntry.id ? rebuilt : e)) : [...prev, rebuilt],
      );
      setIsModalOpen(false);
      setEditingEntry(null);
      return;
    }

    try {
      await saveEntryMutation.mutateAsync(values);
    } catch (error) {
      if (error instanceof ApiError) {
        setModalError({ message: error.message, conflicts: error.conflicts });
      } else {
        setModalError({ message: t('common.error') });
      }
    }
  });

  const handleDeleteEntry = async () => {
    if (!editingEntry) return;
    if (isPreviewMode) {
      setPreviewEntries((prev) => prev.filter((e) => e.id !== editingEntry.id));
      setIsModalOpen(false);
      setEditingEntry(null);
      return;
    }
    try {
      await deleteEntryMutation.mutateAsync(editingEntry.id);
    } catch (error) {
      setModalError({
        message: error instanceof ApiError ? error.message : t('common.error'),
      });
    }
  };

  const handleDragStart = (event: DragStartEvent) => {
    const entry = event.active.data.current?.entry as TimetableEntryDto | undefined;
    setActiveDragEntry(entry ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragEntry(null);
    if (!isAdmin || !event.over) {
      return;
    }
    const entryId = String(event.active.id);
    const target = parseSlotId(String(event.over.id));
    if (!target) {
      return;
    }

    const dragged = visibleEntries.find((e) => e.id === entryId);
    if (!dragged) {
      return;
    }
    if (dragged.day === target.day && dragged.periodId === target.periodId) {
      return;
    }

    const targetPeriod = periodsList.find((p) => p.id === target.periodId);
    if (!targetPeriod || targetPeriod.isBreak) {
      return;
    }

    if (isPreviewMode) {
      const snapshot = previewEntries;
      setConflictState(null);
      setPreviewEntries((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                day: target.day,
                periodId: target.periodId,
                periodOrder: targetPeriod.orderIndex,
                periodLabel: targetPeriod.label,
                periodLabelAr: targetPeriod.labelAr,
                startTime: targetPeriod.startTime,
                endTime: targetPeriod.endTime,
              }
            : item,
        ),
      );
      const conflicts = detectPreviewConflicts({
        excludeId: dragged.id,
        groupId: dragged.groupId,
        teacherId: dragged.teacherId,
        roomId: dragged.roomId,
        day: target.day,
        periodId: target.periodId,
      });
      if (conflicts.length > 0) {
        // Optimistic rollback
        setPreviewEntries(snapshot);
        setConflictState({
          message: t('timetable.conflictTitle'),
          conflicts,
        });
      }
      return;
    }

    moveEntryMutation.mutate({
      id: entryId,
      day: target.day,
      periodId: target.periodId,
    });
  };

  const visibleEntries = useMemo(() => {
    if (isPreviewMode) {
      return previewEntries.filter((e) => {
        if (!isStaff) {
          return selectedGroupId ? e.groupId === selectedGroupId : e.groupId === PREVIEW_GROUPS[0].id;
        }
        if (viewMode === 'group') return selectedGroupId ? e.groupId === selectedGroupId : true;
        if (viewMode === 'teacher') return selectedTeacherId ? e.teacherId === selectedTeacherId : true;
        if (viewMode === 'room') return selectedRoomId ? e.roomId === selectedRoomId : true;
        return true;
      });
    }
    return timetableQuery.data?.items ?? [];
  }, [
    isPreviewMode,
    isStaff,
    previewEntries,
    selectedGroupId,
    selectedRoomId,
    selectedTeacherId,
    timetableQuery.data?.items,
    viewMode,
  ]);

  const slotMap = useMemo(() => {
    const map = new Map<string, TimetableEntryDto[]>();
    for (const entry of visibleEntries) {
      const key = makeSlotId(entry.day, entry.periodId);
      const list = map.get(key) ?? [];
      list.push(entry);
      map.set(key, list);
    }
    return map;
  }, [visibleEntries]);

  const teachingPeriods = periodsList.filter((p) => !p.isBreak);
  const setupIncomplete =
    isAdmin &&
    !isPreviewMode &&
    !periodsQuery.isLoading &&
    !scopeQuery.isLoading &&
    (teachingPeriods.length === 0 ||
      groupsList.length === 0 ||
      subjectsList.length === 0 ||
      teachersList.length === 0 ||
      roomsList.length === 0);

  const isLoadingGrid =
    !isPreviewMode && (periodsQuery.isLoading || scopeQuery.isLoading || (canFetchGrid && timetableQuery.isLoading));

  const renderConflictLines = (conflicts?: TimetableConflictDetail[], fallbackMessage?: string) => {
    if (conflicts && conflicts.length > 0) {
      return (
        <ul className="space-y-1 text-xs">
          {conflicts.map((c, idx) => (
            <li key={idx}>
              {t('timetable.conflictDetail', {
                type: t(`timetable.conflictTypes.${c.type}`),
                entity: c.entityName,
                subject: c.existingSubject,
                day: t(`days.${c.day}`),
                period: c.periodLabel,
              })}
            </li>
          ))}
        </ul>
      );
    }
    return <p className="text-xs">{fallbackMessage}</p>;
  };

  return (
    <Layout pageTitle={t('timetable.title')}>
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="text-sm text-slate-600 dark:text-slate-400">{t('timetable.subtitle')}</p>
            {isAdmin && (
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {t('timetable.dragHint')}
              </p>
            )}
          </div>
          {isAdmin && !setupIncomplete && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('timetable.addEntry')}</span>
            </button>
          )}
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3">
          {isStaff ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {t('timetable.viewByLabel')}
              </span>
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800">
                {(['group', 'teacher', 'room'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setViewMode(mode);
                      setConflictState(null);
                    }}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      viewMode === mode
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {t(`timetable.views.${mode}`)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {t('timetable.groupLabel')}
            </span>
          )}

          {/* Target Entity Dropdown */}
          <div className="w-full sm:w-64">
            {(!isStaff || viewMode === 'group') && (
              <select
                aria-label={t('timetable.selectGroup')}
                value={selectedGroupId}
                onChange={(e) => {
                  setSelectedGroupId(e.target.value);
                  setConflictState(null);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                {groupsList.length === 0 && <option value="">—</option>}
                {groupsList.map((g) => (
                  <option key={g.id} value={g.id}>
                    {'studentName' in g && g.studentName ? `${g.studentName} · ${g.name}` : g.name}
                  </option>
                ))}
              </select>
            )}

            {isStaff && viewMode === 'teacher' && (
              <select
                aria-label={t('timetable.selectTeacher')}
                value={selectedTeacherId}
                onChange={(e) => {
                  setSelectedTeacherId(e.target.value);
                  setConflictState(null);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                {teachersList.length === 0 && <option value="">—</option>}
                {teachersList.map((tch) => (
                  <option key={tch.id} value={tch.id}>
                    {tch.fullName}
                  </option>
                ))}
              </select>
            )}

            {isStaff && viewMode === 'room' && (
              <select
                aria-label={t('timetable.selectRoom')}
                value={selectedRoomId}
                onChange={(e) => {
                  setSelectedRoomId(e.target.value);
                  setConflictState(null);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                {roomsList.length === 0 && <option value="">—</option>}
                {roomsList.map((rm) => (
                  <option key={rm.id} value={rm.id}>
                    {rm.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* 409 Conflict Warning Alert (Rollback Feedback) */}
        {conflictState && (
          <div
            role="alert"
            className="flex items-start justify-between gap-4 rounded-xl border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-amber-900 dark:text-amber-200"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-xs font-semibold">{t('timetable.conflictTitle')}</p>
                {renderConflictLines(conflictState.conflicts, conflictState.message)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setConflictState(null)}
              className="inline-flex h-6 w-6 items-center justify-center rounded text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40"
              aria-label={t('common.cancel')}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Main Weekly Grid */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {isLoadingGrid ? (
            <div className="p-6 space-y-3 animate-pulse">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div key={idx} className="h-16 rounded bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : !isPreviewMode && timetableQuery.isError ? (
            <div className="p-8 text-center space-y-3">
              <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
              <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
              <button
                type="button"
                onClick={() => void timetableQuery.refetch()}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.retry')}
              </button>
            </div>
          ) : !isPreviewMode && user?.role === 'student' && groupsList.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('timetable.noStudentGroup')}
              </p>
            </div>
          ) : !isPreviewMode && user?.role === 'parent' && groupsList.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('timetable.noParentChildren')}
              </p>
            </div>
          ) : setupIncomplete || periodsList.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('timetable.setupNeededTitle')}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
                {t('timetable.setupNeededDescription')}
              </p>
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
            >
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <th className="px-4 py-3 text-start min-w-[140px]">
                        {t('timetable.periodLabel')}
                      </th>
                      {weekDays.map((day) => (
                        <th
                          key={day}
                          className="px-3 py-3 text-start border-s border-slate-200 dark:border-slate-800 min-w-[165px]"
                        >
                          {t(`days.${day}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {periodsList.map((period) => {
                      const periodTitle = isArabic && period.labelAr ? period.labelAr : period.label;

                      if (period.isBreak) {
                        return (
                          <tr
                            key={period.id}
                            className="bg-slate-50/80 dark:bg-slate-950/50"
                          >
                            <td className="px-4 py-3 align-middle">
                              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                                {periodTitle}
                              </div>
                              <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                                {period.startTime} – {period.endTime}
                              </div>
                            </td>
                            <td
                              colSpan={weekDays.length}
                              className="px-4 py-3 text-center text-xs font-medium text-slate-500 dark:text-slate-400 border-s border-slate-200 dark:border-slate-800"
                            >
                              {t('timetable.breakBanner')}
                            </td>
                          </tr>
                        );
                      }

                      return (
                        <tr key={period.id}>
                          <td className="px-4 py-3 align-top bg-slate-50/40 dark:bg-slate-950/20">
                            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {periodTitle}
                            </div>
                            <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                              {period.startTime} – {period.endTime}
                            </div>
                          </td>
                          {weekDays.map((day) => {
                            const cellEntries = slotMap.get(makeSlotId(day, period.id)) ?? [];
                            return (
                              <DroppableSlotCell
                                key={day}
                                day={day}
                                periodId={period.id}
                                isAdmin={isAdmin}
                                isEmpty={cellEntries.length === 0}
                                onAdd={(targetDay, targetPeriodId) =>
                                  openCreateModal(targetDay, targetPeriodId)
                                }
                              >
                                {cellEntries.map((entry) => (
                                  <DraggableEntryCard
                                    key={entry.id}
                                    entry={entry}
                                    viewMode={isStaff ? viewMode : 'group'}
                                    isAdmin={isAdmin}
                                    isArabic={isArabic}
                                    onEdit={openEditModal}
                                  />
                                ))}
                              </DroppableSlotCell>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <DragOverlay>
                {activeDragEntry ? (
                  <div className="w-[170px] shadow-lg rounded-lg">
                    <TimetableCardContent
                      entry={activeDragEntry}
                      viewMode={isStaff ? viewMode : 'group'}
                      isAdmin={false}
                      isArabic={isArabic}
                      onEdit={() => undefined}
                      isOverlay
                    />
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          )}
        </div>
      </div>

      {/* Add / Edit Timetable Slot Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="timetable-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5 my-8">
            <div className="flex items-center justify-between gap-4">
              <h2 id="timetable-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {editingEntry ? t('timetable.editEntry') : t('timetable.addEntry')}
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

            {modalError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-200 space-y-1"
              >
                <p className="font-semibold">{t('timetable.conflictTitle')}</p>
                {renderConflictLines(modalError.conflicts, modalError.message)}
              </div>
            )}

            <form onSubmit={handleModalSubmit} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="tt-group"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('timetable.groupLabel')}
                </label>
                <select
                  id="tt-group"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('groupId')}
                >
                  {groupsList.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="tt-day"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('timetable.dayLabel')}
                  </label>
                  <select
                    id="tt-day"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('day')}
                  >
                    {weekDays.map((d) => (
                      <option key={d} value={d}>
                        {t(`days.${d}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="tt-period"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('timetable.periodLabel')}
                  </label>
                  <select
                    id="tt-period"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('periodId')}
                  >
                    {teachingPeriods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {isArabic && p.labelAr ? p.labelAr : p.label} ({p.startTime})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label
                  htmlFor="tt-subject"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('timetable.subjectLabel')}
                </label>
                <select
                  id="tt-subject"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('subjectId')}
                >
                  {subjectsList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {isArabic && s.nameAr ? s.nameAr : s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="tt-teacher"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('timetable.teacherLabel')}
                </label>
                <select
                  id="tt-teacher"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('teacherId')}
                >
                  {teachersList.map((tch) => (
                    <option key={tch.id} value={tch.id}>
                      {tch.fullName}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="tt-room"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('timetable.roomLabel')}
                </label>
                <select
                  id="tt-room"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('roomId')}
                >
                  {roomsList.map((rm) => (
                    <option key={rm.id} value={rm.id}>
                      {rm.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between gap-2 pt-3">
                {editingEntry ? (
                  <button
                    type="button"
                    disabled={!isPreviewMode && deleteEntryMutation.isPending}
                    onClick={() => void handleDeleteEntry()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 dark:border-red-900/60 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('common.delete')}</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={!isPreviewMode && saveEntryMutation.isPending}
                    className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                  >
                    {!isPreviewMode && saveEntryMutation.isPending
                      ? t('common.saving')
                      : editingEntry
                        ? t('common.save')
                        : t('common.create')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
}
