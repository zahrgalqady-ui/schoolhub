import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  Upload,
  UserX,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import {
  adminResetUserPasswordSchema,
  adminUpdateUserSchema,
  DEFAULT_ASSIGNABLE_USER_ROLES,
  bulkImportStudentRowSchema,
  createUserSchema,
  SUPPORTED_LANGS,
  USER_ROLES,
  type AccountSettingsResponseDto,
  type AdminUserDto,
  type AdminUpdateUserInput,
  type AuthUser,
  type BackgroundJobDto,
  type BulkImportStudentRow,
  type CreateUserInput,
  type DefaultAssignableUserRole,
  type GroupDto,
  type GroupStudentDto,
  type PaginatedResponse,
  type ParentChildLinkDto,
  type SupportedLang,
  type UserAccountDetailsDto,
  type UserRole,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import {
  ParentStudentManagementPanel,
  UserProfileRelationsModal,
} from '../components/ParentStudentManagementPanel.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { ApiError, apiRequest } from '../lib/api.ts';
import { fetchAllStudentsDirectory } from '../lib/parentStudent.ts';
import { fetchAccountSettings } from '../lib/settings.ts';

const PAGE_LIMIT = 10;

type CreateUserFormValues = z.input<typeof createUserSchema>;

const INITIAL_PREVIEW_USERS: AuthUser[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    username: 'admin.preview',
    email: 'admin@schoolhub.local',
    fullName: 'Layla Al-Mansoor',
    role: 'admin',
    preferredLang: 'en',
    isActive: true,
    createdAt: '2026-09-01T08:00:00.000Z',
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    username: 't.kareem',
    email: 'kareem@schoolhub.local',
    fullName: 'Kareem Haddad',
    role: 'teacher',
    preferredLang: 'ar',
    isActive: true,
    createdAt: '2026-09-02T09:15:00.000Z',
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    username: 't.sara',
    email: 'sara@schoolhub.local',
    fullName: 'Sara Al-Nasser',
    role: 'teacher',
    preferredLang: 'en',
    isActive: true,
    createdAt: '2026-09-03T10:30:00.000Z',
  },
  {
    id: '10000000-0000-4000-8000-000000000004',
    username: 's.nour',
    email: 'nour@schoolhub.local',
    fullName: 'Nour Al-Ali',
    role: 'student',
    preferredLang: 'ar',
    isActive: true,
    createdAt: '2026-09-04T11:00:00.000Z',
  },
  {
    id: '10000000-0000-4000-8000-000000000005',
    username: 'p.salma',
    email: 'salma@schoolhub.local',
    fullName: 'Salma Al-Rashed',
    role: 'parent',
    preferredLang: 'ar',
    isActive: true,
    createdAt: '2026-09-05T12:45:00.000Z',
  },
];

