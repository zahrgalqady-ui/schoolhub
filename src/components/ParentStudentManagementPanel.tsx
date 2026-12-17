import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AuthUser,
  GroupStudentDto,
  LinkParentStudentsResponseDto,
  ParentChildLinkDto,
  ParentChildrenResponseDto,
  StudentParentsResponseDto,
} from '../../shared/schemas.ts';
import { ApiError, apiRequest } from '../lib/api.ts';
import {
  fetchAllParentUsers,
  fetchAllStudentsDirectory,
  fetchParentChildren,
  fetchStudentParents,
  filterStudentsForLinking,
  sanitizeNewStudentIdsToLink,
} from '../lib/parentStudent.ts';

interface ParentStudentManagementPanelProps {
  isPreviewMode: boolean;
  selectedParentId: string;
  onSelectParentId: (parentUserId: string) => void;
  previewParents: AuthUser[];
  previewStudents: GroupStudentDto[];
  previewLinks: Record<string, ParentChildLinkDto[]>;
  onPreviewLinkStudents: (
    parentUserId: string,
    studentIds: string[],
  ) => { addedCount: number; alreadyLinkedCount: number };
  onPreviewUnlinkStudent: (parentUserId: string, studentId: string) => void;
}

export function ParentStudentManagementPanel({
  isPreviewMode,
  selectedParentId,
  onSelectParentId,
  previewParents,
  previewStudents,
  previewLinks,
  onPreviewLinkStudents,
  onPreviewUnlinkStudent,
}: ParentStudentManagementPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [studentSearch, setStudentSearch] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [unlinkCandidate, setUnlinkCandidate] = useState<ParentChildLinkDto | null>(null);

  const parentsDirectoryQuery = useQuery<AuthUser[]>({
    queryKey: ['users', 'parents-directory'],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: fetchAllParentUsers,
  });

  const studentsDirectoryQuery = useQuery<GroupStudentDto[]>({
    queryKey: ['students', 'directory-all'],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: fetchAllStudentsDirectory,
  });

  const parentUsers = isPreviewMode ? previewParents : (parentsDirectoryQuery.data ?? []);
  const allStudents = isPreviewMode ? previewStudents : (studentsDirectoryQuery.data ?? []);

  useEffect(() => {
    if (!selectedParentId && parentUsers.length > 0) {
      onSelectParentId(parentUsers[0].id);
    } else if (
      selectedParentId &&
      parentUsers.length > 0 &&
      !parentUsers.some((p) => p.id === selectedParentId)
    ) {
      onSelectParentId(parentUsers[0].id);
    }
  }, [onSelectParentId, parentUsers, selectedParentId]);

  // Clear pending student checkboxes & unlink modal when parent selection changes
  useEffect(() => {
    setSelectedStudentIds([]);
    setUnlinkCandidate(null);
  }, [selectedParentId]);

  const linkedChildrenQuery = useQuery<ParentChildrenResponseDto>({
    queryKey: ['parent-children', selectedParentId],
    enabled: !isPreviewMode && Boolean(selectedParentId),
    staleTime: 10_000,
    queryFn: () => fetchParentChildren(selectedParentId),
  });

  const selectedParent = useMemo(
    () => parentUsers.find((p) => p.id === selectedParentId) ?? null,
    [parentUsers, selectedParentId],
  );

  const linkedChildren: ParentChildLinkDto[] = useMemo(() => {
    if (isPreviewMode) {
      return selectedParentId ? (previewLinks[selectedParentId] ?? []) : [];
    }
    return linkedChildrenQuery.data?.items ?? [];
  }, [isPreviewMode, linkedChildrenQuery.data?.items, previewLinks, selectedParentId]);

  const linkedStudentIdSet = useMemo(
    () => new Set(linkedChildren.map((child) => child.studentId)),
    [linkedChildren],
  );

  const filteredStudents = useMemo(
    () => filterStudentsForLinking(allStudents, studentSearch),
    [allStudents, studentSearch],
  );

  const selectedSet = useMemo(() => new Set(selectedStudentIds), [selectedStudentIds]);

  const invalidateRelationshipQueries = async (parentId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['parent-children', parentId] }),
      queryClient.invalidateQueries({ queryKey: ['parent-children'] }),
      queryClient.invalidateQueries({ queryKey: ['student-parents'] }),
      queryClient.invalidateQueries({ queryKey: ['users'] }),
      queryClient.invalidateQueries({ queryKey: ['students'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['timetable'] }),
      queryClient.invalidateQueries({ queryKey: ['lessons'] }),
      queryClient.invalidateQueries({ queryKey: ['attendance-reports'] }),
      queryClient.invalidateQueries({ queryKey: ['announcements'] }),
    ]);
  };

  const linkMutation = useMutation({
    mutationFn: ({ parentUserId, studentIds }: { parentUserId: string; studentIds: string[] }) =>
      apiRequest<LinkParentStudentsResponseDto>(`/api/users/${parentUserId}/children`, {
        method: 'POST',
        body: { studentIds },
      }),
    onSuccess: async (data) => {
      setSelectedStudentIds([]);
      await invalidateRelationshipQueries(data.parentUserId);
      if (data.addedCount > 0 && data.alreadyLinkedCount > 0) {
        setFeedback({
          type: 'success',
          message: t('parentLinks.linkSuccessWithExisting', {
            added: data.addedCount,
            existing: data.alreadyLinkedCount,
          }),
        });
      } else if (data.addedCount > 0) {
        setFeedback({
          type: 'success',
          message: t('parentLinks.linkSuccess', { added: data.addedCount }),
        });
      } else {
        setFeedback({
          type: 'success',
          message: t('parentLinks.linkAlreadyLinked'),
        });
      }
    },
    onError: (error) => {
      setFeedback({
        type: 'error',
        message: error instanceof ApiError ? error.message : t('common.error'),
      });
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: ({ parentUserId, studentId }: { parentUserId: string; studentId: string }) =>
      apiRequest<{ ok: boolean; parentUserId: string; studentId: string }>(
        `/api/users/${parentUserId}/children/${studentId}`,
        { method: 'DELETE' },
      ),
    onSuccess: async (data) => {
      setUnlinkCandidate(null);
      await invalidateRelationshipQueries(data.parentUserId);
      setFeedback({
        type: 'success',
        message: t('parentLinks.unlinkSuccess'),
      });
    },
    onError: (error) => {
      setUnlinkCandidate(null);
      setFeedback({
        type: 'error',
        message: error instanceof ApiError ? error.message : t('common.error'),
      });
    },
  });

  const toggleStudentSelection = (studentId: string) => {
    if (linkedStudentIdSet.has(studentId)) {
      return;
    }
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  };

  const handleLinkSelected = () => {
    setFeedback(null);
    if (!selectedParentId) {
      setFeedback({ type: 'error', message: t('parentLinks.validationSelectParent') });
      return;
    }
    const toLink = sanitizeNewStudentIdsToLink(selectedStudentIds, linkedStudentIdSet);
    if (toLink.length === 0) {
      setFeedback({ type: 'error', message: t('parentLinks.validationSelectStudents') });
      return;
    }

    if (isPreviewMode) {
      const result = onPreviewLinkStudents(selectedParentId, toLink);
      setSelectedStudentIds([]);
      setFeedback({
        type: 'success',
        message:
          result.addedCount > 0
            ? t('parentLinks.linkSuccess', { added: result.addedCount })
            : t('parentLinks.linkAlreadyLinked'),
      });
      return;
    }

    void linkMutation.mutate({ parentUserId: selectedParentId, studentIds: toLink });
  };

  const handleConfirmUnlink = () => {
    if (!unlinkCandidate || !selectedParentId) return;
    setFeedback(null);
    if (isPreviewMode) {
      onPreviewUnlinkStudent(selectedParentId, unlinkCandidate.studentId);
      setUnlinkCandidate(null);
      setFeedback({ type: 'success', message: t('parentLinks.unlinkSuccess') });
      return;
    }
    void unlinkMutation.mutate({
      parentUserId: selectedParentId,
      studentId: unlinkCandidate.studentId,
    });
  };

  return (
    <section
      id="parent-student-management"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
    >
      <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400">
            <Link2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {t('parentLinks.sectionTitle')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('parentLinks.sectionSubtitle')}
            </p>
          </div>
        </div>
        {selectedParent && (
          <div className="text-xs font-medium text-slate-600 dark:text-slate-300 tabular-nums shrink-0">
            {t('parentLinks.linkedChildrenCount', { count: linkedChildren.length })}
          </div>
        )}
      </div>

      <div className="p-6 space-y-5">
        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
              feedback.type === 'success'
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {feedback.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{feedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="rounded p-1 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
              aria-label={t('parentLinks.closeProfile')}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Select Parent + Linked Children */}
          <div className="lg:col-span-5 space-y-4">
            <div>
              <label
                htmlFor="parent-selector"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                {t('parentLinks.selectParentLabel')}
              </label>
              {!isPreviewMode && parentsDirectoryQuery.isLoading ? (
                <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
              ) : parentUsers.length === 0 ? (
                <p className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-3 text-xs text-slate-500 dark:text-slate-400">
                  {t('parentLinks.noParentsAvailable')}
                </p>
              ) : (
                <select
                  id="parent-selector"
                  value={selectedParentId}
                  onChange={(e) => {
                    setFeedback(null);
                    onSelectParentId(e.target.value);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  <option value="">{t('parentLinks.selectParentPlaceholder')}</option>
                  {parentUsers.map((parent) => (
                    <option key={parent.id} value={parent.id}>
                      {parent.fullName} (@{parent.username})
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="bg-slate-50/80 dark:bg-slate-950/40 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {t('parentLinks.linkedChildrenTitle')}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {linkedChildren.length}
                </span>
              </div>

              {!selectedParentId ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
                  {t('parentLinks.validationSelectParent')}
                </div>
              ) : !isPreviewMode && linkedChildrenQuery.isLoading ? (
                <div className="p-4 space-y-2 animate-pulse">
                  <div className="h-9 rounded bg-slate-100 dark:bg-slate-800" />
                  <div className="h-9 rounded bg-slate-100 dark:bg-slate-800" />
                </div>
              ) : !isPreviewMode && linkedChildrenQuery.isError ? (
                <div className="p-4 text-xs text-red-600 dark:text-red-400">
                  {t('common.error')}
                </div>
              ) : linkedChildren.length === 0 ? (
                <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
                  {t('parentLinks.noLinkedChildren')}
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-72 overflow-y-auto">
                  {linkedChildren.map((child) => (
                    <li
                      key={child.studentId}
                      className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                          {child.fullName}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          <span className="font-mono">{child.studentCode}</span>
                          <span aria-hidden="true" className="mx-1.5">
                            ·
                          </span>
                          <span>
                            {child.groupName ?? t('parentLinks.unassignedGroup')}
                          </span>
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!isPreviewMode && unlinkMutation.isPending}
                        onClick={() => setUnlinkCandidate(child)}
                        className="inline-flex items-center gap-1 rounded-md border border-red-200 dark:border-red-900/60 px-2.5 py-1 text-xs font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 shrink-0 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('parentLinks.unlinkButton')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Right Column: Search & Multi-Select Existing Students */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <label
                htmlFor="student-link-search"
                className="text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                {t('parentLinks.searchStudentsLabel')}
              </label>
              {selectedStudentIds.length > 0 && (
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-medium text-blue-700 dark:text-blue-400 tabular-nums">
                    {t('parentLinks.selectedCount', { count: selectedStudentIds.length })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedStudentIds([])}
                    className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 underline cursor-pointer"
                  >
                    {t('parentLinks.clearSelection')}
                  </button>
                </div>
              )}
            </div>

            <div className="relative">
              <Search
                className="h-4 w-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                aria-hidden="true"
              />
              <input
                id="student-link-search"
                type="search"
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                placeholder={t('parentLinks.searchStudentsPlaceholder')}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-9 pe-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
              />
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {!isPreviewMode && studentsDirectoryQuery.isLoading ? (
                <div className="p-4 text-xs text-slate-500">{t('common.loading')}</div>
              ) : filteredStudents.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  {allStudents.length === 0
                    ? t('groups.noStudentsAvailable')
                    : t('parentLinks.noStudentsMatch')}
                </div>
              ) : (
                filteredStudents.map((student) => {
                  const alreadyLinked = linkedStudentIdSet.has(student.id);
                  const checked = alreadyLinked || selectedSet.has(student.id);
                  return (
                    <label
                      key={student.id}
                      className={`flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors ${
                        alreadyLinked
                          ? 'bg-slate-50/70 dark:bg-slate-900/60 opacity-75 cursor-default'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          disabled={!selectedParentId || alreadyLinked}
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
                            <span className="font-mono">@{student.username}</span>
                            <span aria-hidden="true" className="mx-1.5">
                              ·
                            </span>
                            <span>{student.groupName ?? t('parentLinks.unassignedGroup')}</span>
                          </p>
                        </div>
                      </div>
                      {alreadyLinked && (
                        <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
                          {t('parentLinks.alreadyLinked')}
                        </span>
                      )}
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={
                  !selectedParentId ||
                  selectedStudentIds.length === 0 ||
                  (!isPreviewMode && linkMutation.isPending)
                }
                onClick={handleLinkSelected}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white transition-colors min-h-[40px] cursor-pointer"
              >
                <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {!isPreviewMode && linkMutation.isPending
                    ? t('parentLinks.linking')
                    : t('parentLinks.linkButton')}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Confirmation Dialog for Unlinking */}
      {unlinkCandidate && selectedParent && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unlink-confirm-title"
        >
          <div className="w-full max-w-md rounded-xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <AlertCircle
                  className="h-5 w-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <h3
                  id="unlink-confirm-title"
                  className="text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  {t('parentLinks.unlinkConfirmTitle')}
                </h3>
              </div>
              <button
                type="button"
                disabled={!isPreviewMode && unlinkMutation.isPending}
                onClick={() => setUnlinkCandidate(null)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label={t('common.cancel')}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              {t('parentLinks.unlinkConfirmBody', {
                parentName: selectedParent.fullName,
                studentName: unlinkCandidate.fullName,
              })}
            </p>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={!isPreviewMode && unlinkMutation.isPending}
                onClick={() => setUnlinkCandidate(null)}
                className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!isPreviewMode && unlinkMutation.isPending}
                onClick={handleConfirmUnlink}
                className="rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white cursor-pointer"
              >
                {!isPreviewMode && unlinkMutation.isPending
                  ? t('parentLinks.unlinking')
                  : t('parentLinks.unlinkConfirmAction')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

interface UserProfileRelationsModalProps {
  targetUser: AuthUser | null;
  studentRecord: GroupStudentDto | null;
  isPreviewMode: boolean;
  previewLinks: Record<string, ParentChildLinkDto[]>;
  previewUsers: AuthUser[];
  onClose: () => void;
  onManageParentLinks: (parentUserId: string) => void;
}

export function UserProfileRelationsModal({
  targetUser,
  studentRecord,
  isPreviewMode,
  previewLinks,
  previewUsers,
  onClose,
  onManageParentLinks,
}: UserProfileRelationsModalProps) {
  const { t } = useTranslation();

  const isParent = targetUser?.role === 'parent';
  const isStudent = targetUser?.role === 'student';

  const parentChildrenQuery = useQuery<ParentChildrenResponseDto>({
    queryKey: ['parent-children', targetUser?.id],
    enabled: !isPreviewMode && Boolean(targetUser?.id) && isParent,
    staleTime: 10_000,
    queryFn: () => fetchParentChildren(targetUser!.id),
  });

  const studentParentsQuery = useQuery<StudentParentsResponseDto>({
    queryKey: ['student-parents', studentRecord?.id],
    enabled: !isPreviewMode && Boolean(studentRecord?.id) && isStudent,
    staleTime: 10_000,
    queryFn: () => fetchStudentParents(studentRecord!.id),
  });

  const previewChildren = useMemo(() => {
    if (!isPreviewMode || !targetUser || !isParent) return [];
    return previewLinks[targetUser.id] ?? [];
  }, [isParent, isPreviewMode, previewLinks, targetUser]);

  const previewParentsForStudent = useMemo(() => {
    if (!isPreviewMode || !studentRecord || !isStudent) return [];
    const results: Array<{
      parentUserId: string;
      fullName: string;
      username: string;
      email: string;
      relationship: string;
    }> = [];
    for (const [parentId, children] of Object.entries(previewLinks)) {
      if (children.some((c) => c.studentId === studentRecord.id)) {
        const pUser = previewUsers.find((u) => u.id === parentId);
        if (pUser) {
          results.push({
            parentUserId: pUser.id,
            fullName: pUser.fullName,
            username: pUser.username,
            email: pUser.email,
            relationship: 'parent',
          });
        }
      }
    }
    return results;
  }, [isPreviewMode, isStudent, previewLinks, previewUsers, studentRecord]);

  if (!targetUser || (!isParent && !isStudent)) {
    return null;
  }

  const childrenItems = isPreviewMode
    ? previewChildren
    : (parentChildrenQuery.data?.items ?? []);
  const parentsItems = isPreviewMode
    ? previewParentsForStudent
    : (studentParentsQuery.data?.items ?? []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-relations-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2
              id="user-relations-modal-title"
              className="text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              {isParent
                ? t('parentLinks.parentProfileTitle')
                : t('parentLinks.studentProfileTitle')}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {targetUser.fullName} · <span className="font-mono">@{targetUser.username}</span>
              {isStudent && studentRecord && (
                <>
                  {' '}
                  · <span className="font-mono">{studentRecord.studentCode}</span> ·{' '}
                  {studentRecord.groupName ?? t('parentLinks.unassignedGroup')}
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label={t('parentLinks.closeProfile')}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="bg-slate-50/80 dark:bg-slate-950/40 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200">
            {isParent
              ? t('parentLinks.linkedChildrenTitle')
              : t('parentLinks.linkedParentsTitle')}
          </div>

          {isParent ? (
            !isPreviewMode && parentChildrenQuery.isLoading ? (
              <div className="p-4 text-xs text-slate-500">{t('common.loading')}</div>
            ) : !isPreviewMode && parentChildrenQuery.isError ? (
              <div className="p-4 text-xs text-red-600 dark:text-red-400">
                {t('common.error')}
              </div>
            ) : childrenItems.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
                {t('parentLinks.noLinkedChildren')}
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                {childrenItems.map((child) => (
                  <li key={child.studentId} className="px-4 py-3">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {child.fullName}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      <span className="font-mono">{child.studentCode}</span>
                      <span aria-hidden="true" className="mx-1.5">
                        ·
                      </span>
                      <span>{child.groupName ?? t('parentLinks.unassignedGroup')}</span>
                    </p>
                  </li>
                ))}
              </ul>
            )
          ) : !isPreviewMode && !studentRecord ? (
            <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
              {t('parentLinks.noLinkedParents')}
            </div>
          ) : !isPreviewMode && studentParentsQuery.isLoading ? (
            <div className="p-4 text-xs text-slate-500">{t('common.loading')}</div>
          ) : !isPreviewMode && studentParentsQuery.isError ? (
            <div className="p-4 text-xs text-red-600 dark:text-red-400">
              {t('common.error')}
            </div>
          ) : parentsItems.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400">
              {t('parentLinks.noLinkedParents')}
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
              {parentsItems.map((parent) => (
                <li key={parent.parentUserId} className="px-4 py-3">
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {parent.fullName}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    <span className="font-mono">@{parent.username}</span>
                    <span aria-hidden="true" className="mx-1.5">
                      ·
                    </span>
                    <span className="font-mono">{parent.email}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          {isParent && (
            <button
              type="button"
              onClick={() => {
                onManageParentLinks(targetUser.id);
                onClose();
              }}
              className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              {t('parentLinks.manageChildrenAction')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 dark:border-slate-700 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {t('parentLinks.closeProfile')}
          </button>
        </div>
      </div>
    </div>
  );
}
