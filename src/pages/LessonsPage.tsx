import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  FileText,
  Link2,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  ATTENDANCE_STATUSES,
  createLessonSchema,
  isSafeHttpUrl,
  LESSON_FILE_TYPES,
  LESSON_STATUSES,
  type AttendanceStatus,
  type BatchAttendanceInput,
  type CreateLessonInput,
  type GroupDto,
  type LessonAttendanceResponseDto,
  type LessonAttendanceStudentDto,
  type LessonDto,
  type LessonFileType,
  type LessonsListResponseDto,
  type LessonStatus,
  type PaginatedResponse,
  type PeriodDto,
  type SubjectDto,
  type TeacherDto,
  type TimetableScopeGroupSummary,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';

type LessonFormValues = z.input<typeof createLessonSchema>;

const PREVIEW_GROUPS: TimetableScopeGroupSummary[] = [
  {
    id: '20000000-0000-4000-8000-000000000001',
    name: 'Grade 10 - Section A',
    gradeLevel: 'Grade 10',
    academicYear: '2026-2027',
  },
  {
    id: '20000000-0000-4000-8000-000000000002',
    name: 'Grade 10 - Section B',
    gradeLevel: 'Grade 10',
    academicYear: '2026-2027',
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
];

const PREVIEW_TEACHERS: TeacherDto[] = [
  {
    id: '60000000-0000-4000-8000-000000000001',
    userId: '10000000-0000-4000-8000-000000000002',
    fullName: 'Layla Hassan',
    username: 'layla.hassan',
    email: 'layla@schoolhub.edu',
    isActive: true,
    employeeCode: 'TCH-001',
    specialization: 'Mathematics',
    phone: '+966 50 222 1001',
    subjects: [{ id: '50000000-0000-4000-8000-000000000001', name: 'Mathematics', nameAr: 'الرياضيات', code: 'MATH101', color: '#2563EB' }],
    createdAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '60000000-0000-4000-8000-000000000002',
    userId: '10000000-0000-4000-8000-000000000005',
    fullName: 'Omar Mansour',
    username: 'omar.mansour',
    email: 'omar@schoolhub.edu',
    isActive: true,
    employeeCode: 'TCH-002',
    specialization: 'Sciences',
    phone: '+966 50 222 1002',
    subjects: [{ id: '50000000-0000-4000-8000-000000000002', name: 'Physics', nameAr: 'الفيزياء', code: 'PHYS101', color: '#059669' }],
    createdAt: '2026-09-01T08:05:00.000Z',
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
];

const PREVIEW_LESSONS: LessonDto[] = [
  {
    id: '90000000-0000-4000-8000-000000000001',
    title: 'Quadratic Equations & Factoring',
    lessonDate: '2026-12-10',
    subjectId: '50000000-0000-4000-8000-000000000001',
    subjectName: 'Mathematics',
    subjectNameAr: 'الرياضيات',
    subjectCode: 'MATH101',
    subjectColor: '#2563EB',
    groupId: '20000000-0000-4000-8000-000000000001',
    groupName: 'Grade 10 - Section A',
    teacherId: '60000000-0000-4000-8000-000000000001',
    teacherName: 'Layla Hassan',
    periodId: '80000000-0000-4000-8000-000000000001',
    periodLabel: 'Period 1',
    periodLabelAr: 'الحصة الأولى',
    startTime: '08:00',
    endTime: '08:45',
    objectives: 'Solve quadratic equations by factoring and completing the square.',
    notes: 'Covered vertex form examples on the smart board.',
    homework: 'Complete exercises 1–12 on page 84 before next session.',
    status: 'completed',
    files: [
      {
        id: '91000000-0000-4000-8000-000000000001',
        lessonId: '90000000-0000-4000-8000-000000000001',
        title: 'Quadratic Practice Worksheet',
        url: 'https://example.com/math/quadratics-worksheet.pdf',
        fileType: 'worksheet',
        createdAt: '2026-12-10T07:30:00.000Z',
      },
    ],
    attendanceSummary: {
      totalStudents: 3,
      recorded: 3,
      present: 2,
      absent: 0,
      late: 1,
      excused: 0,
    },
    createdAt: '2026-12-10T07:30:00.000Z',
    updatedAt: '2026-12-10T08:50:00.000Z',
  },
  {
    id: '90000000-0000-4000-8000-000000000002',
    title: 'Newton’s Second Law Lab Prep',
    lessonDate: '2026-12-11',
    subjectId: '50000000-0000-4000-8000-000000000002',
    subjectName: 'Physics',
    subjectNameAr: 'الفيزياء',
    subjectCode: 'PHYS101',
    subjectColor: '#059669',
    groupId: '20000000-0000-4000-8000-000000000001',
    groupName: 'Grade 10 - Section A',
    teacherId: '60000000-0000-4000-8000-000000000002',
    teacherName: 'Omar Mansour',
    periodId: '80000000-0000-4000-8000-000000000002',
    periodLabel: 'Period 2',
    periodLabelAr: 'الحصة الثانية',
    startTime: '08:50',
    endTime: '09:35',
    objectives: 'Measure net force and acceleration relationships on an inclined track.',
    notes: 'Bring lab safety notebooks.',
    homework: 'Read lab procedure section 3.2 and sketch free-body diagrams.',
    status: 'planned',
    files: [
      {
        id: '91000000-0000-4000-8000-000000000002',
        lessonId: '90000000-0000-4000-8000-000000000002',
        title: 'Force & Motion Simulation',
        url: 'https://example.com/physics/force-motion',
        fileType: 'video',
        createdAt: '2026-12-10T10:00:00.000Z',
      },
    ],
    attendanceSummary: {
      totalStudents: 3,
      recorded: 0,
      present: 0,
      absent: 0,
      late: 0,
      excused: 0,
    },
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-10T10:00:00.000Z',
  },
];

const PREVIEW_ROSTER: LessonAttendanceStudentDto[] = [
  {
    studentId: '92000000-0000-4000-8000-000000000001',
    studentCode: 'STU-1001',
    fullName: 'Youssef Kareem',
    status: 'present',
    remarks: null,
    recordedAt: '2026-12-10T08:10:00.000Z',
  },
  {
    studentId: '92000000-0000-4000-8000-000000000002',
    studentCode: 'STU-1002',
    fullName: 'Noura Al-Qahtani',
    status: 'present',
    remarks: null,
    recordedAt: '2026-12-10T08:10:00.000Z',
  },
  {
    studentId: '92000000-0000-4000-8000-000000000003',
    studentCode: 'STU-1003',
    fullName: 'Tariq Al-Mansoor',
    status: 'late',
    remarks: 'Bus delay (10m)',
    recordedAt: '2026-12-10T08:15:00.000Z',
  },
];

interface DraftAttendanceRow {
  studentId: string;
  studentCode: string;
  fullName: string;
  status: AttendanceStatus;
  remarks: string;
}

function getFileIcon(type: LessonFileType) {
  switch (type) {
    case 'video':
      return Video;
    case 'document':
    case 'worksheet':
      return FileText;
    default:
      return Link2;
  }
}

function getStatusVisual(status: LessonStatus) {
  switch (status) {
    case 'completed':
      return {
        Icon: CheckCircle2,
        textClass: 'text-emerald-700 dark:text-emerald-400',
      };
    case 'cancelled':
      return {
        Icon: XCircle,
        textClass: 'text-rose-700 dark:text-rose-400',
      };
    default:
      return {
        Icon: Clock,
        textClass: 'text-blue-700 dark:text-blue-400',
      };
  }
}

function getLocalIsoDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function LessonsPage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const queryClient = useQueryClient();
  const isAr = i18n.language === 'ar';
  const isStaff = user?.role === 'admin' || user?.role === 'teacher';
  const isAdmin = user?.role === 'admin';

  const [statusFilter, setStatusFilter] = useState<'all' | LessonStatus>('all');
  const [groupFilter, setGroupFilter] = useState<string>('');
  const [subjectFilter, setSubjectFilter] = useState<string>('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [isLessonModalOpen, setIsLessonModalOpen] = useState(false);
  const [editingLesson, setEditingLesson] = useState<LessonDto | null>(null);
  const [deletingLessonId, setDeletingLessonId] = useState<string | null>(null);

  const [attendanceLesson, setAttendanceLesson] = useState<LessonDto | null>(null);
  const [draftAttendance, setDraftAttendance] = useState<DraftAttendanceRow[]>([]);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);

  // Preview mode state
  const [previewLessons, setPreviewLessons] = useState<LessonDto[]>(PREVIEW_LESSONS);
  const [previewAttendanceMap, setPreviewAttendanceMap] = useState<
    Record<string, LessonAttendanceStudentDto[]>
  >({
    '90000000-0000-4000-8000-000000000001': PREVIEW_ROSTER,
    '90000000-0000-4000-8000-000000000002': PREVIEW_ROSTER.map((s) => ({
      ...s,
      status: null,
      remarks: null,
      recordedAt: null,
    })),
  });

  const lessonsQuery = useQuery<LessonsListResponseDto>({
    queryKey: ['lessons', { statusFilter, groupFilter, subjectFilter }],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: () => {
      const params = new URLSearchParams({ limit: '50', offset: '0' });
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (groupFilter) params.set('groupId', groupFilter);
      if (subjectFilter) params.set('subjectId', subjectFilter);
      return apiRequest<LessonsListResponseDto>(`/api/lessons?${params.toString()}`);
    },
  });

  const subjectsQuery = useQuery<PaginatedResponse<SubjectDto>>({
    queryKey: ['subjects', 'all'],
    enabled: !isPreviewMode,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<SubjectDto>>('/api/subjects?limit=100&offset=0'),
  });

  const groupsQuery = useQuery<PaginatedResponse<GroupDto>>({
    queryKey: ['groups', 'all'],
    enabled: !isPreviewMode && isStaff,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<GroupDto>>('/api/groups?limit=100&offset=0'),
  });

  const teachersQuery = useQuery<PaginatedResponse<TeacherDto>>({
    queryKey: ['teachers', 'all'],
    enabled: !isPreviewMode && isAdmin,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<TeacherDto>>('/api/teachers?limit=100&offset=0'),
  });

  const periodsQuery = useQuery<PaginatedResponse<PeriodDto>>({
    queryKey: ['periods', 'all'],
    enabled: !isPreviewMode && isStaff,
    staleTime: 30_000,
    queryFn: () => apiRequest<PaginatedResponse<PeriodDto>>('/api/periods?limit=100&offset=0'),
  });

  const attendanceRosterQuery = useQuery<LessonAttendanceResponseDto>({
    queryKey: ['lesson-attendance', attendanceLesson?.id],
    enabled: !isPreviewMode && attendanceLesson !== null,
    queryFn: () =>
      apiRequest<LessonAttendanceResponseDto>(
        `/api/attendance/lesson/${attendanceLesson!.id}`,
      ),
  });

  useEffect(() => {
    if (!attendanceLesson) {
      setDraftAttendance([]);
      setAttendanceError(null);
      return;
    }

    const sourceRows = isPreviewMode
      ? previewAttendanceMap[attendanceLesson.id] ?? PREVIEW_ROSTER
      : attendanceRosterQuery.data?.students;

    if (sourceRows) {
      setDraftAttendance(
        sourceRows.map((s) => ({
          studentId: s.studentId,
          studentCode: s.studentCode,
          fullName: s.fullName,
          status: s.status ?? 'present',
          remarks: s.remarks ?? '',
        })),
      );
    }
  }, [attendanceLesson, attendanceRosterQuery.data, isPreviewMode, previewAttendanceMap]);

  const lessons = useMemo(() => {
    if (!isPreviewMode) {
      return lessonsQuery.data?.items ?? [];
    }
    return previewLessons.filter((l) => {
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (groupFilter && l.groupId !== groupFilter) return false;
      if (subjectFilter && l.subjectId !== subjectFilter) return false;
      return true;
    });
  }, [isPreviewMode, lessonsQuery.data, previewLessons, statusFilter, groupFilter, subjectFilter]);

  const scopedGroups: TimetableScopeGroupSummary[] = useMemo(
    () =>
      isPreviewMode
        ? PREVIEW_GROUPS
        : isStaff
          ? (groupsQuery.data?.items ?? []).map((g) => ({
              id: g.id,
              name: g.name,
              gradeLevel: g.gradeLevel,
              academicYear: g.academicYear,
            }))
          : (lessonsQuery.data?.scopedGroups ?? []),
    [groupsQuery.data?.items, isPreviewMode, isStaff, lessonsQuery.data?.scopedGroups],
  );

  const subjects = isPreviewMode ? PREVIEW_SUBJECTS : (subjectsQuery.data?.items ?? []);
  const teachersList = isPreviewMode ? PREVIEW_TEACHERS : (teachersQuery.data?.items ?? []);
  const activePeriods = useMemo(
    () =>
      (isPreviewMode ? PREVIEW_PERIODS : (periodsQuery.data?.items ?? [])).filter(
        (p) => !p.isBreak,
      ),
    [isPreviewMode, periodsQuery.data?.items],
  );

  const form = useForm<LessonFormValues, unknown, CreateLessonInput>({
    resolver: zodResolver(createLessonSchema),
    defaultValues: {
      title: '',
      lessonDate: getLocalIsoDate(),
      subjectId: '',
      groupId: '',
      teacherId: undefined,
      periodId: null,
      objectives: '',
      notes: '',
      homework: '',
      status: 'planned',
      files: [],
    },
  });

  const { fields: fileFields, append: appendFile, remove: removeFile } = useFieldArray({
    control: form.control,
    name: 'files',
  });

  const saveLessonMutation = useMutation({
    mutationFn: (input: CreateLessonInput) => {
      if (editingLesson) {
        return apiRequest<{ lesson: LessonDto }>(`/api/lessons/${editingLesson.id}`, {
          method: 'PATCH',
          body: input,
        });
      }
      return apiRequest<{ lesson: LessonDto }>('/api/lessons', {
        method: 'POST',
        body: input,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['lessons'] });
      void queryClient.invalidateQueries({ queryKey: ['lesson-attendance'] });
      void queryClient.invalidateQueries({ queryKey: ['attendance-reports'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setIsLessonModalOpen(false);
      setEditingLesson(null);
      setFormError(null);
      form.reset();
    },
  });

  const deleteLessonMutation = useMutation({
    mutationFn: (id: string) =>
      apiRequest<{ ok: boolean; id: string }>(`/api/lessons/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['lessons'] });
      void queryClient.invalidateQueries({ queryKey: ['lesson-attendance'] });
      void queryClient.invalidateQueries({ queryKey: ['attendance-reports'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setDeletingLessonId(null);
      setActionError(null);
    },
  });

  const saveAttendanceMutation = useMutation({
    mutationFn: ({ lessonId, payload }: { lessonId: string; payload: BatchAttendanceInput }) =>
      apiRequest<{ ok: boolean; count: number }>(`/api/attendance/lesson/${lessonId}`, {
        method: 'PUT',
        body: payload,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['lessons'] });
      void queryClient.invalidateQueries({ queryKey: ['lesson-attendance'] });
      void queryClient.invalidateQueries({ queryKey: ['attendance-reports'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setAttendanceLesson(null);
      setAttendanceError(null);
      setToastMessage(t('attendance.savedToast'));
      setTimeout(() => setToastMessage(null), 3500);
    },
  });

  const openCreateModal = () => {
    setEditingLesson(null);
    setFormError(null);
    form.reset({
      title: '',
      lessonDate: getLocalIsoDate(),
      subjectId: subjects[0]?.id ?? '',
      groupId: scopedGroups[0]?.id ?? '',
      teacherId: isAdmin ? teachersList[0]?.id : undefined,
      periodId: activePeriods[0]?.id ?? null,
      objectives: '',
      notes: '',
      homework: '',
      status: 'planned',
      files: [],
    });
    setIsLessonModalOpen(true);
  };

  const openEditModal = (lesson: LessonDto) => {
    setEditingLesson(lesson);
    setFormError(null);
    form.reset({
      title: lesson.title,
      lessonDate: lesson.lessonDate,
      subjectId: lesson.subjectId,
      groupId: lesson.groupId,
      teacherId: isAdmin ? lesson.teacherId : undefined,
      periodId: lesson.periodId,
      objectives: lesson.objectives ?? '',
      notes: lesson.notes ?? '',
      homework: lesson.homework ?? '',
      status: lesson.status,
      files: lesson.files.map((f) => ({
        title: f.title,
        url: f.url,
        fileType: f.fileType,
      })),
    });
    setIsLessonModalOpen(true);
  };

  const handleLessonSubmit = form.handleSubmit(async (data) => {
    setFormError(null);
    const cleanedPayload: CreateLessonInput = {
      ...data,
      periodId: data.periodId || null,
      teacherId: isAdmin ? data.teacherId : undefined,
      objectives: data.objectives?.trim() || null,
      notes: data.notes?.trim() || null,
      homework: data.homework?.trim() || null,
    };

    if (isPreviewMode) {
      const subj = subjects.find((s) => s.id === cleanedPayload.subjectId) ?? subjects[0];
      const grp = scopedGroups.find((g) => g.id === cleanedPayload.groupId) ?? scopedGroups[0];
      const tchr =
        teachersList.find((tr) => tr.id === cleanedPayload.teacherId) ?? teachersList[0];
      const prd = activePeriods.find((p) => p.id === cleanedPayload.periodId) ?? null;
      const nowIso = new Date().toISOString();
      const targetId = editingLesson?.id ?? crypto.randomUUID();

      const updatedItem: LessonDto = {
        id: targetId,
        title: cleanedPayload.title,
        lessonDate: cleanedPayload.lessonDate,
        subjectId: subj.id,
        subjectName: subj.name,
        subjectNameAr: subj.nameAr,
        subjectCode: subj.code,
        subjectColor: subj.color,
        groupId: grp.id,
        groupName: grp.name,
        teacherId: tchr.id,
        teacherName: tchr.fullName,
        periodId: prd?.id ?? null,
        periodLabel: prd?.label ?? null,
        periodLabelAr: prd?.labelAr ?? null,
        startTime: prd?.startTime ?? null,
        endTime: prd?.endTime ?? null,
        objectives: cleanedPayload.objectives ?? null,
        notes: cleanedPayload.notes ?? null,
        homework: cleanedPayload.homework ?? null,
        status: cleanedPayload.status,
        files: cleanedPayload.files.map((f) => ({
          id: crypto.randomUUID(),
          lessonId: targetId,
          title: f.title,
          url: f.url,
          fileType: f.fileType,
          createdAt: nowIso,
        })),
        attendanceSummary: editingLesson?.attendanceSummary ?? {
          totalStudents: PREVIEW_ROSTER.length,
          recorded: 0,
          present: 0,
          absent: 0,
          late: 0,
          excused: 0,
        },
        createdAt: editingLesson?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };

      setPreviewLessons((prev) =>
        editingLesson
          ? prev.map((item) => (item.id === editingLesson.id ? updatedItem : item))
          : [updatedItem, ...prev],
      );
      setIsLessonModalOpen(false);
      setEditingLesson(null);
      form.reset();
      return;
    }

    try {
      await saveLessonMutation.mutateAsync(cleanedPayload);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : t('common.error'));
    }
  });

  const handleConfirmDelete = async () => {
    if (!deletingLessonId) return;
    setActionError(null);
    if (isPreviewMode) {
      setPreviewLessons((prev) => prev.filter((item) => item.id !== deletingLessonId));
      setDeletingLessonId(null);
      return;
    }
    try {
      await deleteLessonMutation.mutateAsync(deletingLessonId);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : t('common.error'));
      setDeletingLessonId(null);
    }
  };

  const handleMarkAllPresent = () => {
    setDraftAttendance((prev) => prev.map((row) => ({ ...row, status: 'present' })));
  };

  const handleSaveAttendance = async () => {
    if (!attendanceLesson || draftAttendance.length === 0) return;
    setAttendanceError(null);

    const payload: BatchAttendanceInput = {
      records: draftAttendance.map((row) => ({
        studentId: row.studentId,
        status: row.status,
        remarks: row.remarks.trim() || null,
      })),
    };

    if (isPreviewMode) {
      const nowIso = new Date().toISOString();
      setPreviewAttendanceMap((prev) => ({
        ...prev,
        [attendanceLesson.id]: draftAttendance.map((row) => ({
          studentId: row.studentId,
          studentCode: row.studentCode,
          fullName: row.fullName,
          status: row.status,
          remarks: row.remarks.trim() || null,
          recordedAt: nowIso,
        })),
      }));

      const counts = draftAttendance.reduce(
        (acc, r) => {
          acc.recorded += 1;
          acc[r.status] += 1;
          return acc;
        },
        { recorded: 0, present: 0, absent: 0, late: 0, excused: 0 },
      );

      setPreviewLessons((prev) =>
        prev.map((l) =>
          l.id === attendanceLesson.id
            ? {
                ...l,
                attendanceSummary: {
                  totalStudents: draftAttendance.length,
                  ...counts,
                },
              }
            : l,
        ),
      );
      setAttendanceLesson(null);
      setToastMessage(t('attendance.savedToast'));
      setTimeout(() => setToastMessage(null), 3500);
      return;
    }

    try {
      await saveAttendanceMutation.mutateAsync({
        lessonId: attendanceLesson.id,
        payload,
      });
    } catch (err) {
      setAttendanceError(err instanceof ApiError ? err.message : t('common.error'));
    }
  };

  return (
    <Layout pageTitle={t('lessons.title')}>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {t('lessons.title')}
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('lessons.subtitle')}
            </p>
          </div>

          {isStaff && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors cursor-pointer self-start sm:self-auto"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t('lessons.addLesson')}
            </button>
          )}
        </div>

        {/* Feedback banners */}
        {toastMessage && (
          <div className="flex items-center gap-2 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{toastMessage}</span>
          </div>
        )}

        {(actionError || lessonsQuery.error) && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{actionError ?? t('common.error')}</span>
          </div>
        )}

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-1">
            {(['all', ...LESSON_STATUSES] as const).map((statusKey) => {
              const active = statusFilter === statusKey;
              return (
                <button
                  key={statusKey}
                  type="button"
                  onClick={() => setStatusFilter(statusKey)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {statusKey === 'all'
                    ? t('lessons.allStatuses')
                    : t(`lessons.status.${statusKey}`)}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {scopedGroups.length > 0 && (
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                aria-label={t('lessons.fields.group')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t('lessons.allGroups')}</option>
                {scopedGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            )}

            <select
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              aria-label={t('lessons.fields.subject')}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="">{t('lessons.allSubjects')}</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {isAr && s.nameAr ? s.nameAr : s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Lessons List */}
        {!isPreviewMode && lessonsQuery.isLoading ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('common.loading')}
          </div>
        ) : lessons.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center">
            <BookOpen
              className="mx-auto h-8 w-8 text-slate-400 dark:text-slate-500"
              aria-hidden="true"
            />
            <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
              {t('lessons.emptyTitle')}
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('lessons.emptyDescription')}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {lessons.map((lesson) => {
              const subjectLabel =
                isAr && lesson.subjectNameAr ? lesson.subjectNameAr : lesson.subjectName;
              const periodText = lesson.periodLabel
                ? isAr && lesson.periodLabelAr
                  ? lesson.periodLabelAr
                  : lesson.periodLabel
                : null;
              const statusVisual = getStatusVisual(lesson.status);
              const StatusIcon = statusVisual.Icon;
              const safeFiles = lesson.files.filter((f) => isSafeHttpUrl(f.url));

              return (
                <article
                  key={lesson.id}
                  className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col"
                >
                  {/* 3px Subject Accent Top Bar */}
                  <div className="h-1 w-full" style={{ backgroundColor: lesson.subjectColor }} />

                  <div className="flex flex-1 flex-col p-5 space-y-4">
                    {/* Top Row: Subject/Meta + Status */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-slate-600 dark:text-slate-400">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {subjectLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{lesson.groupName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                            {lesson.lessonDate}
                          </span>
                          {periodText && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {periodText}
                                {lesson.startTime ? ` (${lesson.startTime})` : ''}
                              </span>
                            </>
                          )}
                        </div>
                        <h3 className="mt-1.5 text-base font-bold text-slate-900 dark:text-slate-100">
                          {lesson.title}
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {lesson.teacherName}
                        </p>
                      </div>

                      <div
                        className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold ${statusVisual.textClass}`}
                      >
                        <StatusIcon className="h-4 w-4" aria-hidden="true" />
                        <span>{t(`lessons.status.${lesson.status}`)}</span>
                      </div>
                    </div>

                    {/* Objectives / Notes / Homework */}
                    {(lesson.objectives || lesson.notes || lesson.homework) && (
                      <div className="space-y-2.5 border-t border-slate-100 dark:border-slate-800 pt-3 text-sm">
                        {lesson.objectives && (
                          <div>
                            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              {t('lessons.objectivesLabel')}
                            </span>
                            <p className="mt-0.5 text-slate-700 dark:text-slate-300 whitespace-pre-line">
                              {lesson.objectives}
                            </p>
                          </div>
                        )}
                        {lesson.notes && (
                          <div>
                            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              {t('lessons.notesLabel')}
                            </span>
                            <p className="mt-0.5 text-slate-600 dark:text-slate-400 whitespace-pre-line">
                              {lesson.notes}
                            </p>
                          </div>
                        )}
                        {lesson.homework && (
                          <div className="rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/20 px-3 py-2">
                            <span className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                              {t('lessons.homeworkLabel')}
                            </span>
                            <p className="mt-0.5 text-sm text-amber-950 dark:text-amber-100 whitespace-pre-line">
                              {lesson.homework}
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Resource Links */}
                    {safeFiles.length > 0 && (
                      <div className="border-t border-slate-100 dark:border-slate-800 pt-3">
                        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-2">
                          {t('lessons.filesLabel')}
                        </div>
                        <ul className="space-y-1.5">
                          {safeFiles.map((file) => {
                            const FileIcon = getFileIcon(file.fileType);
                            return (
                              <li key={file.id}>
                                <a
                                  href={file.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-2 text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
                                >
                                  <FileIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span>{file.title}</span>
                                  <span className="text-xs text-slate-400 dark:text-slate-500">
                                    · {t(`lessons.fileTypes.${file.fileType}`)}
                                  </span>
                                  <ExternalLink
                                    className="h-3 w-3 shrink-0 text-slate-400"
                                    aria-hidden="true"
                                  />
                                </a>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    {/* Footer: Attendance Summary + Actions */}
                    <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 dark:border-slate-800 pt-3">
                      <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {lesson.attendanceSummary.recorded > 0
                          ? t('lessons.attendanceProgress', {
                              recorded: lesson.attendanceSummary.recorded,
                              total: lesson.attendanceSummary.totalStudents,
                              present:
                                lesson.attendanceSummary.present + lesson.attendanceSummary.late,
                            })
                          : t('lessons.noAttendanceYet')}
                      </span>

                      {isStaff && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setAttendanceLesson(lesson)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                          >
                            <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            {t('lessons.takeAttendance')}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(lesson)}
                            aria-label={t('common.edit')}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingLessonId(lesson.id)}
                            aria-label={t('common.delete')}
                            className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Lesson Modal */}
      {isLessonModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="my-8 w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {editingLesson ? t('lessons.editLesson') : t('lessons.addLesson')}
              </h3>
              <button
                type="button"
                onClick={() => setIsLessonModalOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleLessonSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {formError && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t('lessons.fields.title')}
                  </label>
                  <input
                    type="text"
                    {...form.register('title')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                  />
                  {form.formState.errors.title && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {form.formState.errors.title.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t('lessons.fields.lessonDate')}
                  </label>
                  <input
                    type="date"
                    {...form.register('lessonDate')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 tabular-nums focus:border-blue-500 focus:outline-none"
                  />
                  {form.formState.errors.lessonDate && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {form.formState.errors.lessonDate.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t('lessons.fields.status')}
                  </label>
                  <select
                    {...form.register('status')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    {LESSON_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {t(`lessons.status.${s}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t('lessons.fields.subject')}
                  </label>
                  <select
                    {...form.register('subjectId')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="">{t('lessons.allSubjects')}</option>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {isAr && s.nameAr ? s.nameAr : s.name}
                      </option>
                    ))}
                  </select>
                  {form.formState.errors.subjectId && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {form.formState.errors.subjectId.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t('lessons.fields.group')}
                  </label>
                  <select
                    {...form.register('groupId')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="">{t('lessons.allGroups')}</option>
                    {scopedGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                  {form.formState.errors.groupId && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {form.formState.errors.groupId.message}
                    </p>
                  )}
                </div>

                {isAdmin && (
                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t('lessons.fields.teacher')}
                    </label>
                    <select
                      {...form.register('teacherId')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {teachersList.map((tr) => (
                        <option key={tr.id} value={tr.id}>
                          {tr.fullName}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t('lessons.fields.period')}
                  </label>
                  <select
                    {...form.register('periodId', {
                      setValueAs: (value: unknown) =>
                        typeof value === 'string' && value.trim() === '' ? null : value,
                    })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    <option value="">{t('lessons.fields.noPeriod')}</option>
                    {activePeriods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {isAr && p.labelAr ? p.labelAr : p.label} ({p.startTime})
                      </option>
                    ))}
                  </select>
                  {form.formState.errors.periodId && (
                    <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                      {form.formState.errors.periodId.message}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('lessons.fields.objectives')}
                </label>
                <textarea
                  rows={2}
                  {...form.register('objectives')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('lessons.fields.notes')}
                </label>
                <textarea
                  rows={2}
                  {...form.register('notes')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('lessons.fields.homework')}
                </label>
                <textarea
                  rows={2}
                  {...form.register('homework')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>

              {/* Dynamic Resource Links */}
              <div className="space-y-2 border-t border-slate-200 dark:border-slate-800 pt-4">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      {t('lessons.fields.files')}
                    </span>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t('lessons.urlHint')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => appendFile({ title: '', url: '', fileType: 'link' })}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('lessons.addFile')}
                  </button>
                </div>

                {fileFields.map((field, index) => (
                  <div
                    key={field.id}
                    className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3 sm:grid-cols-12"
                  >
                    <div className="sm:col-span-4">
                      <input
                        type="text"
                        placeholder={t('lessons.fileTitlePlaceholder')}
                        {...form.register(`files.${index}.title`)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-5">
                      <input
                        type="url"
                        placeholder={t('lessons.fileUrlPlaceholder')}
                        {...form.register(`files.${index}.url`)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      />
                      {form.formState.errors.files?.[index]?.url && (
                        <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
                          {form.formState.errors.files[index]?.url?.message}
                        </p>
                      )}
                    </div>
                    <div className="sm:col-span-2">
                      <select
                        {...form.register(`files.${index}.fileType`)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                      >
                        {LESSON_FILE_TYPES.map((ft) => (
                          <option key={ft} value={ft}>
                            {t(`lessons.fileTypes.${ft}`)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-1 flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => removeFile(index)}
                        aria-label={t('common.delete')}
                        className="rounded-md p-1.5 text-slate-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-end gap-3 border-t border-slate-200 dark:border-slate-800 pt-4">
                <button
                  type="button"
                  onClick={() => setIsLessonModalOpen(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saveLessonMutation.isPending}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {saveLessonMutation.isPending ? t('common.saving') : t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingLessonId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-lg space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {t('lessons.deleteLesson')}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {t('lessons.confirmDeleteText')}
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeletingLessonId(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={deleteLessonMutation.isPending}
                onClick={handleConfirmDelete}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-medium text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
              >
                {t('common.confirmDelete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Attendance Modal */}
      {attendanceLesson && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="my-8 w-full max-w-3xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('attendance.modalTitle')}
                </h3>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {attendanceLesson.title} · {attendanceLesson.groupName} ·{' '}
                  <span className="tabular-nums">{attendanceLesson.lessonDate}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAttendanceLesson(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {(attendanceError || attendanceRosterQuery.error) && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{attendanceError ?? t('common.error')}</span>
                </div>
              )}

              {!isPreviewMode && attendanceRosterQuery.isLoading ? (
                <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  {t('common.loading')}
                </div>
              ) : draftAttendance.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                  {t('attendance.noStudentsInGroup')}
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-400 tabular-nums">
                      {draftAttendance.length}
                    </span>
                    <button
                      type="button"
                      onClick={handleMarkAllPresent}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('attendance.markAllPresent')}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                    {draftAttendance.map((student, idx) => (
                      <div
                        key={student.studentId}
                        className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {student.fullName}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            {student.studentCode}
                          </div>
                        </div>

                        <div className="flex flex-col gap-2 sm:items-end">
                          <div className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-1">
                            {ATTENDANCE_STATUSES.map((st) => {
                              const active = student.status === st;
                              let activeStyle =
                                'bg-blue-600 text-white';
                              if (st === 'present') activeStyle = 'bg-emerald-600 text-white';
                              else if (st === 'absent') activeStyle = 'bg-rose-600 text-white';
                              else if (st === 'late') activeStyle = 'bg-amber-600 text-white';
                              else if (st === 'excused') activeStyle = 'bg-slate-600 text-white';

                              const Icon =
                                st === 'present'
                                  ? Check
                                  : st === 'absent'
                                    ? X
                                    : st === 'late'
                                      ? Clock
                                      : ShieldCheck;

                              return (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() =>
                                    setDraftAttendance((prev) =>
                                      prev.map((row, rIdx) =>
                                        rIdx === idx ? { ...row, status: st } : row,
                                      ),
                                    )
                                  }
                                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                                    active
                                      ? activeStyle
                                      : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                                  }`}
                                >
                                  <Icon className="h-3 w-3" aria-hidden="true" />
                                  {t(`attendance.status.${st}`)}
                                </button>
                              );
                            })}
                          </div>

                          <input
                            type="text"
                            value={student.remarks}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraftAttendance((prev) =>
                                prev.map((row, rIdx) =>
                                  rIdx === idx ? { ...row, remarks: val } : row,
                                ),
                              );
                            }}
                            placeholder={t('attendance.remarksPlaceholder')}
                            className="w-full sm:w-64 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-slate-200 dark:border-slate-800 px-6 py-4">
              <button
                type="button"
                onClick={() => setAttendanceLesson(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={draftAttendance.length === 0 || saveAttendanceMutation.isPending}
                onClick={handleSaveAttendance}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {saveAttendanceMutation.isPending
                  ? t('common.saving')
                  : t('attendance.saveAttendance')}
              </button>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
