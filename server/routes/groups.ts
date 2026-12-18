import { and, asc, count, eq, inArray, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  archiveGroupSchema,
  assignGroupStudentsSchema,
  createGroupSchema,
  idParamSchema,
  paginationQuerySchema,
  restoreGroupSchema,
  updateGroupSchema,
  type GroupDto,
  type GroupStudentDto,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { getPgErrorCode } from '../lib/pgErrors.ts';
import {
  getAllowedGroupIdsForParent,
  getGroupIdForStudent,
  resolveTeacherAssignedGroupIds,
} from '../lib/scope.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import {
  archiveGroup,
  restoreGroup,
  softDeleteGroup,
  GroupNotFoundError,
  GroupVersionConflictError,
  GroupConflictError,
} from '../services/groupLifecycleService.ts';
import {
  academicYears,
  announcements,
  attendance,
  backgroundJobs,
  groups,
  lessonFiles,
  lessons,
  messages,
  notifications,
  parentStudents,
  sessions,
  students,
  teachers,
  timetableEntries,
  users,
} from '../schema.ts';

/**
 * Gate E2 group lifecycle schema readiness (`deleted_at`, `version`, triggers, outbox).
 * Remains strictly `false` until migration `20261214000000_group_lifecycle_archive_and_outbox.sql`
 * is explicitly approved, applied, and verified on the target database.
 * Not overridable via request headers, query params, or environment variables.
 */
export const GROUP_LIFECYCLE_SCHEMA_READY = false as const;

export function isGroupLifecycleSchemaReady(): boolean {
  return GROUP_LIFECYCLE_SCHEMA_READY;
}

const listGroupsQuerySchema = paginationQuerySchema.extend({
  academicYear: z.string().trim().max(32).optional(),
});

// Explicit column selection matching the actual live `schoolhub.groups` table.
// Avoids querying unapplied Gate 3 sync columns (`version`, `deleted_at`).
const groupColumns = {
  id: groups.id,
  name: groups.name,
  gradeLevel: groups.gradeLevel,
  academicYearId: groups.academicYearId,
  academicYear: groups.academicYear,
  createdAt: groups.createdAt,
  updatedAt: groups.updatedAt,
};

/**
 * Comprehensive transactional Hard Delete for a group and all exclusively owned
 * dependent records (students, their attendance, parent-student links, lessons,
 * lesson files, timetable entries, group-scoped announcements, and exclusive
 * student user accounts/sessions/notifications/messages).
 *
 * Shared records (teachers, subjects, rooms, periods, academic years, parent
 * accounts, school-wide announcements, and other groups' data) are never deleted.
 */
