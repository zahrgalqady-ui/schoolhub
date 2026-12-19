import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  BarChart3,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Database,
  LayoutGrid,
  Mail,
  Megaphone,
  RefreshCw,
  ShieldCheck,
  Unplug,
  XCircle,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  USER_ROLES,
  type DashboardSummaryDto,
  type DbHealthResponse,
  type EduPageLiveBarResponseDto,
  type ParentChildrenResponseDto,
  type StudentParentsResponseDto,
} from '../../shared/schemas.ts';
import { EduPageAlertBanners } from '../components/EduPageAlertBanners.tsx';
import { EduPageLiveTimetableBar } from '../components/EduPageLiveTimetableBar.tsx';
import { EduPageServicesGrid } from '../components/EduPageServicesGrid.tsx';
import { Layout } from '../components/Layout.tsx';
import { StudentResultsAnalytics } from '../components/StudentResultsAnalytics.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';
import { fetchParentChildren, fetchStudentParents } from '../lib/parentStudent.ts';

function buildPreviewDashboard(role: DashboardSummaryDto['role']): DashboardSummaryDto {
  return {
    role,
    todayDay: 'thu',
    stats: {
      groupsCount: role === 'student' ? 1 : 2,
      teachersCount: 6,
      studentsCount: role === 'parent' ? 2 : 24,
      lessonsCount: role === 'teacher' ? 6 : 14,
      unreadMessages: 1,
      unreadNotifications: 2,
      attendanceRate: 94,
    },
    todaySchedule: [
      {
        id: 't-1',
        day: 'thu',
        periodLabel: 'Period 1',
        periodLabelAr: 'الحصة الأولى',
        startTime: '08:00',
        endTime: '08:45',
        subjectName: 'Mathematics',
        subjectNameAr: 'الرياضيات',
        subjectColor: '#2563EB',
        groupName: 'Grade 10 - Section A',
        teacherName: 'Layla Hassan',
        roomName: 'Room 101',
      },
      {
        id: 't-2',
        day: 'thu',
        periodLabel: 'Period 2',
        periodLabelAr: 'الحصة الثانية',
        startTime: '08:50',
        endTime: '09:35',
        subjectName: 'Physics',
        subjectNameAr: 'الفيزياء',
        subjectColor: '#059669',
        groupName: 'Grade 10 - Section A',
        teacherName: 'Omar Mansour',
        roomName: 'Science Lab',
      },
    ],
    recentAnnouncements: [
      {
        id: 'a-1',
        authorId: '1',
        authorName: 'Layla Al-Mansoor',
        authorRole: 'admin',
        groupId: null,
        groupName: null,
        title: 'Midterm Assessment Week Guidelines',
        body: 'Midterm assessments begin Sunday next week. Please check the updated schedule.',
        createdAt: '2026-12-10T09:00:00.000Z',
      },
    ],
    upcomingHomework: [
      {
        id: 'h-1',
        title: 'Quadratic Equations & Factoring',
        lessonDate: '2026-12-10',
        subjectName: 'Mathematics',
        subjectNameAr: 'الرياضيات',
        subjectColor: '#2563EB',
        groupName: 'Grade 10 - Section A',
        homework: 'Complete exercises 1–12 on page 84 before next session.',
      },
    ],
    recentJobs: [],
  };
}

