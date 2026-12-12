import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  ClipboardCheck,
  Clock,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AttendanceReportResponseDto,
  AttendanceStatus,
} from '../../shared/schemas.ts';
import { Layout } from '../components/Layout.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import { apiRequest } from '../lib/api.ts';

const PREVIEW_REPORT: AttendanceReportResponseDto = {
  scopedGroups: [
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
  ],
  summary: [
    {
      studentId: '92000000-0000-4000-8000-000000000001',
      studentCode: 'STU-1001',
      studentName: 'Youssef Kareem',
      groupId: '20000000-0000-4000-8000-000000000001',
      groupName: 'Grade 10 - Section A',
      totalLessons: 12,
      present: 11,
      absent: 0,
      late: 1,
      excused: 0,
      attendanceRate: 100,
    },
    {
      studentId: '92000000-0000-4000-8000-000000000002',
      studentCode: 'STU-1002',
      studentName: 'Noura Al-Qahtani',
      groupId: '20000000-0000-4000-8000-000000000001',
      groupName: 'Grade 10 - Section A',
      totalLessons: 12,
      present: 10,
      absent: 1,
      late: 0,
      excused: 1,
      attendanceRate: 83,
    },
    {
      studentId: '92000000-0000-4000-8000-000000000003',
      studentCode: 'STU-1003',
      studentName: 'Tariq Al-Mansoor',
      groupId: '20000000-0000-4000-8000-000000000002',
      groupName: 'Grade 10 - Section B',
      totalLessons: 10,
      present: 7,
      absent: 2,
      late: 1,
      excused: 0,
      attendanceRate: 80,
    },
  ],
  history: [
    {
      id: '93000000-0000-4000-8000-000000000001',
      lessonId: '90000000-0000-4000-8000-000000000001',
      lessonTitle: 'Quadratic Equations & Factoring',
      lessonDate: '2026-12-10',
      subjectName: 'Mathematics',
      subjectNameAr: 'الرياضيات',
      subjectColor: '#2563EB',
      studentId: '92000000-0000-4000-8000-000000000001',
      studentName: 'Youssef Kareem',
      status: 'present',
      remarks: null,
      recordedAt: '2026-12-10T08:10:00.000Z',
    },
    {
      id: '93000000-0000-4000-8000-000000000002',
      lessonId: '90000000-0000-4000-8000-000000000001',
      lessonTitle: 'Quadratic Equations & Factoring',
      lessonDate: '2026-12-10',
      subjectName: 'Mathematics',
      subjectNameAr: 'الرياضيات',
      subjectColor: '#2563EB',
      studentId: '92000000-0000-4000-8000-000000000003',
      studentName: 'Tariq Al-Mansoor',
      status: 'late',
      remarks: 'Bus delay (10m)',
      recordedAt: '2026-12-10T08:15:00.000Z',
    },
    {
      id: '93000000-0000-4000-8000-000000000003',
      lessonId: '90000000-0000-4000-8000-000000000002',
      lessonTitle: 'Newton’s Second Law Lab Prep',
      lessonDate: '2026-12-09',
      subjectName: 'Physics',
      subjectNameAr: 'الفيزياء',
      subjectColor: '#059669',
      studentId: '92000000-0000-4000-8000-000000000002',
      studentName: 'Noura Al-Qahtani',
      status: 'excused',
      remarks: 'Medical appointment',
      recordedAt: '2026-12-09T09:00:00.000Z',
    },
  ],
};

function renderStatusCell(status: AttendanceStatus, label: string) {
  switch (status) {
    case 'present':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case 'absent':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400">
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    case 'late':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          {label}
        </span>
      );
  }
}