export async function hardDeleteGroupInTransaction(
  db: ReturnType<typeof getDb>,
  groupId: string,
  options?: { injectFailureAfterStep?: string },
): Promise<{
  notFound?: boolean;
  deleted: {
    groupId: string;
    students: number;
    users: number;
    attendance: number;
    parentLinks: number;
    lessons: number;
    lessonFiles: number;
    timetableEntries: number;
    announcements: number;
    notifications: number;
    messages: number;
    sessions: number;
  };
}> {
  return db.transaction(async (tx) => {
    // 1. Lock and verify the target group exists.
    const [targetGroup] = await tx
      .select({ id: groups.id, name: groups.name })
      .from(groups)
      .where(eq(groups.id, groupId))
      .for('update')
      .limit(1);

    if (!targetGroup) {
      return {
        notFound: true,
        deleted: {
          groupId,
          students: 0,
          users: 0,
          attendance: 0,
          parentLinks: 0,
          lessons: 0,
          lessonFiles: 0,
          timetableEntries: 0,
          announcements: 0,
          notifications: 0,
          messages: 0,
          sessions: 0,
        },
      };
    }

    // 2. Lock and enumerate all students belonging exclusively to this group.
    const studentRows = await tx
      .select({ id: students.id, userId: students.userId })
      .from(students)
      .where(eq(students.groupId, groupId))
      .for('update');
    const studentIds = studentRows.map((s) => s.id);
    const candidateUserIds = Array.from(new Set(studentRows.map((s) => s.userId)));

    // Guard: never delete a user account that also owns a teacher record.
    let exclusiveStudentUserIds = candidateUserIds;
    if (candidateUserIds.length > 0) {
      const teacherMatches = await tx
        .select({ userId: teachers.userId })
        .from(teachers)
        .where(inArray(teachers.userId, candidateUserIds));
      const teacherUserIdSet = new Set(teacherMatches.map((t) => t.userId));
      exclusiveStudentUserIds = candidateUserIds.filter((uid) => !teacherUserIdSet.has(uid));
    }

    // 3. Lock and enumerate all lessons belonging exclusively to this group.
    const lessonRows = await tx
      .select({ id: lessons.id })
      .from(lessons)
      .where(eq(lessons.groupId, groupId))
      .for('update');
    const lessonIds = lessonRows.map((l) => l.id);

    // 4. Delete in strict leaf-to-root FK order (explicit, no blind cascade).
    let deletedAttendance = 0;
    if (studentIds.length > 0 || lessonIds.length > 0) {
      const attCondition =
        studentIds.length > 0 && lessonIds.length > 0
          ? or(inArray(attendance.studentId, studentIds), inArray(attendance.lessonId, lessonIds))
          : studentIds.length > 0
            ? inArray(attendance.studentId, studentIds)
            : inArray(attendance.lessonId, lessonIds);
      const removed = await tx.delete(attendance).where(attCondition).returning({ id: attendance.id });
      deletedAttendance = removed.length;
    }

    if (options?.injectFailureAfterStep === 'attendance') {
      throw new Error('INJECTED_FAILURE_AFTER_ATTENDANCE');
    }

    let deletedParentLinks = 0;
    if (studentIds.length > 0) {
      // Remove only the link rows; parent user accounts remain intact.
      const removed = await tx
        .delete(parentStudents)
        .where(inArray(parentStudents.studentId, studentIds))
        .returning({ id: parentStudents.id });
      deletedParentLinks = removed.length;
    }

    let deletedLessonFiles = 0;
    if (lessonIds.length > 0) {
      const removed = await tx
        .delete(lessonFiles)
        .where(inArray(lessonFiles.lessonId, lessonIds))
        .returning({ id: lessonFiles.id });
      deletedLessonFiles = removed.length;
    }

    const removedLessons = await tx
      .delete(lessons)
      .where(eq(lessons.groupId, groupId))
      .returning({ id: lessons.id });

    const removedTimetable = await tx
      .delete(timetableEntries)
      .where(eq(timetableEntries.groupId, groupId))
      .returning({ id: timetableEntries.id });

    // Remove only group-scoped announcements; school-wide (group_id IS NULL) remain intact.
    let deletedAnnouncements = 0;
    const removedGroupAnnouncements = await tx
      .delete(announcements)
      .where(eq(announcements.groupId, groupId))
      .returning({ id: announcements.id });
    deletedAnnouncements += removedGroupAnnouncements.length;

    let deletedStudents = 0;
    if (studentIds.length > 0) {
      const removed = await tx
        .delete(students)
        .where(inArray(students.id, studentIds))
        .returning({ id: students.id });
      deletedStudents = removed.length;
    }

    let deletedNotifications = 0;
    let deletedMessages = 0;
    let deletedSessions = 0;
    let deletedUsers = 0;

    if (exclusiveStudentUserIds.length > 0) {
      const removedNotifications = await tx
        .delete(notifications)
        .where(inArray(notifications.userId, exclusiveStudentUserIds))
        .returning({ id: notifications.id });
      deletedNotifications = removedNotifications.length;

      const removedMessages = await tx
        .delete(messages)
        .where(
          or(
            inArray(messages.senderId, exclusiveStudentUserIds),
            inArray(messages.recipientId, exclusiveStudentUserIds),
          ),
        )
        .returning({ id: messages.id });
      deletedMessages = removedMessages.length;

      const removedSessions = await tx
        .delete(sessions)
        .where(inArray(sessions.userId, exclusiveStudentUserIds))
        .returning({ id: sessions.id });
      deletedSessions = removedSessions.length;

      const removedStudentAnnouncements = await tx
        .delete(announcements)
        .where(inArray(announcements.authorId, exclusiveStudentUserIds))
        .returning({ id: announcements.id });
      deletedAnnouncements += removedStudentAnnouncements.length;

      await tx
        .update(attendance)
        .set({ recordedBy: null })
        .where(inArray(attendance.recordedBy, exclusiveStudentUserIds));

      await tx
        .update(backgroundJobs)
        .set({ createdBy: null })
        .where(inArray(backgroundJobs.createdBy, exclusiveStudentUserIds));

      const removedUsers = await tx
        .delete(users)
        .where(inArray(users.id, exclusiveStudentUserIds))
        .returning({ id: users.id });
      deletedUsers = removedUsers.length;
    }

    const removedGroup = await tx
      .delete(groups)
      .where(eq(groups.id, groupId))
      .returning({ id: groups.id });

    if (removedGroup.length !== 1) {
      throw new Error('Failed to delete target group record');
    }

    // 5. Post-delete integrity check inside the same transaction.
    const [{ remainingStudents }] = await tx
      .select({ remainingStudents: count() })
      .from(students)
      .where(eq(students.groupId, groupId));
    const [{ remainingLessons }] = await tx
      .select({ remainingLessons: count() })
      .from(lessons)
      .where(eq(lessons.groupId, groupId));
    const [{ remainingTimetable }] = await tx
      .select({ remainingTimetable: count() })
      .from(timetableEntries)
      .where(eq(timetableEntries.groupId, groupId));
    const [{ remainingAnnouncements }] = await tx
      .select({ remainingAnnouncements: count() })
      .from(announcements)
      .where(eq(announcements.groupId, groupId));

    if (
      Number(remainingStudents) > 0 ||
      Number(remainingLessons) > 0 ||
      Number(remainingTimetable) > 0 ||
      Number(remainingAnnouncements) > 0
    ) {
      throw new Error('Hard delete verification failed: orphan records remain');
    }

    return {
      deleted: {
        groupId,
        students: deletedStudents,
        users: deletedUsers,
        attendance: deletedAttendance,
        parentLinks: deletedParentLinks,
        lessons: removedLessons.length,
        lessonFiles: deletedLessonFiles,
        timetableEntries: removedTimetable.length,
        announcements: deletedAnnouncements,
        notifications: deletedNotifications,
        messages: deletedMessages,
        sessions: deletedSessions,
      },
    };
  });
}

