import { useQuery } from '@tanstack/react-query';
import {
  Award,
  BarChart3,
  CheckCircle2,
  Download,
  Filter,
  Loader2,
  TrendingUp,
  Users,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AnalyticsGroupOptionDto,
  StudentAnalyticsBucketSummaryDto,
  StudentAnalyticsResponseDto,
} from '../../shared/schemas.ts';
import {
  computeStudentAnalytics,
  UNASSIGNED_STAGE_KEY,
  type RawAnalyticsGradeRow,
} from '../../shared/studentAnalytics.ts';
import { useAuth } from '../contexts/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import { exportStudentAnalyticsExcel } from '../lib/exportStudentAnalyticsExcel.ts';

const PREVIEW_ANALYTICS_GROUPS: AnalyticsGroupOptionDto[] = [
  { id: 'prev-g-10a', name: 'الصف العاشر - أ', gradeLevel: 'المرحلة الثانوية', enrolledStudentsCount: 22 },
  { id: 'prev-g-10b', name: 'الصف العاشر - ب', gradeLevel: 'المرحلة الثانوية', enrolledStudentsCount: 20 },
  { id: 'prev-g-11a', name: 'الصف الحادي عشر - أ', gradeLevel: 'المرحلة الثانوية', enrolledStudentsCount: 18 },
  { id: 'prev-g-8a', name: 'الصف الثامن - أ', gradeLevel: 'المرحلة الإعدادية', enrolledStudentsCount: 24 },
  { id: 'prev-g-9a', name: 'الصف التاسع - أ', gradeLevel: 'المرحلة الإعدادية', enrolledStudentsCount: 21 },
];

const PREVIEW_ANALYTICS_GRADES: RawAnalyticsGradeRow[] = [
  { studentId: 'ps-1', studentName: 'نور العلي', studentCode: 'STD-1001', groupId: 'prev-g-10a', groupName: 'الصف العاشر - أ', gradeLevel: 'المرحلة الثانوية', term: 'Term 1', totalScore: 93 },
  { studentId: 'ps-1', studentName: 'نور العلي', studentCode: 'STD-1001', groupId: 'prev-g-10a', groupName: 'الصف العاشر - أ', gradeLevel: 'المرحلة الثانوية', term: 'Term 1', totalScore: 89 },
  { studentId: 'ps-2', studentName: 'زيد الحربي', studentCode: 'STD-1002', groupId: 'prev-g-10a', groupName: 'الصف العاشر - أ', gradeLevel: 'المرحلة الثانوية', term: 'Term 1', totalScore: 76 },
  { studentId: 'ps-3', studentName: 'ليان منصور', studentCode: 'STD-1003', groupId: 'prev-g-10b', groupName: 'الصف العاشر - ب', gradeLevel: 'المرحلة الثانوية', term: 'Term 1', totalScore: 68 },
  { studentId: 'ps-4', studentName: 'فهد الشمري', studentCode: 'STD-1004', groupId: 'prev-g-10b', groupName: 'الصف العاشر - ب', gradeLevel: 'المرحلة الثانوية', term: 'Term 1', totalScore: 44 },
  { studentId: 'ps-5', studentName: 'سارة القحطاني', studentCode: 'STD-1101', groupId: 'prev-g-11a', groupName: 'الصف الحادي عشر - أ', gradeLevel: 'المرحلة الثانوية', term: 'Term 1', totalScore: 88 },
  { studentId: 'ps-6', studentName: 'عمر الدوسري', studentCode: 'STD-0801', groupId: 'prev-g-8a', groupName: 'الصف الثامن - أ', gradeLevel: 'المرحلة الإعدادية', term: 'Term 1', totalScore: 81 },
  { studentId: 'ps-7', studentName: 'مريم السالم', studentCode: 'STD-0802', groupId: 'prev-g-8a', groupName: 'الصف الثامن - أ', gradeLevel: 'المرحلة الإعدادية', term: 'Term 1', totalScore: 46 },
  { studentId: 'ps-8', studentName: 'يوسف الزهراني', studentCode: 'STD-0901', groupId: 'prev-g-9a', groupName: 'الصف التاسع - أ', gradeLevel: 'المرحلة الإعدادية', term: 'Term 1', totalScore: 91 },
];