export function DashboardPage() {
  const { t, i18n } = useTranslation();
  const isAr = i18n.language === 'ar';
  const queryClient = useQueryClient();
  const { user, isPreviewMode, enterPreview } = useAuth();

  const healthQuery = useQuery<DbHealthResponse>({
    queryKey: ['health', 'db'],
    queryFn: () => apiRequest<DbHealthResponse>('/api/health/db'),
    retry: false,
    staleTime: 15_000,
  });

  const dashboardQuery = useQuery<DashboardSummaryDto>({
    queryKey: ['dashboard', user?.role],
    enabled: !isPreviewMode && Boolean(user),
    staleTime: 15_000,
    queryFn: () => apiRequest<DashboardSummaryDto>('/api/dashboard'),
  });

  const parentChildrenQuery = useQuery<ParentChildrenResponseDto>({
    queryKey: ['parent-children', user?.id],
    enabled: !isPreviewMode && Boolean(user?.id) && user?.role === 'parent',
    staleTime: 15_000,
    queryFn: () => fetchParentChildren(user!.id),
  });

  const studentParentsQuery = useQuery<StudentParentsResponseDto>({
    queryKey: ['student-parents', user?.id],
    enabled: !isPreviewMode && Boolean(user?.id) && user?.role === 'student',
    staleTime: 15_000,
    queryFn: () => fetchStudentParents(user!.id),
  });

  const edupageLiveBarQuery = useQuery<EduPageLiveBarResponseDto>({
    queryKey: ['edupage', 'live-bar', user?.role],
    enabled: !isPreviewMode && Boolean(user),
    staleTime: 15_000,
    queryFn: () => apiRequest<EduPageLiveBarResponseDto>('/api/edupage/live-bar'),
  });

  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'services' | 'analytics'>('services');
  const [requestedModal, setRequestedModal] = useState<string | null>(null);

  const toggleConnectionMutation = useMutation({
    mutationFn: (detached: boolean) =>
      apiRequest<{ ok: boolean; detached: boolean; reason?: string }>('/api/health/db/connection', {
        method: 'POST',
        body: { detached },
      }),
    onSuccess: (result) => {
      if (!result.ok && result.reason) {
        setReconnectNotice(result.reason);
      } else {
        setReconnectNotice(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['health', 'db'] });
    },
  });

  const summary: DashboardSummaryDto = useMemo(
    () =>
      isPreviewMode && user
        ? buildPreviewDashboard(user.role)
        : (dashboardQuery.data ?? {
            role: user?.role ?? 'student',
            todayDay: 'mon',
            stats: {
              groupsCount: 0,
              teachersCount: 0,
              studentsCount: 0,
              lessonsCount: 0,
              unreadMessages: 0,
              unreadNotifications: 0,
              attendanceRate: null,
            },
            todaySchedule: [],
            recentAnnouncements: [],
            upcomingHomework: [],
            recentJobs: [],
          }),
    [dashboardQuery.data, isPreviewMode, user],
  );

  const formattedDate = useMemo(() => {
    if (!user) return '';
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
    }).format(new Date(user.createdAt));
  }, [user]);

  const kpiCards = useMemo(
    () => [
      ...(user?.role === 'admin' || user?.role === 'teacher'
        ? [
            {
              label: t('dashboard.kpi.groups'),
              value: String(summary.stats.groupsCount),
              tone: 'text-slate-900 dark:text-slate-100',
            },
            {
              label: t('dashboard.kpi.students'),
              value: String(summary.stats.studentsCount),
              tone: 'text-slate-900 dark:text-slate-100',
            },
          ]
        : []),
      {
        label: t('dashboard.kpi.lessons'),
        value: String(summary.stats.lessonsCount),
        tone: 'text-slate-900 dark:text-slate-100',
      },
      {
        label: t('dashboard.kpi.attendanceRate'),
        value: summary.stats.attendanceRate !== null ? `${summary.stats.attendanceRate}%` : '—',
        tone: 'text-emerald-700 dark:text-emerald-400',
      },
      {
        label: t('dashboard.kpi.unreadMessages'),
        value: String(summary.stats.unreadMessages),
        tone: 'text-blue-700 dark:text-blue-400',
      },
    ],
    [summary.stats, t, user?.role],
  );

  if (!user) {
    return null;
  }

  const isDetached = healthQuery.data?.detached === true;

  return (
    <Layout pageTitle={t('dashboard.title')}>
      <div className="space-y-6">
        {/* Welcome + Preview Role Switcher */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {t('dashboard.welcome', { name: user.fullName })}
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              <span>{t(`roles.${user.role}`)}</span>
              <span aria-hidden="true" className="mx-2">
                ·
              </span>
              <span className="font-mono">{user.email}</span>
              {isPreviewMode && (
                <>
                  <span aria-hidden="true" className="mx-2">
                    ·
                  </span>
                  <span>{t('dashboard.previewBanner')}</span>
                </>
              )}
            </p>
          </div>

          {isPreviewMode && (
            <div className="flex flex-col sm:items-end gap-1.5 shrink-0">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {t('dashboard.switchRoleLabel')}
              </span>
              <div
                className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800"
                role="group"
                aria-label={t('dashboard.switchRoleLabel')}
              >
                {USER_ROLES.map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => enterPreview(role)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      user.role === role
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {t(`roles.${role}`)}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* EduPage Live Timetable Today Bar */}
        <EduPageLiveTimetableBar
          slots={edupageLiveBarQuery.data?.slots}
          isLoading={edupageLiveBarQuery.isLoading}
          isPreviewMode={isPreviewMode}
          academicYearName={edupageLiveBarQuery.data?.academicYearName}
        />

        {/* EduPage Alert Banners (Unpaid invoice & New school year transition) */}
        <EduPageAlertBanners
          isPreviewMode={isPreviewMode}
          liveData={edupageLiveBarQuery.data}
          onOpenPayments={() => {
            setActiveTab('services');
            setRequestedModal('payments');
          }}
        />

        {/* View Mode Navigation Tabs: EduPage Services (25 Modules) vs Academic Analytics */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div
            className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-800 text-xs font-semibold"
            role="tablist"
            aria-label={t('edupage.modulesTitle')}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'services'}
              onClick={() => setActiveTab('services')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg transition-all cursor-pointer ${
                activeTab === 'services'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs font-bold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <LayoutGrid className="h-4 w-4" />
              <span>{t('edupage.tabServices')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'analytics'}
              onClick={() => setActiveTab('analytics')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg transition-all cursor-pointer ${
                activeTab === 'analytics'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-xs font-bold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <BarChart3 className="h-4 w-4" />
              <span>{t('edupage.tabAnalytics')}</span>
            </button>
          </div>

          <div className="text-xs text-slate-500 dark:text-slate-400">
            {activeTab === 'services'
              ? t('edupage.modulesSubtitle')
              : `${t('dashboard.title')} · ${t(`days.${summary.todayDay}`)}`}
          </div>
        </div>

        {activeTab === 'services' ? (
          <EduPageServicesGrid
            unreadMessagesCount={summary.stats.unreadMessages}
            requestedModal={requestedModal}
            onRequestedModalHandled={() => setRequestedModal(null)}
          />
        ) : (
          <div className="space-y-6">

        {/* Student Results Analytics by Stage & Class Group */}
        <StudentResultsAnalytics />

        {/* Role-specific KPI Row */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          {kpiCards.map((card) => (
            <div
              key={card.label}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5"
            >
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {card.label}
              </div>
              <div className={`mt-2 text-2xl font-bold tabular-nums ${card.tone}`}>
                {card.value}
              </div>
            </div>
          ))}
        </section>

        {/* Today's Schedule + Recent Announcements */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <CalendarDays
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('dashboard.widgets.todaySchedule')} · {t(`days.${summary.todayDay}`)}
                </h3>
              </div>
              <Link
                to="/timetable"
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                {t('dashboard.widgets.viewTimetable')}
              </Link>
            </div>

            {summary.todaySchedule.length === 0 ? (
              <p className="py-6 text-sm text-slate-500 dark:text-slate-400 text-center">
                {t('dashboard.widgets.noClassesToday')}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {summary.todaySchedule.map((item) => (
                  <div key={item.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.subjectColor }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {isAr && item.subjectNameAr ? item.subjectNameAr : item.subjectName}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {item.groupName} · {item.teacherName} · {item.roomName}
                        </div>
                      </div>
                    </div>
                    <div className="text-end shrink-0">
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        {isAr && item.periodLabelAr ? item.periodLabelAr : item.periodLabel}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {item.startTime}–{item.endTime}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Megaphone
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('dashboard.widgets.recentAnnouncements')}
                </h3>
              </div>
              <Link
                to="/messages"
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                {t('dashboard.widgets.viewAllNotices')}
              </Link>
            </div>

            {summary.recentAnnouncements.length === 0 ? (
              <p className="py-6 text-sm text-slate-500 dark:text-slate-400 text-center">
                {t('dashboard.widgets.noAnnouncements')}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {summary.recentAnnouncements.map((ann) => (
                  <div key={ann.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-blue-700 dark:text-blue-400">
                        {ann.groupName ?? t('announcements.schoolWide')}
                      </span>
                      <span className="tabular-nums">
                        {new Date(ann.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {ann.title}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                      {ann.body}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Homework Widget */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <BookOpen
                className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0"
                aria-hidden="true"
              />
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('dashboard.widgets.upcomingHomework')}
              </h3>
            </div>
            <Link
              to="/lessons"
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              {t('dashboard.widgets.viewLessons')}
            </Link>
          </div>

          {summary.upcomingHomework.length === 0 ? (
            <p className="py-4 text-sm text-slate-500 dark:text-slate-400 text-center">
              {t('dashboard.widgets.noHomework')}
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {summary.upcomingHomework.map((hw) => (
                <div
                  key={hw.id}
                  className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30"
                >
                  <div className="h-1 w-full" style={{ backgroundColor: hw.subjectColor }} />
                  <div className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>
                        {isAr && hw.subjectNameAr ? hw.subjectNameAr : hw.subjectName} ·{' '}
                        {hw.groupName}
                      </span>
                      <span className="tabular-nums">{hw.lessonDate}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {hw.title}
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 line-clamp-2">
                      {hw.homework}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Account Details & DB Health */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center gap-2.5">
              <ShieldCheck
                className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0"
                aria-hidden="true"
              />
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t('dashboard.accountDetails')}
              </h3>
            </div>

            <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">{t('dashboard.username')}</dt>
                <dd className="font-mono font-medium text-slate-900 dark:text-slate-100">
                  {user.username}
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">{t('dashboard.email')}</dt>
                <dd className="font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                  {user.email}
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">{t('dashboard.language')}</dt>
                <dd className="font-medium text-slate-900 dark:text-slate-100">
                  {t(`lang.${user.preferredLang}`)}
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">
                  {t('dashboard.memberSince')}
                </dt>
                <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formattedDate}
                </dd>
              </div>
            </dl>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">
                {t('dashboard.roleScope')}
              </p>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                {t(`dashboard.scopes.${user.role}`)}
              </p>
            </div>

            {user.role === 'parent' && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {t('parentLinks.linkedChildrenTitle')}
                </p>
                {isPreviewMode ? (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 px-3.5 py-2.5 text-xs">
                    <p className="font-medium text-slate-900 dark:text-slate-100">Nour Al-Ali</p>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                      STD-1001 · Grade 10 - Section A
                    </p>
                  </div>
                ) : parentChildrenQuery.isLoading ? (
                  <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
                ) : (parentChildrenQuery.data?.items ?? []).length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('parentLinks.noLinkedChildren')}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {(parentChildrenQuery.data?.items ?? []).map((child) => (
                      <li
                        key={child.studentId}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 px-3.5 py-2.5 text-xs"
                      >
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {child.fullName}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                          <span className="font-mono">{child.studentCode}</span>
                          <span aria-hidden="true" className="mx-1.5">
                            ·
                          </span>
                          <span>{child.groupName ?? t('parentLinks.unassignedGroup')}</span>
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {user.role === 'student' && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  {t('parentLinks.linkedParentsTitle')}
                </p>
                {isPreviewMode ? (
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 px-3.5 py-2.5 text-xs">
                    <p className="font-medium text-slate-900 dark:text-slate-100">Salma Al-Rashed</p>
                    <p className="text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                      @p.salma · salma@schoolhub.local
                    </p>
                  </div>
                ) : studentParentsQuery.isLoading ? (
                  <div className="h-10 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
                ) : (studentParentsQuery.data?.items ?? []).length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t('parentLinks.noLinkedParents')}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {(studentParentsQuery.data?.items ?? []).map((parent) => (
                      <li
                        key={parent.parentUserId}
                        className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 px-3.5 py-2.5 text-xs"
                      >
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {parent.fullName}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                          @{parent.username} · {parent.email}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <Database
                  className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t('dashboard.dbHealthTitle')}
                </h3>
              </div>

              <button
                type="button"
                onClick={() => void healthQuery.refetch()}
                disabled={healthQuery.isFetching}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 min-h-[36px] focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${healthQuery.isFetching ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{t('dashboard.refreshHealth')}</span>
              </button>
            </div>

            {healthQuery.isLoading ? (
              <div className="space-y-3 animate-pulse">
                <div className="h-8 rounded bg-slate-100 dark:bg-slate-800" />
                <div className="h-8 rounded bg-slate-100 dark:bg-slate-800" />
                <div className="h-8 rounded bg-slate-100 dark:bg-slate-800" />
              </div>
            ) : healthQuery.data?.ok ? (
              <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">PostgreSQL</dt>
                  <dd className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{t('dashboard.dbConnected')}</span>
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">{t('dashboard.latency')}</dt>
                  <dd className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                    {healthQuery.data.latencyMs} ms
                  </dd>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <dt className="text-slate-500 dark:text-slate-400">
                    {t('dashboard.checkedAt')}
                  </dt>
                  <dd className="font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                    {new Date(healthQuery.data.timestamp).toLocaleTimeString()}
                  </dd>
                </div>
              </dl>
            ) : isDetached ? (
              <div className="space-y-4">
                <dl className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400">PostgreSQL</dt>
                    <dd className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                      <Unplug className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{t('dashboard.dbDetached')}</span>
                    </dd>
                  </div>
                  <div className="py-3 flex items-center justify-between gap-4">
                    <dt className="text-slate-500 dark:text-slate-400">
                      {t('dashboard.checkedAt')}
                    </dt>
                    <dd className="font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300">
                      {healthQuery.data
                        ? new Date(healthQuery.data.timestamp).toLocaleTimeString()
                        : '—'}
                    </dd>
                  </div>
                </dl>
                {reconnectNotice && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{reconnectNotice}</span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={toggleConnectionMutation.isPending}
                  onClick={() => void toggleConnectionMutation.mutateAsync(false)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  {t('auth.reconnectDb')}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-sm text-red-700 dark:text-red-400 py-4">
                <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('dashboard.dbDisconnected')}</span>
              </div>
            )}
          </section>
        </div>
        </div>
        )}
      </div>
    </Layout>
  );
}