export function AttendancePage() {
  const { t, i18n } = useTranslation();
  const { user, isPreviewMode } = useAuth();
  const isAr = i18n.language === 'ar';
  const showGroupFilter = user?.role !== 'student';

  const [groupFilter, setGroupFilter] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  const reportsQuery = useQuery<AttendanceReportResponseDto>({
    queryKey: ['attendance-reports', { groupFilter, dateFrom, dateTo }],
    enabled: !isPreviewMode,
    queryFn: () => {
      const params = new URLSearchParams();
      if (groupFilter) params.set('groupId', groupFilter);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      const qs = params.toString();
      return apiRequest<AttendanceReportResponseDto>(
        `/api/attendance/reports${qs ? `?${qs}` : ''}`,
      );
    },
  });

  const reportData = useMemo<AttendanceReportResponseDto>(() => {
    if (!isPreviewMode) {
      return reportsQuery.data ?? { summary: [], history: [], scopedGroups: [] };
    }

    const filteredSummary = PREVIEW_REPORT.summary.filter((row) => {
      if (groupFilter && row.groupId !== groupFilter) return false;
      if (user?.role === 'student' && row.studentId !== '92000000-0000-4000-8000-000000000001') {
        return false;
      }
      return true;
    });

    const allowedStudentIds = new Set(filteredSummary.map((r) => r.studentId));
    const filteredHistory = PREVIEW_REPORT.history.filter((h) => {
      if (!allowedStudentIds.has(h.studentId)) return false;
      if (dateFrom && h.lessonDate < dateFrom) return false;
      if (dateTo && h.lessonDate > dateTo) return false;
      return true;
    });

    return {
      scopedGroups: PREVIEW_REPORT.scopedGroups,
      summary: filteredSummary,
      history: filteredHistory,
    };
  }, [isPreviewMode, reportsQuery.data, groupFilter, dateFrom, dateTo, user?.role]);

  const kpis = useMemo(() => {
    const totals = reportData.summary.reduce(
      (acc, row) => {
        acc.total += row.totalLessons;
        acc.present += row.present;
        acc.late += row.late;
        acc.absent += row.absent;
        acc.excused += row.excused;
        return acc;
      },
      { total: 0, present: 0, late: 0, absent: 0, excused: 0 },
    );
    const attended = totals.present + totals.late;
    const rate = totals.total > 0 ? Math.round((attended / totals.total) * 100) : 0;
    return {
      rate,
      total: totals.total,
      attended,
      missed: totals.absent + totals.excused,
    };
  }, [reportData.summary]);

  return (
    <Layout pageTitle={t('attendance.title')}>
      <div className="space-y-6">
        {/* Header */}
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            {t('attendance.title')}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {t('attendance.subtitle')}
          </p>
        </div>

        {reportsQuery.error && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-sm text-rose-800 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('common.error')}</span>
          </div>
        )}

        {/* Filter Bar */}
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          {showGroupFilter && reportData.scopedGroups.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                {t('attendance.columns.group')}
              </label>
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none"
              >
                <option value="">{t('attendance.allGroups')}</option>
                {reportData.scopedGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              {t('attendance.dateFrom')}
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 tabular-nums focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              {t('attendance.dateTo')}
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 tabular-nums focus:border-blue-500 focus:outline-none"
            />
          </div>

          {(dateFrom || dateTo || groupFilter) && (
            <button
              type="button"
              onClick={() => {
                setGroupFilter('');
                setDateFrom('');
                setDateTo('');
              }}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {t('attendance.clearDates')}
            </button>
          )}
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t('attendance.kpi.overallRate')}
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              {kpis.rate}%
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t('attendance.kpi.totalRecords')}
            </div>
            <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              {kpis.total}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t('attendance.kpi.presentCount')}
            </div>
            <div className="mt-2 text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {kpis.attended}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t('attendance.kpi.absentCount')}
            </div>
            <div className="mt-2 text-2xl font-bold text-rose-700 dark:text-rose-400 tabular-nums">
              {kpis.missed}
            </div>
          </div>
        </div>

        {/* Summary & History */}
        {!isPreviewMode && reportsQuery.isLoading ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            {t('common.loading')}
          </div>
        ) : reportData.summary.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center">
            <ClipboardCheck
              className="mx-auto h-8 w-8 text-slate-400 dark:text-slate-500"
              aria-hidden="true"
            />
            <h3 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
              {t('attendance.emptyTitle')}
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              {t('attendance.emptyDescription')}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Student Summary Table */}
            <section className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('attendance.summaryTitle')}
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-start border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <th className="px-4 py-3 text-start">{t('attendance.columns.student')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.code')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.group')}</th>
                      <th className="px-4 py-3 text-end">{t('attendance.columns.sessions')}</th>
                      <th className="px-4 py-3 text-end">{t('attendance.columns.present')}</th>
                      <th className="px-4 py-3 text-end">{t('attendance.columns.late')}</th>
                      <th className="px-4 py-3 text-end">{t('attendance.columns.absent')}</th>
                      <th className="px-4 py-3 text-end">{t('attendance.columns.excused')}</th>
                      <th className="px-4 py-3 text-end">{t('attendance.columns.rate')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                    {reportData.summary.map((row) => (
                      <tr
                        key={row.studentId}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                      >
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                          {row.studentName}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-400 tabular-nums">
                          {row.studentCode}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-400">
                          {row.groupName ?? '—'}
                        </td>
                        <td className="px-4 py-3 text-end text-slate-900 dark:text-slate-100 tabular-nums">
                          {row.totalLessons}
                        </td>
                        <td className="px-4 py-3 text-end text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {row.present}
                        </td>
                        <td className="px-4 py-3 text-end text-amber-700 dark:text-amber-400 tabular-nums">
                          {row.late}
                        </td>
                        <td className="px-4 py-3 text-end text-rose-700 dark:text-rose-400 tabular-nums">
                          {row.absent}
                        </td>
                        <td className="px-4 py-3 text-end text-slate-600 dark:text-slate-400 tabular-nums">
                          {row.excused}
                        </td>
                        <td className="px-4 py-3 text-end font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                          {row.attendanceRate}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Recent History Table */}
            <section className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <div className="border-b border-slate-200 dark:border-slate-800 px-5 py-4">
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t('attendance.historyTitle')}
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-start border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-xs font-semibold text-slate-600 dark:text-slate-300">
                      <th className="px-4 py-3 text-start">{t('attendance.columns.date')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.student')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.subject')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.lesson')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.status')}</th>
                      <th className="px-4 py-3 text-start">{t('attendance.columns.remarks')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                    {reportData.history.map((item) => (
                      <tr
                        key={item.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                      >
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-400 tabular-nums whitespace-nowrap">
                          {item.lessonDate}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                          {item.studentName}
                        </td>
                        <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: item.subjectColor }}
                              aria-hidden="true"
                            />
                            {isAr && item.subjectNameAr ? item.subjectNameAr : item.subjectName}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-800 dark:text-slate-200">
                          {item.lessonTitle}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {renderStatusCell(item.status, t(`attendance.status.${item.status}`))}
                        </td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-400">
                          {item.remarks ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>
    </Layout>
  );
}