interface ChartTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: StudentAnalyticsBucketSummaryDto & { chartLabel: string } }>;
  isAr: boolean;
  passThreshold: number;
  maxScore: number;
}

function CustomAnalyticsTooltip({
  active,
  payload,
  isAr,
  passThreshold,
  maxScore,
}: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const item = payload[0]?.payload;
  if (!item) return null;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-lg text-xs space-y-1.5 min-w-[190px]">
      <p className="font-bold text-slate-900 dark:text-slate-100 border-b border-slate-100 dark:border-slate-800 pb-1">
        {item.chartLabel}
      </p>
      <div className="flex items-center justify-between gap-4">
        <span className="text-slate-500 dark:text-slate-400">
          {isAr ? 'الطلاب المقيّمون:' : 'Graded students:'}
        </span>
        <span className="font-bold tabular-nums text-slate-900 dark:text-slate-100">
          {item.gradedStudentsCount}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-blue-600 dark:text-blue-400 font-medium">
          {isAr ? `متوسط الدرجات (/${maxScore}):` : `Avg score (/${maxScore}):`}
        </span>
        <span className="font-bold tabular-nums text-blue-700 dark:text-blue-300">
          {item.gradedStudentsCount > 0 ? item.averageScore.toFixed(1) : '—'}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4">
        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
          {isAr ? `نسبة النجاح (≥ ${passThreshold}):` : `Pass rate (≥ ${passThreshold}):`}
        </span>
        <span className="font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
          {item.gradedStudentsCount > 0 ? `${item.passRate.toFixed(1)}%` : '—'}
        </span>
      </div>
      <div className="flex items-center justify-between gap-4 text-[11px] text-slate-500">
        <span>{isAr ? 'عدد السجلات:' : 'Grade records:'}</span>
        <span className="tabular-nums">{item.recordsCount}</span>
      </div>
    </div>
  );
}