export function createGroupsRouter(dbProvider: () => AppDatabase = getDb): Router {
  const groupsRouter = Router();

  groupsRouter.use(requireAuth);

  groupsRouter.get(
    '/',
    requirePermission('groups.read', { legacyRoles: ['admin', 'teacher', 'student', 'parent'] }),
    validateRequest({ query: listGroupsQuerySchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
        const authUser = req.authUser!;
        const parsed = listGroupsQuerySchema.parse(req.query);

        const conditions: SQL[] = [];

      if (authUser.role === 'teacher') {
        const assignedGroupIds = await resolveTeacherAssignedGroupIds(db, authUser.id);
        if (assignedGroupIds.length === 0) {
          res.json({ items: [], total: 0, limit: parsed.limit, offset: parsed.offset });
          return;
        }
        conditions.push(inArray(groups.id, assignedGroupIds));
      } else if (authUser.role === 'student') {
        const studentGroupId = await getGroupIdForStudent(db, authUser.id);
        if (!studentGroupId) {
          res.json({ items: [], total: 0, limit: parsed.limit, offset: parsed.offset });
          return;
        }
        conditions.push(eq(groups.id, studentGroupId));
      } else if (authUser.role === 'parent') {
        const allowedGroupIds = await getAllowedGroupIdsForParent(db, authUser.id);
        if (allowedGroupIds.length === 0) {
          res.json({ items: [], total: 0, limit: parsed.limit, offset: parsed.offset });
          return;
        }
        conditions.push(inArray(groups.id, allowedGroupIds));
      }

      if (parsed.academicYear) {
        conditions.push(eq(groups.academicYear, parsed.academicYear));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const studentCountsSubquery = db
        .select({
          groupId: students.groupId,
          studentCount: sql<number>`count(*)::int`.as('student_count'),
        })
        .from(students)
        .where(sql`${students.groupId} is not null`)
        .groupBy(students.groupId)
        .as('sc');

      const groupRows = await db
        .select({
          ...groupColumns,
          studentCount: sql<number>`coalesce(${studentCountsSubquery.studentCount}, 0)::int`,
          totalCount: sql<number>`count(*) over()::int`,
        })
        .from(groups)
        .leftJoin(studentCountsSubquery, eq(studentCountsSubquery.groupId, groups.id))
        .where(whereClause)
        .orderBy(asc(groups.gradeLevel), asc(groups.name))
        .limit(parsed.limit)
        .offset(parsed.offset);

      let total = Number(groupRows[0]?.totalCount ?? 0);
      if (groupRows.length === 0 && parsed.offset > 0) {
        const [totalRow] = await db.select({ total: count() }).from(groups).where(whereClause);
        total = Number(totalRow?.total ?? 0);
      }

      const items: GroupDto[] = groupRows.map((row) => ({
        id: row.id,
        name: row.name,
        gradeLevel: row.gradeLevel,
        academicYearId: row.academicYearId,
        academicYear: row.academicYear,
        studentCount: Number(row.studentCount ?? 0),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }));

      res.json({
        items,
        total,
        limit: parsed.limit,
        offset: parsed.offset,
      });
    } catch (error) {
      next(error);
    }
  },
);

groupsRouter.post(
  '/',
  requirePermission('groups.create', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ body: createGroupSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const input = createGroupSchema.parse(req.body);

      let resolvedYearName = input.academicYear;
      if (input.academicYearId) {
        const [yearRow] = await db
          .select({ id: academicYears.id, name: academicYears.name })
          .from(academicYears)
          .where(eq(academicYears.id, input.academicYearId))
          .limit(1);
        if (!yearRow) {
          res.status(400).json({ error: 'Selected academic year does not exist' });
          return;
        }
        resolvedYearName = yearRow.name;
      }

      // Use explicit parameterized SQL INSERT so Drizzle does not emit unapplied
      // Gate 3 columns (`version`, `deleted_at`) from `server/schema.ts`.
      const insertedRows = await db.execute<{
        id: string;
        name: string;
        grade_level: string;
        academic_year_id: string | null;
        academic_year: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(sql`
        INSERT INTO schoolhub.groups (name, grade_level, academic_year_id, academic_year)
        VALUES (${input.name}, ${input.gradeLevel}, ${input.academicYearId ?? null}, ${resolvedYearName})
        RETURNING id, name, grade_level, academic_year_id, academic_year, created_at, updated_at
      `);
      const created = insertedRows[0];
      if (!created) {
        throw new Error('Failed to create group');
      }

      const dto: GroupDto = {
        id: created.id,
        name: created.name,
        gradeLevel: created.grade_level,
        academicYearId: created.academic_year_id,
        academicYear: created.academic_year,
        studentCount: 0,
        createdAt: new Date(created.created_at).toISOString(),
        updatedAt: new Date(created.updated_at).toISOString(),
      };

      res.status(201).json({ group: dto });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'A group with this name already exists in this academic year' });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.patch(
  '/:id',
  requirePermission('groups.update', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: updateGroupSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const input = updateGroupSchema.parse(req.body);

      const [[existing], yearRow] = await Promise.all([
        db.select(groupColumns).from(groups).where(eq(groups.id, id)).limit(1),
        input.academicYearId
          ? db
              .select({ id: academicYears.id, name: academicYears.name })
              .from(academicYears)
              .where(eq(academicYears.id, input.academicYearId))
              .limit(1)
              .then((rows) => rows[0] ?? null)
          : Promise.resolve(null),
      ]);
      if (!existing) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      let nextAcademicYearId =
        input.academicYearId !== undefined ? input.academicYearId : existing.academicYearId;
      let nextAcademicYear = input.academicYear ?? existing.academicYear;

      if (input.academicYearId) {
        if (!yearRow) {
          res.status(400).json({ error: 'Selected academic year does not exist' });
          return;
        }
        nextAcademicYearId = yearRow.id;
        nextAcademicYear = yearRow.name;
      }

      const [updated] = await db
        .update(groups)
        .set({
          name: input.name ?? existing.name,
          gradeLevel: input.gradeLevel ?? existing.gradeLevel,
          academicYearId: nextAcademicYearId,
          academicYear: nextAcademicYear,
          updatedAt: new Date(),
        })
        .where(eq(groups.id, id))
        .returning(groupColumns);

      if (!updated) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      const [{ studentCount }] = await db
        .select({ studentCount: count() })
        .from(students)
        .where(eq(students.groupId, id));

      res.json({
        group: {
          id: updated.id,
          name: updated.name,
          gradeLevel: updated.gradeLevel,
          academicYearId: updated.academicYearId,
          academicYear: updated.academicYear,
          studentCount: Number(studentCount ?? 0),
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        } satisfies GroupDto,
      });
    } catch (error) {
      if (getPgErrorCode(error) === '23505') {
        res.status(409).json({ error: 'A group with this name already exists in this academic year' });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.post(
  '/:id/archive',
  requirePermission('groups.archive', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: archiveGroupSchema }),
  async (req, res, next) => {
    try {
      if (!isGroupLifecycleSchemaReady()) {
        res.status(503).json({
          error: 'Group archive is temporarily unavailable until database lifecycle updates are applied.',
          code: 'GROUP_LIFECYCLE_SCHEMA_NOT_READY',
        });
        return;
      }

      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const { expectedVersion } = archiveGroupSchema.parse(req.body);
      const correlationId =
        typeof req.headers['x-correlation-id'] === 'string'
          ? req.headers['x-correlation-id']
          : null;

      const result = await archiveGroup(db, id, expectedVersion, {
        actorUserId: req.authUser?.id ?? null,
        correlationId,
        source: 'api',
      });
      res.json(result);
    } catch (error) {
      if (error instanceof GroupNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof GroupVersionConflictError) {
        res.status(409).json({ error: error.message, code: error.code });
        return;
      }
      if (error instanceof GroupConflictError) {
        res.status(409).json({ error: error.message, code: error.code });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.post(
  '/:id/restore',
  requirePermission('groups.restore', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: restoreGroupSchema }),
  async (req, res, next) => {
    try {
      if (!isGroupLifecycleSchemaReady()) {
        res.status(503).json({
          error: 'Group restore is temporarily unavailable until database lifecycle updates are applied.',
          code: 'GROUP_LIFECYCLE_SCHEMA_NOT_READY',
        });
        return;
      }

      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const { expectedVersion } = restoreGroupSchema.parse(req.body);
      const correlationId =
        typeof req.headers['x-correlation-id'] === 'string'
          ? req.headers['x-correlation-id']
          : null;

      const result = await restoreGroup(db, id, expectedVersion, {
        actorUserId: req.authUser?.id ?? null,
        correlationId,
        source: 'api',
      });
      res.json(result);
    } catch (error) {
      if (error instanceof GroupNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof GroupVersionConflictError) {
        res.status(409).json({ error: error.message, code: error.code });
        return;
      }
      if (error instanceof GroupConflictError) {
        res.status(409).json({ error: error.message, code: error.code });
        return;
      }
      next(error);
    }
  },
);
  groupsRouter.delete(
  '/:id',
  requirePermission('groups.archive', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      if (!isGroupLifecycleSchemaReady()) {
        res.status(503).json({
          error: 'Group deletion is temporarily unavailable until database lifecycle updates are applied.',
          code: 'GROUP_LIFECYCLE_SCHEMA_NOT_READY',
        });
        return;
      }

      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const correlationId =
        typeof req.headers['x-correlation-id'] === 'string'
          ? req.headers['x-correlation-id']
          : null;

      const result = await softDeleteGroup(db, id, undefined, {
        actorUserId: req.authUser?.id ?? null,
        correlationId,
        source: 'legacy_delete',
      });
      res.json(result);
    } catch (error) {
      if (error instanceof GroupNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof GroupConflictError) {
        res.status(409).json({ error: error.message, code: error.code });
        return;
      }
      next(error);
    }
  },
);

groupsRouter.get(
  '/:id/students',
  requirePermission('students.read', { legacyRoles: ['admin', 'teacher'] }),
  requireRole('admin', 'teacher'),
  validateRequest({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);

      // Verify teacher group assignment BEFORE querying group or students (OD-01 / OD-08).
      if (authUser.role === 'teacher') {
        const assignedGroupIds = await resolveTeacherAssignedGroupIds(db, authUser.id);
        if (!assignedGroupIds.includes(id)) {
          res.status(403).json({ error: 'Access denied for this student group' });
          return;
        }
      }

      const [group] = await db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(eq(groups.id, id))
        .limit(1);

      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      if (authUser.role === 'teacher') {
        const rows = await db
          .select({
            id: students.id,
            groupId: students.groupId,
            studentCode: students.studentCode,
            fullName: users.fullName,
          })
          .from(students)
          .innerJoin(users, eq(students.userId, users.id))
          .where(eq(students.groupId, id))
          .orderBy(asc(users.fullName));

        const items: Array<{
          id: string;
          groupId: string | null;
          groupName: string;
          studentCode: string;
          fullName: string;
        }> = rows.map((row) => ({
          id: row.id,
          groupId: row.groupId,
          groupName: group.name,
          studentCode: row.studentCode,
          fullName: row.fullName,
        }));

        res.json({ items });
        return;
      }

      const rows = await db
        .select({
          id: students.id,
          userId: students.userId,
          groupId: students.groupId,
          studentCode: students.studentCode,
          dateOfBirth: students.dateOfBirth,
          fullName: users.fullName,
          username: users.username,
          email: users.email,
          isActive: users.isActive,
        })
        .from(students)
        .innerJoin(users, eq(students.userId, users.id))
        .where(eq(students.groupId, id))
        .orderBy(asc(users.fullName));

      const items: GroupStudentDto[] = rows.map((row) => ({
        ...row,
        groupName: group.name,
      }));

      res.json({ items });
    } catch (error) {
      next(error);
    }
  },
);

groupsRouter.put(
  '/:id/students',
  requirePermission('groups.assign_students', { legacyRoles: ['admin'] }),
  requireRole('admin'),
  validateRequest({ params: idParamSchema, body: assignGroupStudentsSchema }),
  async (req, res, next) => {
    try {
      const db = dbProvider();
      const { id } = idParamSchema.parse(req.params);
      const { studentIds } = assignGroupStudentsSchema.parse(req.body);
      const uniqueIds = Array.from(new Set(studentIds));

      const [group] = await db
        .select({ id: groups.id })
        .from(groups)
        .where(eq(groups.id, id))
        .limit(1);

      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }

      if (uniqueIds.length > 0) {
        const foundStudents = await db
          .select({ id: students.id })
          .from(students)
          .where(inArray(students.id, uniqueIds));
        if (foundStudents.length !== uniqueIds.length) {
          res.status(400).json({ error: 'One or more student IDs were not found' });
          return;
        }
      }

      await db.transaction(async (tx) => {
        if (uniqueIds.length === 0) {
          await tx.update(students).set({ groupId: null }).where(eq(students.groupId, id));
        } else {
          await tx
            .update(students)
            .set({ groupId: null })
            .where(and(eq(students.groupId, id), notInArray(students.id, uniqueIds)));

          await tx
            .update(students)
            .set({ groupId: id })
            .where(inArray(students.id, uniqueIds));
        }
      });

      res.json({ ok: true, groupId: id, studentCount: uniqueIds.length });
    } catch (error) {
      next(error);
    }
  },
  );

  return groupsRouter;
}

export const groupsRouter = createGroupsRouter();
