import { and, eq, isNull, or } from 'drizzle-orm';
import type { AppDatabase } from '../db.ts';
import {
  academicYears,
  groups,
  parentStudents,
  students,
  teachers,
  timetableEntries,
  users,
} from '../schema.ts';

export interface CurrentAcademicYear {
  id: string;
  name: string;
}

export interface TimetableAssignmentCandidate {
  teacherId: string;
  groupId: string;
  groupDeletedAt: Date | null;
  groupAcademicYearId: string | null;
  groupAcademicYear: string;
}

/**
 * Pure OD-08 assignment validator matching the exact SQL predicate used in
 * `getAssignedGroupIdsForTeacher`.
 *
 * Schema verification notes:
 * - `academic_years.is_current = true` identifies the single current academic year
 *   (enforced by `academic_years_single_current_idx`).
 * - `groups.deleted_at IS NULL` excludes soft-deleted groups.
 * - `timetable_entries` has NO `status`, `is_active`, or `deleted_at` column in schema;
 *   every row represents a scheduled slot linked to a group and teacher.
 * - `lessons` is intentionally NEVER consulted for teacher-group scope.
 */
export function isValidTeacherTimetableAssignment(
  entry: TimetableAssignmentCandidate,
  teacherId: string,
  currentAcademicYear: CurrentAcademicYear | null,
): boolean {
  if (!teacherId || !currentAcademicYear) {
    return false;
  }
  if (entry.teacherId !== teacherId) {
    return false;
  }
  if (entry.groupDeletedAt !== null) {
    return false;
  }
  if (entry.groupAcademicYearId !== null) {
    return entry.groupAcademicYearId === currentAcademicYear.id;
  }
  return entry.groupAcademicYear === currentAcademicYear.name;
}

/**
 * Resolves the single current academic year (`is_current = true`).
 * Fails closed by returning `null` if no current academic year is marked.
 */
export async function getCurrentAcademicYear(
  db: AppDatabase,
): Promise<CurrentAcademicYear | null> {
  const [row] = await db
    .select({
      id: academicYears.id,
      name: academicYears.name,
    })
    .from(academicYears)
    .where(eq(academicYears.isCurrent, true))
    .limit(1);

  return row ?? null;
}

/**
 * Resolves the `teachers.id` linked to an active authenticated user.
 * Fails closed (`null`) if the user is missing, inactive, or has no teacher record.
 */
export async function getTeacherIdForUser(
  db: AppDatabase,
  userId: string,
): Promise<string | null> {
  const sanitizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!sanitizedUserId) {
    return null;
  }

  const [row] = await db
    .select({ id: teachers.id })
    .from(teachers)
    .innerJoin(users, eq(teachers.userId, users.id))
    .where(and(eq(teachers.userId, sanitizedUserId), eq(users.isActive, true)))
    .limit(1);

  return row?.id ?? null;
}

/**
 * Returns distinct group IDs assigned to `teacherId` via `timetable_entries`
 * for the `currentAcademicYear` and non-deleted groups only (OD-08).
 * Never uses `lessons` as a fallback or supplement.
 */
export async function getAssignedGroupIdsForTeacher(
  db: AppDatabase,
  teacherId: string,
  currentAcademicYear: CurrentAcademicYear | null,
): Promise<string[]> {
  const sanitizedTeacherId = typeof teacherId === 'string' ? teacherId.trim() : '';
  if (!sanitizedTeacherId || !currentAcademicYear) {
    return [];
  }

  const rows = await db
    .selectDistinct({ groupId: timetableEntries.groupId })
    .from(timetableEntries)
    .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
    .where(
      and(
        eq(timetableEntries.teacherId, sanitizedTeacherId),
        isNull(groups.deletedAt),
        or(
          eq(groups.academicYearId, currentAcademicYear.id),
          and(isNull(groups.academicYearId), eq(groups.academicYear, currentAcademicYear.name)),
        ),
      ),
    );

  return rows.map((r) => r.groupId);
}

/**
 * Resolves assigned group IDs directly from a trusted server-side `req.authUser.id`.
 * Fails closed to `[]` if user is inactive/missing, not a teacher, or no current year exists.
 */
export async function resolveTeacherAssignedGroupIds(
  db: AppDatabase,
  userId: string,
): Promise<string[]> {
  const sanitizedUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!sanitizedUserId) {
    return [];
  }

  const rows = await db
    .selectDistinct({ groupId: timetableEntries.groupId })
    .from(teachers)
    .innerJoin(users, eq(teachers.userId, users.id))
    .innerJoin(academicYears, eq(academicYears.isCurrent, true))
    .innerJoin(timetableEntries, eq(timetableEntries.teacherId, teachers.id))
    .innerJoin(groups, eq(timetableEntries.groupId, groups.id))
    .where(
      and(
        eq(teachers.userId, sanitizedUserId),
        eq(users.isActive, true),
        isNull(groups.deletedAt),
        or(
          eq(groups.academicYearId, academicYears.id),
          and(isNull(groups.academicYearId), eq(groups.academicYear, academicYears.name)),
        ),
      ),
    );

  return rows.map((r) => r.groupId);
}

/**
 * Returns distinct non-deleted group IDs containing students linked to `parentUserId`
 * via `parent_students`. Fails closed to `[]`.
 */
export async function getAllowedGroupIdsForParent(
  db: AppDatabase,
  parentUserId: string,
): Promise<string[]> {
  const sanitizedUserId = typeof parentUserId === 'string' ? parentUserId.trim() : '';
  if (!sanitizedUserId) {
    return [];
  }

  const rows = await db
    .selectDistinct({ groupId: students.groupId })
    .from(parentStudents)
    .innerJoin(students, eq(parentStudents.studentId, students.id))
    .innerJoin(groups, eq(students.groupId, groups.id))
    .where(and(eq(parentStudents.parentUserId, sanitizedUserId), isNull(groups.deletedAt)));

  return rows.map((r) => r.groupId).filter((id): id is string => id !== null);
}

/**
 * Returns the non-deleted group ID for the student linked to `studentUserId`.
 * Fails closed to `null`.
 */
export async function getGroupIdForStudent(
  db: AppDatabase,
  studentUserId: string,
): Promise<string | null> {
  const sanitizedUserId = typeof studentUserId === 'string' ? studentUserId.trim() : '';
  if (!sanitizedUserId) {
    return null;
  }

  const [row] = await db
    .select({ groupId: students.groupId })
    .from(students)
    .innerJoin(groups, eq(students.groupId, groups.id))
    .where(and(eq(students.userId, sanitizedUserId), isNull(groups.deletedAt)))
    .limit(1);

  return row?.groupId ?? null;
}