export function StudentResultsAnalytics() {
  const { t, i18n } = useTranslation();
  const { isPreviewMode } = useAuth();
  const isAr = i18n.language === 'ar';

  const [selectedStage, setSelectedStage] = useState<string>('all');
  const [selectedGroupId, setSelectedGroupId] = useState<string>('all');
  const [selectedTerm, setSelectedTerm] = useState<string>('all');
  const [chartGrouping, setChartGrouping] = useState<'auto' | 'stages' | 'groups'>('auto');
  const [isExporting, setIsExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const analyticsQuery = useQuery<StudentAnalyticsResponseDto>({
    queryKey: ['edupage', 'grades', 'analytics', selectedStage, selectedGroupId, selectedTerm],
    enabled: !isPreviewMode,
    staleTime: 15_000,
    queryFn: () => {
      const params = new URLSearchParams();
      if (selectedStage !== 'all') params.set('gradeLevel', selectedStage);
      if (selectedGroupId !== 'all') params.set('groupId', selectedGroupId);
      if (selectedTerm !== 'all') params.set('term', selectedTerm);
      const qs = params.toString();
      return apiRequest<StudentAnalyticsResponseDto>(
        `/api/edupage/grades/analytics${qs ? `?${qs}` : ''}`,
      );
    },
  });

  const analyticsData: StudentAnalyticsResponseDto = useMemo(() => {
    if (isPreviewMode) {
      return computeStudentAnalytics({
        groups: PREVIEW_ANALYTICS_GROUPS,
        gradeRows: PREVIEW_ANALYTICS_GRADES,
        filters: {
          gradeLevel: selectedStage !== 'all' ? selectedStage : null,
          groupId: selectedGroupId !== 'all' ? selectedGroupId : null,
          term: selectedTerm !== 'all' ? selectedTerm : null,
        },
      });
    }
    return (
      analyticsQuery.data ?? {
        passThreshold: 50,
        maxScore: 100,
        appliedFilters: { gradeLevel: null, groupId: null, term: null },
        availableStages: [],
        availableGroups: [],
        availableTerms: [],
        kpis: {
          enrolledStudentsCount: 0,
          gradedStudentsCount: 0,
          passedStudentsCount: 0,
          recordsCount: 0,
          averageScore: 0,
          passRate: 0,
          highestScore: null,
          lowestScore: null,
        },
        stageSummaries: [],
        groupSummaries: [],
        studentDetails: [],
      }
    );
  }, [analyticsQuery.data, isPreviewMode, selectedGroupId, selectedStage, selectedTerm]);

  const formatStageName = (stage: string) =>
    stage === UNASSIGNED_STAGE_KEY ? t('studentAnalytics.unassigned') : stage;

  const filteredGroupOptions = useMemo(() => {
    if (selectedStage === 'all') return analyticsData.availableGroups;
    return analyticsData.availableGroups.filter((g) => g.gradeLevel === selectedStage);
  }, [analyticsData.availableGroups, selectedStage]);

  const effectiveChartMode =
    chartGrouping === 'auto'
      ? selectedStage === 'all' && selectedGroupId === 'all' && analyticsData.stageSummaries.length > 1
        ? 'stages'
        : 'groups'
      : chartGrouping;

  const chartData = useMemo(() => {
    const source =
      effectiveChartMode === 'stages'
        ? analyticsData.stageSummaries
        : analyticsData.groupSummaries;
    return source.map((item) => ({
      ...item,
      chartLabel:
        effectiveChartMode === 'stages'
          ? formatStageName(item.gradeLevel)
          : item.groupName
            ? `${formatStageName(item.gradeLevel)} - ${item.groupName}`
            : formatStageName(item.gradeLevel),
    }));
  }, [analyticsData.groupSummaries, analyticsData.stageSummaries, effectiveChartMode]);

  const handleStageChange = (nextStage: string) => {
    setSelectedStage(nextStage);
    setSelectedGroupId('all');
  };

  const handleExportExcel = async () => {
    if (isExporting) return;
    setIsExporting(true);
    setExportMessage(null);
    try {
      const selectedGroupObj =
        selectedGroupId === 'all'
          ? null
          : analyticsData.availableGroups.find((g) => g.id === selectedGroupId) ?? null;
      const savedFilename = await exportStudentAnalyticsExcel({
        data: analyticsData,
        isAr,
        selectedStage,
        selectedGroupName: selectedGroupObj?.name ?? null,
        selectedTerm,
      });
      setExportMessage({
        type: 'success',
        text: t('studentAnalytics.exportSuccess', { filename: savedFilename }),
      });
    } catch {
      setExportMessage({
        type: 'error',
        text: t('studentAnalytics.exportFailed'),
      });
    } finally {
      setIsExporting(false);
    }
  };

  const kpis = analyticsData.kpis;
  const hasAnyData =
    analyticsData.groupSummaries.length > 0 || analyticsData.studentDetails.length > 0;

  return (
    <section className="space-y-5" aria-label={t('studentAnalytics.title')}>
      {/* Header + Filters + Export Button */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
              <BarChart3 className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                {t('studentAnalytics.title')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t('studentAnalytics.subtitle', {
                  max: analyticsData.maxScore,
                  pass: analyticsData.passThreshold,
                })}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isExporting || (!isPreviewMode && analyticsQuery.isLoading)}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer shrink-0 min-h-[40px]"
          >
            {isExporting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {isExporting
                ? t('studentAnalytics.exporting')
                : t('studentAnalytics.exportExcel')}
            </span>
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div>
            <label
              htmlFor="analytics-stage-filter"
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              <Filter className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              <span>{t('studentAnalytics.stageFilter')}</span>
            </label>
            <select
              id="analytics-stage-filter"
              value={selectedStage}
              onChange={(e) => handleStageChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <option value="all">{t('studentAnalytics.allStages')}</option>
              {analyticsData.availableStages.map((stage) => (
                <option key={stage} value={stage}>
                  {formatStageName(stage)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="analytics-group-filter"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              {t('studentAnalytics.groupFilter')}
            </label>
            <select
              id="analytics-group-filter"
              value={selectedGroupId}
              onChange={(e) => setSelectedGroupId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <option value="all">{t('studentAnalytics.allGroups')}</option>
              {filteredGroupOptions.map((group) => (
                <option key={group.id} value={group.id}>
                  {selectedStage === 'all' ? `${group.gradeLevel} - ${group.name}` : group.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="analytics-term-filter"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
            >
              {t('studentAnalytics.termFilter')}
            </label>
            <select
              id="analytics-term-filter"
              value={selectedTerm}
              onChange={(e) => setSelectedTerm(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <option value="all">{t('studentAnalytics.allTerms')}</option>
              {analyticsData.availableTerms.map((term) => (
                <option key={term} value={term}>
                  {term}
                </option>
              ))}
            </select>
          </div>
        </div>

        {exportMessage && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 text-xs ${
              exportMessage.type === 'success'
                ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                : 'border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300'
            }`}
          >
            {exportMessage.text}
          </div>
        )}

        {analyticsQuery.isError && !isPreviewMode && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
            {analyticsQuery.error instanceof ApiError
              ? analyticsQuery.error.message
              : t('common.error')}
          </div>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{t('studentAnalytics.kpi.gradedStudents')}</span>
            <Users className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {kpis.gradedStudentsCount}
            <span className="text-xs font-normal text-slate-400 ms-1.5">
              / {kpis.enrolledStudentsCount}
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{t('studentAnalytics.kpi.averageScore')}</span>
            <TrendingUp className="h-4 w-4 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-blue-700 dark:text-blue-400">
            {kpis.gradedStudentsCount > 0 ? kpis.averageScore.toFixed(1) : '—'}
            {kpis.gradedStudentsCount > 0 && (
              <span className="text-xs font-normal text-slate-400 ms-1">
                /{analyticsData.maxScore}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{t('studentAnalytics.kpi.passRate')}</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {kpis.gradedStudentsCount > 0 ? `${kpis.passRate.toFixed(1)}%` : '—'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>{t('studentAnalytics.kpi.scoreRange')}</span>
            <Award className="h-4 w-4 text-amber-500" aria-hidden="true" />
          </div>
          <div className="mt-2 text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {kpis.highestScore !== null && kpis.lowestScore !== null
              ? `${kpis.lowestScore.toFixed(1)} – ${kpis.highestScore.toFixed(1)}`
              : '—'}
          </div>
        </div>
      </div>

      {/* Comparative Bar Chart */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {t('studentAnalytics.chartTitle')}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t('studentAnalytics.chartScaleHint', {
                max: analyticsData.maxScore,
                pass: analyticsData.passThreshold,
              })}
            </p>
          </div>

          <div className="inline-flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium self-start">
            <button
              type="button"
              onClick={() => setChartGrouping('stages')}
              className={`px-3 py-1 rounded-md transition-colors cursor-pointer ${
                effectiveChartMode === 'stages'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 font-bold shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t('studentAnalytics.chartByStage')}
            </button>
            <button
              type="button"
              onClick={() => setChartGrouping('groups')}
              className={`px-3 py-1 rounded-md transition-colors cursor-pointer ${
                effectiveChartMode === 'groups'
                  ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 font-bold shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t('studentAnalytics.chartByGroup')}
            </button>
          </div>
        </div>

        {!isPreviewMode && analyticsQuery.isLoading ? (
          <div className="h-72 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
        ) : chartData.length === 0 ? (
          <div className="h-56 flex items-center justify-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500">
            {t('studentAnalytics.emptyGrades')}
          </div>
        ) : (
          <div className="h-72 w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 12, right: 16, left: 0, bottom: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis
                  dataKey="chartLabel"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  interval={0}
                  angle={chartData.length > 5 ? -15 : 0}
                  textAnchor={chartData.length > 5 ? 'end' : 'middle'}
                  height={chartData.length > 5 ? 52 : 32}
                />
                <YAxis
                  domain={[0, 100]}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickFormatter={(v) => `${v}`}
                />
                <Tooltip
                  content={
                    <CustomAnalyticsTooltip
                      isAr={isAr}
                      passThreshold={analyticsData.passThreshold}
                      maxScore={analyticsData.maxScore}
                    />
                  }
                />
                <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                <Bar
                  dataKey="averageScore"
                  name={t('studentAnalytics.seriesAverage', { max: analyticsData.maxScore })}
                  fill="#2563EB"
                  radius={[6, 6, 0, 0]}
                  maxBarSize={42}
                />
                <Bar
                  dataKey="passRate"
                  name={t('studentAnalytics.seriesPassRate')}
                  fill="#10B981"
                  radius={[6, 6, 0, 0]}
                  maxBarSize={42}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Stage & Group Comparison Summary Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {t('studentAnalytics.comparisonTableTitle')}
          </h3>
          <span className="text-xs text-slate-500 tabular-nums">
            {analyticsData.groupSummaries.length} {t('studentAnalytics.groupsCountLabel')}
          </span>
        </div>

        {!hasAnyData ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            {t('studentAnalytics.emptyGrades')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3 text-start font-semibold">{t('studentAnalytics.columns.stage')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('studentAnalytics.columns.group')}</th>
                  <th className="px-4 py-3 text-center font-semibold">{t('studentAnalytics.columns.students')}</th>
                  <th className="px-4 py-3 text-center font-semibold">{t('studentAnalytics.columns.records')}</th>
                  <th className="px-4 py-3 text-center font-semibold">{t('studentAnalytics.columns.average')}</th>
                  <th className="px-4 py-3 text-end font-semibold">{t('studentAnalytics.columns.passRate')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {analyticsData.groupSummaries.map((bucket) => (
                  <tr key={bucket.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3 font-semibold text-slate-800 dark:text-slate-200">
                      {formatStageName(bucket.gradeLevel)}
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                      {bucket.groupName ? formatStageName(bucket.groupName) : '—'}
                    </td>
                    <td className="px-4 py-3 text-center tabular-nums">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {bucket.gradedStudentsCount}
                      </span>
                      <span className="text-slate-400 ms-1">/ {bucket.enrolledStudentsCount}</span>
                    </td>
                    <td className="px-4 py-3 text-center tabular-nums text-slate-600 dark:text-slate-400">
                      {bucket.recordsCount}
                    </td>
                    <td className="px-4 py-3 text-center font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {bucket.gradedStudentsCount > 0 ? `${bucket.averageScore.toFixed(1)}/${analyticsData.maxScore}` : '—'}
                    </td>
                    <td className="px-4 py-3 text-end font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      {bucket.gradedStudentsCount > 0 ? `${bucket.passRate.toFixed(1)}%` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Filtered Student Details Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            {t('studentAnalytics.detailsTableTitle')}
          </h3>
          <span className="text-xs text-slate-500 tabular-nums">
            {analyticsData.studentDetails.length} {t('studentAnalytics.studentsCountLabel')}
          </span>
        </div>

        {analyticsData.studentDetails.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            {t('studentAnalytics.noGradedStudents')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-3 text-start font-semibold">{t('studentAnalytics.columns.student')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('studentAnalytics.columns.stage')}</th>
                  <th className="px-4 py-3 text-start font-semibold">{t('studentAnalytics.columns.group')}</th>
                  <th className="px-4 py-3 text-center font-semibold">{t('studentAnalytics.columns.subjectsCount')}</th>
                  <th className="px-4 py-3 text-center font-semibold">{t('studentAnalytics.columns.average')}</th>
                  <th className="px-4 py-3 text-end font-semibold">{t('studentAnalytics.columns.result')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {analyticsData.studentDetails.map((stu) => (
                  <tr key={stu.studentId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {stu.studentName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">{stu.studentCode}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                      {formatStageName(stu.gradeLevel)}
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-300">
                      {formatStageName(stu.groupName)}
                    </td>
                    <td className="px-4 py-3 text-center tabular-nums">{stu.recordsCount}</td>
                    <td className="px-4 py-3 text-center font-bold tabular-nums text-blue-700 dark:text-blue-400">
                      {stu.averageScore.toFixed(1)}/{analyticsData.maxScore}
                    </td>
                    <td className="px-4 py-3 text-end">
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                          stu.passed
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                            : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900'
                        }`}
                      >
                        {stu.passed
                          ? t('studentAnalytics.statusPassed')
                          : t('studentAnalytics.statusBelowPass')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
