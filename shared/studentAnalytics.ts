import type {
  AnalyticsGroupOptionDto,
  StudentAnalyticsBucketSummaryDto,
  StudentAnalyticsKpisDto,
  StudentAnalyticsResponseDto,
  StudentAnalyticsStudentRowDto,
} from './schemas.ts';

export const STUDENT_GRADE_PASS_THRESHOLD = 50;
export const STUDENT_GRADE_MAX_SCORE = 100;
export const UNASSIGNED_STAGE_KEY = '__unassigned__';

export interface RawAnalyticsGradeRow {
  studentId: string;
  studentName: string;
  studentCode: string;
  groupId: string | null;
  groupName: string | null;
  gradeLevel: string | null;
  term: string;
  totalScore: number;
}

export interface ComputeStudentAnalyticsInput {
  groups: AnalyticsGroupOptionDto[];
  gradeRows: RawAnalyticsGradeRow[];
  unassignedEnrolledCount?: number;
  filters?: {
    gradeLevel?: string | null;
    groupId?: string | null;
    term?: string | null;
  };
}

function roundOneDecimal(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

function normalizeStage(gradeLevel: string | null | undefined): string {
  const trimmed = (gradeLevel ?? '').trim();
  return trimmed || UNASSIGNED_STAGE_KEY;
}

export function computeStudentAnalytics(
  input: ComputeStudentAnalyticsInput,
): StudentAnalyticsResponseDto {
  const selectedStage = input.filters?.gradeLevel?.trim() || null;
  const selectedGroupId = input.filters?.groupId?.trim() || null;
  const selectedTerm = input.filters?.term?.trim() || null;

  const availableTerms = Array.from(
    new Set(input.gradeRows.map((r) => r.term.trim()).filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b));

  const stageSet = new Set<string>();
  for (const g of input.groups) {
    if (g.gradeLevel.trim()) {
      stageSet.add(g.gradeLevel.trim());
    }
  }
  const hasUnassignedGrades = input.gradeRows.some((r) => !r.gradeLevel?.trim());
  if (hasUnassignedGrades) {
    stageSet.add(UNASSIGNED_STAGE_KEY);
  }
  const availableStages = Array.from(stageSet).sort((a, b) => {
    if (a === UNASSIGNED_STAGE_KEY) return 1;
    if (b === UNASSIGNED_STAGE_KEY) return -1;
    return a.localeCompare(b);
  });

  const matchingGroups = input.groups.filter((g) => {
    if (selectedStage && g.gradeLevel.trim() !== selectedStage) return false;
    if (selectedGroupId && g.id !== selectedGroupId) return false;
    return true;
  });

  const filteredGradeRows = input.gradeRows.filter((row) => {
    const rowStage = normalizeStage(row.gradeLevel);
    if (selectedStage && rowStage !== selectedStage) return false;
    if (selectedGroupId && row.groupId !== selectedGroupId) return false;
    if (selectedTerm && row.term.trim() !== selectedTerm) return false;
    return true;
  });

  // Aggregate per-student averages across the filtered grade rows
  const studentMap = new Map<
    string,
    {
      studentId: string;
      studentName: string;
      studentCode: string;
      gradeLevel: string;
      groupId: string | null;
      groupName: string;
      scores: number[];
    }
  >();

  for (const row of filteredGradeRows) {
    const existing = studentMap.get(row.studentId);
    const rowStage = normalizeStage(row.gradeLevel);
    const rowGroupName = row.groupName?.trim() || UNASSIGNED_STAGE_KEY;
    if (existing) {
      existing.scores.push(row.totalScore);
    } else {
      studentMap.set(row.studentId, {
        studentId: row.studentId,
        studentName: row.studentName,
        studentCode: row.studentCode,
        gradeLevel: rowStage,
        groupId: row.groupId,
        groupName: rowGroupName,
        scores: [row.totalScore],
      });
    }
  }

  const studentDetails: StudentAnalyticsStudentRowDto[] = Array.from(studentMap.values())
    .map((entry) => {
      const recordsCount = entry.scores.length;
      const sum = entry.scores.reduce((acc, s) => acc + s, 0);
      const averageScore = recordsCount > 0 ? roundOneDecimal(sum / recordsCount) : 0;
      const highestScore = recordsCount > 0 ? Math.max(...entry.scores) : 0;
      const lowestScore = recordsCount > 0 ? Math.min(...entry.scores) : 0;
      return {
        studentId: entry.studentId,
        studentName: entry.studentName,
        studentCode: entry.studentCode,
        gradeLevel: entry.gradeLevel,
        groupId: entry.groupId,
        groupName: entry.groupName,
        recordsCount,
        averageScore,
        highestScore,
        lowestScore,
        passed: recordsCount > 0 && averageScore >= STUDENT_GRADE_PASS_THRESHOLD,
      };
    })
    .sort((a, b) => {
      const stageCmp = a.gradeLevel.localeCompare(b.gradeLevel);
      if (stageCmp !== 0) return stageCmp;
      const groupCmp = a.groupName.localeCompare(b.groupName);
      if (groupCmp !== 0) return groupCmp;
      return a.studentName.localeCompare(b.studentName);
    });

  // Group summaries: seed with matching active groups so empty groups appear safely without NaN
  const groupBuckets = new Map<
    string,
    {
      key: string;
      gradeLevel: string;
      groupId: string | null;
      groupName: string;
      enrolledStudentsCount: number;
      students: StudentAnalyticsStudentRowDto[];
    }
  >();

  for (const g of matchingGroups) {
    groupBuckets.set(g.id, {
      key: g.id,
      gradeLevel: normalizeStage(g.gradeLevel),
      groupId: g.id,
      groupName: g.name,
      enrolledStudentsCount: g.enrolledStudentsCount,
      students: [],
    });
  }

  for (const stu of studentDetails) {
    const bucketKey = stu.groupId ?? UNASSIGNED_STAGE_KEY;
    let bucket = groupBuckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        key: bucketKey,
        gradeLevel: stu.gradeLevel,
        groupId: stu.groupId,
        groupName: stu.groupName,
        enrolledStudentsCount:
          bucketKey === UNASSIGNED_STAGE_KEY ? (input.unassignedEnrolledCount ?? 0) : 0,
        students: [],
      };
      groupBuckets.set(bucketKey, bucket);
    }
    bucket.students.push(stu);
  }

  const groupSummaries: StudentAnalyticsBucketSummaryDto[] = Array.from(groupBuckets.values())
    .map((bucket) => {
      const gradedStudentsCount = bucket.students.length;
      const passedStudentsCount = bucket.students.filter((s) => s.passed).length;
      const recordsCount = bucket.students.reduce((acc, s) => acc + s.recordsCount, 0);
      const averageScore =
        gradedStudentsCount > 0
          ? roundOneDecimal(
              bucket.students.reduce((acc, s) => acc + s.averageScore, 0) / gradedStudentsCount,
            )
          : 0;
      const passRate =
        gradedStudentsCount > 0
          ? roundOneDecimal((passedStudentsCount / gradedStudentsCount) * 100)
          : 0;
      return {
        key: bucket.key,
        gradeLevel: bucket.gradeLevel,
        groupId: bucket.groupId,
        groupName: bucket.groupName,
        label:
          bucket.gradeLevel === UNASSIGNED_STAGE_KEY
            ? bucket.groupName
            : `${bucket.gradeLevel} - ${bucket.groupName}`,
        enrolledStudentsCount: Math.max(bucket.enrolledStudentsCount, gradedStudentsCount),
        gradedStudentsCount,
        passedStudentsCount,
        recordsCount,
        averageScore,
        passRate,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  // Stage summaries: group by gradeLevel
  const stageBuckets = new Map<
    string,
    {
      gradeLevel: string;
      enrolledStudentsCount: number;
      students: StudentAnalyticsStudentRowDto[];
    }
  >();

  for (const g of matchingGroups) {
    const stageKey = normalizeStage(g.gradeLevel);
    const existing = stageBuckets.get(stageKey);
    if (existing) {
      existing.enrolledStudentsCount += g.enrolledStudentsCount;
    } else {
      stageBuckets.set(stageKey, {
        gradeLevel: stageKey,
        enrolledStudentsCount: g.enrolledStudentsCount,
        students: [],
      });
    }
  }

  for (const stu of studentDetails) {
    const existing = stageBuckets.get(stu.gradeLevel);
    if (existing) {
      existing.students.push(stu);
    } else {
      stageBuckets.set(stu.gradeLevel, {
        gradeLevel: stu.gradeLevel,
        enrolledStudentsCount: stu.groupId === null ? (input.unassignedEnrolledCount ?? 0) : 0,
        students: [stu],
      });
    }
  }

  const stageSummaries: StudentAnalyticsBucketSummaryDto[] = Array.from(stageBuckets.values())
    .map((bucket) => {
      const gradedStudentsCount = bucket.students.length;
      const passedStudentsCount = bucket.students.filter((s) => s.passed).length;
      const recordsCount = bucket.students.reduce((acc, s) => acc + s.recordsCount, 0);
      const averageScore =
        gradedStudentsCount > 0
          ? roundOneDecimal(
              bucket.students.reduce((acc, s) => acc + s.averageScore, 0) / gradedStudentsCount,
            )
          : 0;
      const passRate =
        gradedStudentsCount > 0
          ? roundOneDecimal((passedStudentsCount / gradedStudentsCount) * 100)
          : 0;
      return {
        key: bucket.gradeLevel,
        gradeLevel: bucket.gradeLevel,
        groupId: null,
        groupName: null,
        label: bucket.gradeLevel,
        enrolledStudentsCount: Math.max(bucket.enrolledStudentsCount, gradedStudentsCount),
        gradedStudentsCount,
        passedStudentsCount,
        recordsCount,
        averageScore,
        passRate,
      };
    })
    .sort((a, b) => a.gradeLevel.localeCompare(b.gradeLevel));

  // Overall KPIs across active filter
  const gradedStudentsCount = studentDetails.length;
  const passedStudentsCount = studentDetails.filter((s) => s.passed).length;
  const recordsCount = filteredGradeRows.length;
  const totalEnrolled =
    stageSummaries.reduce((acc, s) => acc + s.enrolledStudentsCount, 0) || gradedStudentsCount;
  const kpis: StudentAnalyticsKpisDto = {
    enrolledStudentsCount: totalEnrolled,
    gradedStudentsCount,
    passedStudentsCount,
    recordsCount,
    averageScore:
      gradedStudentsCount > 0
        ? roundOneDecimal(
            studentDetails.reduce((acc, s) => acc + s.averageScore, 0) / gradedStudentsCount,
          )
        : 0,
    passRate:
      gradedStudentsCount > 0
        ? roundOneDecimal((passedStudentsCount / gradedStudentsCount) * 100)
        : 0,
    highestScore:
      gradedStudentsCount > 0
        ? Math.max(...studentDetails.map((s) => s.averageScore))
        : null,
    lowestScore:
      gradedStudentsCount > 0
        ? Math.min(...studentDetails.map((s) => s.averageScore))
        : null,
  };

  return {
    passThreshold: STUDENT_GRADE_PASS_THRESHOLD,
    maxScore: STUDENT_GRADE_MAX_SCORE,
    appliedFilters: {
      gradeLevel: selectedStage,
      groupId: selectedGroupId,
      term: selectedTerm,
    },
    availableStages,
    availableGroups: input.groups,
    availableTerms,
    kpis,
    stageSummaries,
    groupSummaries,
    studentDetails,
  };
}