export function UsersPage() {
  const { t } = useTranslation();
  const { user: currentUser, isPreviewMode, updateCurrentUser } = useAuth();
  const queryClient = useQueryClient();

  const [roleFilter, setRoleFilter] = useState<UserRole | 'all'>('all');
  const [offset, setOffset] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [targetGroupId, setTargetGroupId] = useState('');
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [previewJob, setPreviewJob] = useState<BackgroundJobDto | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [previewUsers, setPreviewUsers] = useState<AdminUserDto[]>(INITIAL_PREVIEW_USERS);
  const [selectedParentIdForLinks, setSelectedParentIdForLinks] = useState<string>('');
  const [relationsModalUser, setRelationsModalUser] = useState<AuthUser | null>(null);
  const [previewLinks, setPreviewLinks] = useState<Record<string, ParentChildLinkDto[]>>({});
  const [editingUser, setEditingUser] = useState<AdminUserDto | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPreferredLang, setEditPreferredLang] = useState<SupportedLang>('en');
  const [editIsActive, setEditIsActive] = useState(true);
  const [editEmployeeCode, setEditEmployeeCode] = useState('');
  const [editSpecialization, setEditSpecialization] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editStudentCode, setEditStudentCode] = useState('');
  const [editDateOfBirth, setEditDateOfBirth] = useState('');
  const [editGroupId, setEditGroupId] = useState('');
  const [editFormError, setEditFormError] = useState<string | null>(null);

  const [passwordModalUser, setPasswordModalUser] = useState<AdminUserDto | null>(null);
  const [resetCurrentPassword, setResetCurrentPassword] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetPasswordError, setResetPasswordError] = useState<string | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);

  const previewStudents = useMemo<GroupStudentDto[]>(
    () =>
      previewUsers
        .filter((u) => u.role === 'student')
        .map((u, idx) => ({
          id: u.id,
          userId: u.id,
          groupId: u.studentProfile?.groupId ?? null,
          groupName: u.studentProfile?.groupName ?? null,
          studentCode: u.studentProfile?.studentCode ?? `STD-${1001 + idx}`,
          dateOfBirth: u.studentProfile?.dateOfBirth ?? null,
          fullName: u.fullName,
          username: u.username,
          email: u.email,
          isActive: u.isActive,
        })),
    [previewUsers],
  );

  const previewParents = useMemo(
    () => previewUsers.filter((u) => u.role === 'parent'),
    [previewUsers],
  );

  const studentsDirectoryQuery = useQuery<GroupStudentDto[]>({
    queryKey: ['students', 'directory-all'],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: fetchAllStudentsDirectory,
  });

  const studentByUserId = useMemo(() => {
    const map = new Map<string, GroupStudentDto>();
    const source = isPreviewMode ? previewStudents : (studentsDirectoryQuery.data ?? []);
    for (const s of source) {
      map.set(s.userId, s);
    }
    return map;
  }, [isPreviewMode, previewStudents, studentsDirectoryQuery.data]);

  const usersQuery = useQuery<PaginatedResponse<AdminUserDto>>({
    queryKey: ['users', { role: roleFilter, limit: PAGE_LIMIT, offset }],
    enabled: !isPreviewMode,
    queryFn: () => {
      const params = new URLSearchParams({
        limit: String(PAGE_LIMIT),
        offset: String(offset),
      });
      if (roleFilter !== 'all') {
        params.set('role', roleFilter);
      }
      return apiRequest<PaginatedResponse<AdminUserDto>>(`/api/users?${params.toString()}`);
    },
  });

  const groupsQuery = useQuery<PaginatedResponse<GroupDto>>({
    queryKey: ['groups', 'all'],
    enabled: !isPreviewMode && (isBulkModalOpen || editingUser?.role === 'student'),
    queryFn: () => apiRequest<PaginatedResponse<GroupDto>>('/api/groups?limit=100&offset=0'),
  });

  const jobStatusQuery = useQuery<{ job: BackgroundJobDto }>({
    queryKey: ['jobs', activeJobId],
    enabled: !isPreviewMode && activeJobId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.job.status;
      return status === 'completed' || status === 'failed' ? false : 1500;
    },
    queryFn: () => apiRequest<{ job: BackgroundJobDto }>(`/api/jobs/${activeJobId!}`),
  });

  useEffect(() => {
    const status = jobStatusQuery.data?.job.status;
    if (status === 'completed') {
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    }
  }, [jobStatusQuery.data?.job.status, queryClient]);

  const accountSettingsQuery = useQuery<AccountSettingsResponseDto>({
    queryKey: ['account-settings', 'summary'],
    enabled: !isPreviewMode && currentUser?.role === 'admin',
    retry: false,
    staleTime: 30_000,
    queryFn: () => fetchAccountSettings(1, 0),
  });

  const activeAccountSettings = isPreviewMode
    ? null
    : (accountSettingsQuery.data?.settings ?? null);

  const safeDefaultUserRole: DefaultAssignableUserRole =
    activeAccountSettings &&
    (DEFAULT_ASSIGNABLE_USER_ROLES as readonly string[]).includes(
      activeAccountSettings.defaultUserRole,
    )
      ? activeAccountSettings.defaultUserRole
      : 'teacher';

  const form = useForm<CreateUserFormValues, unknown, CreateUserInput>({
    resolver: zodResolver(createUserSchema),
    defaultValues: {
      fullName: '',
      username: '',
      email: '',
      password: '',
      phone: '',
      role: 'teacher',
      preferredLang: 'en',
    },
  });

  const watchedModalRole = form.watch('role');

  const createMutation = useMutation({
    mutationFn: (input: CreateUserInput) =>
      apiRequest<{ user: AuthUser }>('/api/users', { method: 'POST', body: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
      void queryClient.invalidateQueries({ queryKey: ['teachers'] });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'recipients'] });
      form.reset({
        fullName: '',
        username: '',
        email: '',
        password: '',
        phone: '',
        role: safeDefaultUserRole,
        preferredLang: activeAccountSettings?.defaultPreferredLang ?? 'en',
      });
      setFormError(null);
      setIsModalOpen(false);
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<{ user: { id: string; isActive: boolean } }>(`/api/users/${id}/status`, {
        method: 'PATCH',
        body: { isActive },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['parent-children'] });
      void queryClient.invalidateQueries({ queryKey: ['student-parents'] });
      void queryClient.invalidateQueries({ queryKey: ['messages', 'recipients'] });
    },
  });

  const adminUpdateUserMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: AdminUpdateUserInput }) =>
      apiRequest<{ user: UserAccountDetailsDto }>(`/api/users/${id}`, {
        method: 'PATCH',
        body: payload,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['students'] });
      void queryClient.invalidateQueries({ queryKey: ['teachers'] });
      void queryClient.invalidateQueries({ queryKey: ['parent-children'] });
      void queryClient.invalidateQueries({ queryKey: ['student-parents'] });
      if (currentUser && res.user.id === currentUser.id) {
        updateCurrentUser({
          id: res.user.id,
          username: res.user.username,
          email: res.user.email,
          fullName: res.user.fullName,
          role: res.user.role,
          preferredLang: res.user.preferredLang,
          isActive: res.user.isActive,
          createdAt: res.user.createdAt,
        });
        void queryClient.invalidateQueries({ queryKey: ['auth', 'account'] });
      }
      setEditFormError(null);
      setEditingUser(null);
      setActionToast(t('users.editModal.savedSuccess'));
    },
    onError: (err) => {
      setEditFormError(err instanceof ApiError ? err.message : t('common.error'));
    },
  });

  const adminResetPasswordMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: string;
      payload: { currentPassword?: string; newPassword: string };
    }) =>
      apiRequest<{ ok: true }>(`/api/users/${id}/password`, {
        method: 'PATCH',
        body: payload,
      }),
    onSuccess: () => {
      setResetCurrentPassword('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setResetPasswordError(null);
      setPasswordModalUser(null);
      setActionToast(t('users.resetPasswordModal.savedSuccess'));
    },
    onError: (err) => {
      setResetPasswordError(err instanceof ApiError ? err.message : t('common.error'));
    },
  });

  const openEditModal = (target: AdminUserDto) => {
    setActionToast(null);
    setEditFormError(null);
    setEditingUser(target);
    setEditFullName(target.fullName);
    setEditEmail(target.email);
    setEditPreferredLang(target.preferredLang);
    setEditIsActive(target.isActive);
    setEditEmployeeCode(target.teacherProfile?.employeeCode ?? '');
    setEditSpecialization(target.teacherProfile?.specialization ?? '');
    setEditPhone(target.teacherProfile?.phone ?? '');
    setEditStudentCode(target.studentProfile?.studentCode ?? '');
    setEditDateOfBirth(target.studentProfile?.dateOfBirth ?? '');
    setEditGroupId(target.studentProfile?.groupId ?? '');
  };

  const openPasswordModal = (target: AdminUserDto) => {
    setActionToast(null);
    setResetPasswordError(null);
    setResetCurrentPassword('');
    setResetNewPassword('');
    setResetConfirmPassword('');
    setPasswordModalUser(target);
  };

  const handleEditUserSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setEditFormError(null);

    const payload: AdminUpdateUserInput = {
      fullName: editFullName,
      email: editEmail,
      preferredLang: editPreferredLang,
      isActive: editingUser.id === currentUser?.id ? undefined : editIsActive,
    };

    if (editingUser.role === 'teacher' && (editingUser.teacherProfile || isPreviewMode)) {
      if (editEmployeeCode.trim()) {
        payload.employeeCode = editEmployeeCode.trim();
      }
      payload.specialization = editSpecialization.trim() ? editSpecialization.trim() : null;
      payload.phone = editPhone.trim() ? editPhone.trim() : null;
    }

    if (editingUser.role === 'student' && (editingUser.studentProfile || isPreviewMode)) {
      if (editStudentCode.trim()) {
        payload.studentCode = editStudentCode.trim();
      }
      payload.dateOfBirth = editDateOfBirth.trim() ? editDateOfBirth.trim() : null;
      payload.groupId = editGroupId ? editGroupId : null;
    }

    const parsed = adminUpdateUserSchema.safeParse(payload);
    if (!parsed.success) {
      setEditFormError(parsed.error.issues[0]?.message ?? t('common.error'));
      return;
    }

    if (isPreviewMode) {
      const normalizedEmail = (parsed.data.email ?? editingUser.email).trim().toLowerCase();
      const duplicate = previewUsers.some(
        (u) => u.id !== editingUser.id && u.email.toLowerCase() === normalizedEmail,
      );
      if (duplicate) {
        setEditFormError('Email address is already in use');
        return;
      }

      const updatedItem: AdminUserDto = {
        ...editingUser,
        fullName: parsed.data.fullName ?? editingUser.fullName,
        email: normalizedEmail,
        preferredLang: parsed.data.preferredLang ?? editingUser.preferredLang,
        isActive: parsed.data.isActive ?? editingUser.isActive,
        teacherProfile:
          editingUser.role === 'teacher'
            ? {
                teacherId: editingUser.teacherProfile?.teacherId ?? editingUser.id,
                employeeCode:
                  parsed.data.employeeCode?.toUpperCase() ??
                  editingUser.teacherProfile?.employeeCode ??
                  'TCH-101',
                specialization:
                  parsed.data.specialization !== undefined
                    ? parsed.data.specialization
                    : (editingUser.teacherProfile?.specialization ?? null),
                phone:
                  parsed.data.phone !== undefined
                    ? parsed.data.phone
                    : (editingUser.teacherProfile?.phone ?? null),
              }
            : null,
        studentProfile:
          editingUser.role === 'student'
            ? {
                studentId: editingUser.studentProfile?.studentId ?? editingUser.id,
                studentCode:
                  parsed.data.studentCode?.toUpperCase() ??
                  editingUser.studentProfile?.studentCode ??
                  'STD-101',
                dateOfBirth:
                  parsed.data.dateOfBirth !== undefined
                    ? parsed.data.dateOfBirth
                    : (editingUser.studentProfile?.dateOfBirth ?? null),
                groupId:
                  parsed.data.groupId !== undefined
                    ? parsed.data.groupId
                    : (editingUser.studentProfile?.groupId ?? null),
                groupName: editingUser.studentProfile?.groupName ?? null,
              }
            : null,
      };

      setPreviewUsers((prev) => prev.map((u) => (u.id === updatedItem.id ? updatedItem : u)));
      if (currentUser && updatedItem.id === currentUser.id) {
        updateCurrentUser(updatedItem);
      }
      setEditingUser(null);
      setActionToast(t('users.editModal.savedSuccess'));
      return;
    }

    await adminUpdateUserMutation.mutateAsync({ id: editingUser.id, payload: parsed.data });
  };

  const handleResetPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!passwordModalUser) return;
    setResetPasswordError(null);

    const isSelf = passwordModalUser.id === currentUser?.id;
    if (isSelf && !resetCurrentPassword.trim()) {
      setResetPasswordError(t('users.resetPasswordModal.currentRequired'));
      return;
    }

    const parsed = adminResetUserPasswordSchema.safeParse({
      currentPassword: isSelf ? resetCurrentPassword : undefined,
      newPassword: resetNewPassword,
    });
    if (!parsed.success) {
      setResetPasswordError(parsed.error.issues[0]?.message ?? t('common.error'));
      return;
    }

    if (resetNewPassword !== resetConfirmPassword) {
      setResetPasswordError(t('account.passwordMismatch'));
      return;
    }

    if (isPreviewMode) {
      setResetCurrentPassword('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setPasswordModalUser(null);
      setActionToast(t('users.resetPasswordModal.savedSuccess'));
      return;
    }

    await adminResetPasswordMutation.mutateAsync({
      id: passwordModalUser.id,
      payload: parsed.data,
    });
  };

  const handleRoleChange = (nextRole: UserRole | 'all') => {
    setRoleFilter(nextRole);
    setOffset(0);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    if (isPreviewMode) {
      const candidateUsername = values.username?.trim()
        ? values.username.trim().toLowerCase()
        : values.fullName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32) || values.role;
      const candidateEmail = values.email?.trim()
        ? values.email.trim().toLowerCase()
        : `${candidateUsername}@schoolhub.local`;

      const duplicate = previewUsers.some(
        (u) =>
          u.username.toLowerCase() === candidateUsername ||
          u.email.toLowerCase() === candidateEmail,
      );
      if (duplicate) {
        setFormError('Username or email already exists');
        return;
      }
      const nextUser: AuthUser = {
        id: crypto.randomUUID(),
        username: candidateUsername,
        email: candidateEmail,
        fullName: values.fullName,
        role: values.role,
        preferredLang: values.preferredLang,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      setPreviewUsers((prev) => [nextUser, ...prev]);
      form.reset();
      setIsModalOpen(false);
      return;
    }

    try {
      await createMutation.mutateAsync(values);
    } catch (error) {
      if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError(t('common.error'));
      }
    }
  }, (errors) => {
    const firstError = Object.values(errors).find((err) => err?.message);
    setFormError(firstError?.message ? String(firstError.message) : t('common.error'));
  });

  const handleToggleStatus = (id: string, nextActive: boolean) => {
    if (isPreviewMode) {
      setPreviewUsers((prev) =>
        prev.map((row) => (row.id === id ? { ...row, isActive: nextActive } : row)),
      );
      return;
    }
    void toggleStatusMutation.mutateAsync({ id, isActive: nextActive });
  };

  const startBulkImportMutation = useMutation({
    mutationFn: (students: BulkImportStudentRow[]) =>
      apiRequest<{ jobId: string; job: BackgroundJobDto }>('/api/jobs/bulk-students', {
        method: 'POST',
        body: { students },
      }),
    onSuccess: (data) => {
      setBulkError(null);
      setActiveJobId(data.jobId);
    },
  });

  const parsedCsv = useMemo(() => {
    const lines = csvText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const valid: BulkImportStudentRow[] = [];
    let invalid = 0;

    lines.forEach((line, idx) => {
      const parts = line.split(',').map((p) => p.trim());
      if (idx === 0 && parts[0]?.toLowerCase() === 'fullname') {
        return;
      }
      const candidate = {
        fullName: parts[0] ?? '',
        username: parts[1] ?? '',
        email: parts[2] ?? '',
        password: parts[3] ?? '',
        studentCode: parts[4] ?? '',
        groupId: targetGroupId || null,
        preferredLang: 'en' as const,
      };
      const parsed = bulkImportStudentRowSchema.safeParse(candidate);
      if (parsed.success) {
        valid.push(parsed.data);
      } else {
        invalid += 1;
      }
    });

    return { valid, invalid };
  }, [csvText, targetGroupId]);

  const handleCsvFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const handleStartBulkImport = async () => {
    if (parsedCsv.valid.length === 0) return;
    setBulkError(null);
    if (isPreviewMode) {
      const addedUsers: AuthUser[] = parsedCsv.valid.map((row) => ({
        id: crypto.randomUUID(),
        username: row.username.toLowerCase(),
        email: row.email.toLowerCase(),
        fullName: row.fullName,
        role: 'student',
        preferredLang: 'en',
        isActive: true,
        createdAt: new Date().toISOString(),
      }));
      setPreviewUsers((prev) => [...addedUsers, ...prev]);
      setPreviewJob({
        id: crypto.randomUUID(),
        type: 'bulk_student_import',
        status: 'completed',
        totalItems: parsedCsv.valid.length,
        processedItems: parsedCsv.valid.length,
        result: {
          createdCount: parsedCsv.valid.length,
          skippedCount: 0,
          errors: [],
        },
        error: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    try {
      await startBulkImportMutation.mutateAsync(parsedCsv.valid);
    } catch (error) {
      setBulkError(error instanceof ApiError ? error.message : t('common.error'));
    }
  };

  const handlePreviewLinkStudents = (parentUserId: string, studentIds: string[]) => {
    const existing = previewLinks[parentUserId] ?? [];
    const existingIds = new Set(existing.map((c) => c.studentId));
    let addedCount = 0;
    let alreadyLinkedCount = 0;
    const additions: ParentChildLinkDto[] = [];

    for (const studentId of studentIds) {
      if (existingIds.has(studentId)) {
        alreadyLinkedCount += 1;
        continue;
      }
      const student = previewStudents.find((s) => s.id === studentId);
      if (!student) continue;
      addedCount += 1;
      additions.push({
        linkId: crypto.randomUUID(),
        studentId: student.id,
        userId: student.userId,
        studentCode: student.studentCode,
        fullName: student.fullName,
        username: student.username,
        email: student.email,
        groupId: student.groupId,
        groupName: student.groupName,
        relationship: 'parent',
        isActive: student.isActive,
        linkedAt: new Date().toISOString(),
      });
    }

    setPreviewLinks((prev) => ({
      ...prev,
      [parentUserId]: [...existing, ...additions],
    }));

    return { addedCount, alreadyLinkedCount };
  };

  const handlePreviewUnlinkStudent = (parentUserId: string, studentId: string) => {
    setPreviewLinks((prev) => ({
      ...prev,
      [parentUserId]: (prev[parentUserId] ?? []).filter((c) => c.studentId !== studentId),
    }));
  };

  const handleFocusParentInPanel = (parentUserId: string) => {
    setSelectedParentIdForLinks(parentUserId);
    const el = document.getElementById('parent-student-management');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const activeJob = isPreviewMode ? previewJob : (jobStatusQuery.data?.job ?? null);

  const filteredPreview =
    roleFilter === 'all' ? previewUsers : previewUsers.filter((u) => u.role === roleFilter);
  const items = isPreviewMode
    ? filteredPreview.slice(offset, offset + PAGE_LIMIT)
    : (usersQuery.data?.items ?? []);
  const total = isPreviewMode ? filteredPreview.length : (usersQuery.data?.total ?? 0);
  const fromCount = total === 0 ? 0 : offset + 1;
  const toCount = Math.min(offset + PAGE_LIMIT, total);

  return (
    <Layout pageTitle={t('users.title')}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <p className="text-sm text-slate-600 dark:text-slate-400">{t('users.subtitle')}</p>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setBulkError(null);
                setActiveJobId(null);
                setPreviewJob(null);
                setIsBulkModalOpen(true);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 px-3.5 py-2 text-sm font-medium text-slate-800 dark:text-slate-200 transition-colors whitespace-nowrap min-h-[40px] cursor-pointer"
            >
              <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('bulkImport.button')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                form.reset({
                  fullName: '',
                  username: '',
                  email: '',
                  password: '',
                  phone: '',
                  role: safeDefaultUserRole,
                  preferredLang: activeAccountSettings?.defaultPreferredLang ?? 'en',
                });
                setIsModalOpen(true);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 min-h-[40px] focus-visible:outline-2 focus-visible:outline-blue-600 cursor-pointer"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t('users.createUser')}</span>
            </button>
          </div>
        </div>

        {actionToast && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/20 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200"
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{actionToast}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionToast(null)}
              className="rounded p-1 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
              aria-label={t('common.cancel')}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {activeAccountSettings && !activeAccountSettings.accountCreationEnabled && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/20 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('settings.usersBannerDisabled')}</span>
          </div>
        )}

        {/* Segmented Role Filter */}
        <div
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800"
          role="group"
          aria-label={t('users.roleLabel')}
        >
          <button
            type="button"
            onClick={() => handleRoleChange('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              roleFilter === 'all'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            {t('users.filterAll')}
          </button>
          {USER_ROLES.map((role) => (
            <button
              key={role}
              type="button"
              onClick={() => handleRoleChange(role)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                roleFilter === role
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {t(`roles.${role}`)}
            </button>
          ))}
        </div>

        {/* Users Table */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {!isPreviewMode && usersQuery.isLoading ? (
            <div className="p-6 space-y-3 animate-pulse">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div key={idx} className="h-10 rounded bg-slate-100 dark:bg-slate-800" />
              ))}
            </div>
          ) : !isPreviewMode && usersQuery.isError ? (
            <div className="p-8 text-center space-y-3">
              <AlertCircle className="h-6 w-6 text-red-600 dark:text-red-400 mx-auto" aria-hidden="true" />
              <p className="text-sm text-slate-700 dark:text-slate-300">{t('common.error')}</p>
              <button
                type="button"
                onClick={() => void usersQuery.refetch()}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.retry')}
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('users.emptyTitle')}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t('users.emptyDescription')}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-start border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    <th className="px-4 py-3 text-start">{t('users.columns.name')}</th>
                    <th className="px-4 py-3 text-start">{t('users.columns.username')}</th>
                    <th className="px-4 py-3 text-start">{t('users.columns.email')}</th>
                    <th className="px-4 py-3 text-start">{t('users.columns.role')}</th>
                    <th className="px-4 py-3 text-start">{t('users.columns.status')}</th>
                    <th className="px-4 py-3 text-end">{t('users.columns.actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((row) => (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        <div>{row.fullName}</div>
                        {row.teacherProfile && (
                          <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                            {row.teacherProfile.employeeCode}
                            {row.teacherProfile.phone ? ` · ${row.teacherProfile.phone}` : ''}
                          </div>
                        )}
                        {row.studentProfile && (
                          <div className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                            {row.studentProfile.studentCode}
                            {row.studentProfile.groupName ? ` · ${row.studentProfile.groupName}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {row.username}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {row.email}
                      </td>
                      <td className="px-4 py-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {t(`roles.${row.role}`)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {row.isActive ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{t('users.active')}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                            <UserX className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{t('users.inactive')}</span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-end whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(row)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" aria-hidden="true" />
                            <span>{t('common.edit')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openPasswordModal(row)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <KeyRound className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {row.id === currentUser?.id
                                ? t('users.changeOwnPassword')
                                : t('users.resetPassword')}
                            </span>
                          </button>
                          {(row.role === 'parent' || row.role === 'student') && (
                            <button
                              type="button"
                              onClick={() => setRelationsModalUser(row)}
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 dark:border-blue-900/60 px-2.5 py-1 text-xs font-medium text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30 cursor-pointer"
                            >
                              {row.role === 'parent' ? (
                                <>
                                  <Users className="h-3 w-3" aria-hidden="true" />
                                  <span>{t('parentLinks.manageChildrenAction')}</span>
                                </>
                              ) : (
                                <>
                                  <Link2 className="h-3 w-3" aria-hidden="true" />
                                  <span>{t('parentLinks.viewParentsAction')}</span>
                                </>
                              )}
                            </button>
                          )}
                          {row.id !== currentUser?.id && (
                            <button
                              type="button"
                              disabled={!isPreviewMode && toggleStatusMutation.isPending}
                              onClick={() => handleToggleStatus(row.id, !row.isActive)}
                              className="rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                            >
                              {row.isActive ? t('users.deactivate') : t('users.activate')}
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

          {/* Pagination Footer */}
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

        {/* Parent-Student Relationship Management */}
        <ParentStudentManagementPanel
          isPreviewMode={isPreviewMode}
          selectedParentId={selectedParentIdForLinks}
          onSelectParentId={setSelectedParentIdForLinks}
          previewParents={previewParents}
          previewStudents={previewStudents}
          previewLinks={previewLinks}
          onPreviewLinkStudents={handlePreviewLinkStudents}
          onPreviewUnlinkStudent={handlePreviewUnlinkStudent}
        />
      </div>

      {/* Create User Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-user-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <h2
                id="create-user-title"
                className="text-lg font-semibold text-slate-900 dark:text-slate-100"
              >
                {t('users.createUser')}
              </h2>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label={t('users.cancel')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {activeAccountSettings &&
              (!activeAccountSettings.accountCreationEnabled ||
                !activeAccountSettings.roleCreationEnabled[watchedModalRole ?? 'teacher']) && (
                <div
                  role="status"
                  className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200"
                >
                  {!activeAccountSettings.accountCreationEnabled
                    ? t('settings.usersBannerDisabled')
                    : t('settings.usersBannerRoleDisabled', {
                        role: t(`roles.${watchedModalRole ?? 'teacher'}`),
                      })}
                </div>
              )}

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
                  htmlFor="user-fullname"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('auth.fullNameLabel')}
                </label>
                <input
                  id="user-fullname"
                  type="text"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('fullName')}
                />
                {form.formState.errors.fullName && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.fullName.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="user-username"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.usernameLabel')}
                  </label>
                  <input
                    id="user-username"
                    type="text"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('username')}
                  />
                  {form.formState.errors.username && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {form.formState.errors.username.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="user-role"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('users.roleLabel')}
                  </label>
                  <select
                    id="user-role"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('role')}
                  >
                    {USER_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {t(`roles.${role}`)}
                      </option>
                    ))}
                  </select>
                  {form.formState.errors.role && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {form.formState.errors.role.message}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="user-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('auth.emailLabel')}
                </label>
                <input
                  id="user-email"
                  type="email"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('email')}
                />
                {form.formState.errors.email && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.email.message}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="user-phone"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('teachers.phoneLabel')}
                </label>
                <input
                  id="user-phone"
                  type="tel"
                  placeholder={t('teachers.phonePlaceholder')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  {...form.register('phone')}
                />
                {form.formState.errors.phone && (
                  <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                    {form.formState.errors.phone.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="user-password"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.passwordLabel')}
                  </label>
                  <input
                    id="user-password"
                    type="password"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('password')}
                  />
                  {form.formState.errors.password && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {form.formState.errors.password.message}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="user-lang"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('users.langLabel')}
                  </label>
                  <select
                    id="user-lang"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    {...form.register('preferredLang')}
                  >
                    {SUPPORTED_LANGS.map((lang) => (
                      <option key={lang} value={lang}>
                        {t(`lang.${lang}`)}
                      </option>
                    ))}
                  </select>
                  {form.formState.errors.preferredLang && (
                    <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                      {form.formState.errors.preferredLang.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('users.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && createMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && createMutation.isPending
                    ? t('users.creating')
                    : t('users.createUser')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Student CSV Import Modal */}
      {isBulkModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="my-8 w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-6 py-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('bulkImport.title')}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {t('bulkImport.subtitle')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkModalOpen(false)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              {bulkError && (
                <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-sm text-rose-800 dark:text-rose-200">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{bulkError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('bulkImport.targetGroup')}
                </label>
                <select
                  value={targetGroupId}
                  onChange={(e) => setTargetGroupId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">{t('bulkImport.noGroup')}</option>
                  {(groupsQuery.data?.items ?? []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-4 space-y-2">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  تحميل قوالب إكسل المعتمدة (Download Excel Templates)
                </p>
                <div className="flex flex-wrap gap-2">
                  <a
                    href="/api/excel/templates/complete"
                    className="inline-flex items-center gap-1.5 rounded-md border border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 px-3 py-1.5 text-xs font-medium text-blue-800 dark:text-blue-200 hover:bg-blue-100 transition-colors"
                  >
                    <span>القالب الشامل (Complete Template)</span>
                  </a>
                  <a
                    href="/api/excel/templates/admin"
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    <span>قالب المديرين (Admin)</span>
                  </a>
                  <a
                    href="/api/excel/templates/teachers"
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    <span>قالب المعلمين (Teacher)</span>
                  </a>
                  <a
                    href="/api/excel/templates/parents"
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    <span>قالب أولياء الأمور (Parent)</span>
                  </a>
                  <a
                    href="/api/excel/templates/students"
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 transition-colors"
                  >
                    <span>قالب الطلاب (Student)</span>
                  </a>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('bulkImport.uploadFile')}</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileUpload}
                    className="sr-only"
                  />
                </label>

                <button
                  type="button"
                  onClick={() =>
                    setCsvText(
                      [
                        'fullName,username,email,password,studentCode',
                        'Zaid Al-Harbi,zaid.harbi,zaid@schoolhub.edu,Pass1234!,STU-2101',
                        'Maha Al-Dossary,maha.dossary,maha@schoolhub.edu,Pass1234!,STU-2102',
                      ].join('\n'),
                    )
                  }
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  {t('bulkImport.loadSample')}
                </button>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t('bulkImport.csvLabel')}
                </label>
                <textarea
                  rows={6}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder="fullName,username,email,password,studentCode"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono text-xs text-slate-900 dark:text-slate-100"
                />
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {t('bulkImport.parsedCount', {
                    count: parsedCsv.valid.length,
                    invalid: parsedCsv.invalid,
                  })}
                </p>
              </div>

              {activeJob && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-slate-900 dark:text-slate-100">
                      {t(`bulkImport.jobStatus.${activeJob.status}`)}
                    </span>
                    <span className="text-slate-600 dark:text-slate-400 tabular-nums">
                      {t('bulkImport.progress', {
                        processed: activeJob.processedItems,
                        total: activeJob.totalItems,
                      })}
                    </span>
                  </div>
                  {activeJob.result && (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {t('bulkImport.summary', {
                          created: activeJob.result.createdCount,
                          skipped: activeJob.result.skippedCount,
                        })}
                      </p>
                      {activeJob.result.errors.length > 0 && (
                        <ul className="text-xs text-rose-600 dark:text-rose-400 list-disc ps-4 space-y-0.5 max-h-24 overflow-y-auto">
                          {activeJob.result.errors.map((err, i) => (
                            <li key={i}>{err}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                  {activeJob.error && (
                    <p className="text-xs text-rose-600 dark:text-rose-400">{activeJob.error}</p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 border-t border-slate-200 dark:border-slate-800 pt-4">
                <button
                  type="button"
                  onClick={() => setIsBulkModalOpen(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={parsedCsv.valid.length === 0 || startBulkImportMutation.isPending}
                  onClick={handleStartBulkImport}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
                >
                  {startBulkImportMutation.isPending
                    ? t('bulkImport.starting')
                    : t('bulkImport.startImport')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <UserProfileRelationsModal
        targetUser={relationsModalUser}
        studentRecord={
          relationsModalUser?.role === 'student'
            ? (studentByUserId.get(relationsModalUser.id) ?? null)
            : null
        }
        isPreviewMode={isPreviewMode}
        previewLinks={previewLinks}
        previewUsers={previewUsers}
        onClose={() => setRelationsModalUser(null)}
        onManageParentLinks={handleFocusParentInPanel}
      />

      {/* Admin Edit User Modal */}
      {editingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-user-title"
        >
          <div className="my-8 w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2
                  id="edit-user-title"
                  className="text-lg font-semibold text-slate-900 dark:text-slate-100"
                >
                  {t('users.editModal.title')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono">{editingUser.username}</span> ·{' '}
                  {t(`roles.${editingUser.role}`)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label={t('users.cancel')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {editFormError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-200"
              >
                {editFormError}
              </div>
            )}

            <form onSubmit={(e) => void handleEditUserSubmit(e)} className="space-y-3.5" noValidate>
              <div>
                <label
                  htmlFor="edit-user-fullname"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('auth.fullNameLabel')}
                </label>
                <input
                  id="edit-user-fullname"
                  type="text"
                  value={editFullName}
                  onChange={(e) => setEditFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="edit-user-email"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('auth.emailLabel')}
                  </label>
                  <input
                    id="edit-user-email"
                    type="email"
                    value={editEmail}
                    onChange={(e) => setEditEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  />
                </div>

                <div>
                  <label
                    htmlFor="edit-user-lang"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('users.langLabel')}
                  </label>
                  <select
                    id="edit-user-lang"
                    value={editPreferredLang}
                    onChange={(e) => setEditPreferredLang(e.target.value as SupportedLang)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  >
                    {SUPPORTED_LANGS.map((lang) => (
                      <option key={lang} value={lang}>
                        {t(`lang.${lang}`)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {editingUser.role === 'teacher' && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-3">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {t('users.editModal.teacherProfileHeading')}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                        value={editEmployeeCode}
                        onChange={(e) => setEditEmployeeCode(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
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
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        placeholder={t('teachers.phonePlaceholder')}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="edit-teacher-specialization"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      {t('teachers.specializationLabel')}
                    </label>
                    <input
                      id="edit-teacher-specialization"
                      type="text"
                      value={editSpecialization}
                      onChange={(e) => setEditSpecialization(e.target.value)}
                      placeholder={t('teachers.specializationPlaceholder')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    />
                  </div>
                </div>
              )}

              {editingUser.role === 'student' && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 space-y-3">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {t('users.editModal.studentProfileHeading')}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="edit-student-code"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        {t('account.studentCodeLabel')}
                      </label>
                      <input
                        id="edit-student-code"
                        type="text"
                        value={editStudentCode}
                        onChange={(e) => setEditStudentCode(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-student-dob"
                        className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                      >
                        {t('account.dateOfBirthLabel')}
                      </label>
                      <input
                        id="edit-student-dob"
                        type="date"
                        value={editDateOfBirth}
                        onChange={(e) => setEditDateOfBirth(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="edit-student-group"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                    >
                      {t('parentLinks.groupLabel')}
                    </label>
                    <select
                      id="edit-student-group"
                      value={editGroupId}
                      onChange={(e) => setEditGroupId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      <option value="">{t('parentLinks.unassignedGroup')}</option>
                      {(groupsQuery.data?.items ?? []).map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {editingUser.id !== currentUser?.id && (
                <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={editIsActive}
                    onChange={(e) => setEditIsActive(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                  />
                  <span>{t('users.editModal.activeCheckboxLabel')}</span>
                </label>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && adminUpdateUserMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && adminUpdateUserMutation.isPending
                    ? t('common.saving')
                    : t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Reset / Change User Password Modal */}
      {passwordModalUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-password-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2
                  id="reset-password-title"
                  className="text-lg font-semibold text-slate-900 dark:text-slate-100"
                >
                  {passwordModalUser.id === currentUser?.id
                    ? t('account.changePasswordTitle')
                    : t('users.resetPasswordModal.title')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {passwordModalUser.fullName} (
                  <span className="font-mono">{passwordModalUser.username}</span>)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPasswordModalUser(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label={t('common.cancel')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {passwordModalUser.id !== currentUser?.id && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/20 p-3 text-xs text-amber-900 dark:text-amber-200">
                {t('users.resetPasswordModal.sessionsNotice')}
              </div>
            )}

            {resetPasswordError && (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-200"
              >
                {resetPasswordError}
              </div>
            )}

            <form
              onSubmit={(e) => void handleResetPasswordSubmit(e)}
              className="space-y-3.5"
              noValidate
            >
              {passwordModalUser.id === currentUser?.id && (
                <div>
                  <label
                    htmlFor="admin-self-current-password"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                  >
                    {t('account.currentPasswordLabel')}
                  </label>
                  <input
                    id="admin-self-current-password"
                    type="password"
                    autoComplete="current-password"
                    value={resetCurrentPassword}
                    onChange={(e) => setResetCurrentPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="admin-reset-new-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('account.newPasswordLabel')}
                </label>
                <input
                  id="admin-reset-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={resetNewPassword}
                  onChange={(e) => setResetNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div>
                <label
                  htmlFor="admin-reset-confirm-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  {t('account.confirmPasswordLabel')}
                </label>
                <input
                  id="admin-reset-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setPasswordModalUser(null)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!isPreviewMode && adminResetPasswordMutation.isPending}
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white"
                >
                  {!isPreviewMode && adminResetPasswordMutation.isPending
                    ? t('common.saving')
                    : passwordModalUser.id === currentUser?.id
                      ? t('account.savePasswordButton')
                      : t('users.resetPasswordModal.submitButton')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Layout>
  );
}
