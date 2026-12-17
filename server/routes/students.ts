import { and, asc, count, eq, inArray, isNull, or } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  idParamSchema,
  paginationQuerySchema,
  uuidSchema,
  type GroupStudentDto,
  type StudentParentLinkDto,
  type StudentParentsResponseDto,
} from '../../shared/schemas.ts';
import { getDb, type AppDatabase } from '../db.ts';
import { resolveTeacherAssignedGroupIds } from '../lib/scope.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups, parentStudents, roles, students, users } from '../schema.ts';

interface TeacherStudentDto {
  id: string;
  groupId: string | null;
  groupName: string | null;
  studentCode: string;
  fullName: string;
}

const listStudentsQuerySchema = paginationQuerySchema.extend({
  groupId: uuidSchema.optional(),
  unassigned: z.enum(['true', 'false']).optional(),
});

export function createStudentsRouter(dbProvider: () => AppDatabase = getDb): Router {
  const router = Router();
  router.use(requireAuth);

  router.get(
    '/',
    requirePermission('students.read', { legacyRoles: ['admin', 'teacher'] }),
    requireRole('admin', 'teacher'),
    validateRequest({ query: listStudentsQuerySchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
      const authUser = req.authUser!;
      const parsed = listStudentsQuerySchema.parse(req.query);

      const conditions = [];

      if (authUser.role === 'teacher') {
        const assignedGroupIds = await resolveTeacherAssignedGroupIds(db, authUser.id);
        if (assignedGroupIds.length === 0) {
          if (parsed.groupId) {
            res.status(403).json({ error: 'Access denied for this student group' });
            return;
          }
          res.json({
            items: [],
            total: 0,
            limit: parsed.limit,
            offset: parsed.offset,
          });
          return;
        }

        if (parsed.groupId) {
          if (!assignedGroupIds.includes(parsed.groupId)) {
            res.status(403).json({ error: 'Access denied for this student group' });
            return;
          }
          conditions.push(eq(students.groupId, parsed.groupId));
        } else if (parsed.unassigned === 'true') {
          // Teachers may only access students belonging to their assigned groups (OD-01).
          res.json({
            items: [],
            total: 0,
            limit: parsed.limit,
            offset: parsed.offset,
          });
          return;
        } else {
          conditions.push(inArray(students.groupId, assignedGroupIds));
        }
      } else {
        // admin
        if (parsed.groupId) {
          conditions.push(eq(students.groupId, parsed.groupId));
        } else if (parsed.unassigned === 'true') {
          conditions.push(isNull(students.groupId));
        }
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      if (authUser.role === 'teacher') {
        const [rows, totalRows] = await Promise.all([
          db
            .select({
              id: students.id,
              groupId: students.groupId,
              groupName: groups.name,
              studentCode: students.studentCode,
              fullName: users.fullName,
            })
            .from(students)
            .innerJoin(users, eq(students.userId, users.id))
            .leftJoin(groups, eq(students.groupId, groups.id))
            .where(whereClause)
            .orderBy(asc(users.fullName))
            .limit(parsed.limit)
            .offset(parsed.offset),
          db.select({ total: count() }).from(students).where(whereClause),
        ]);

        const items: TeacherStudentDto[] = rows.map((row) => ({
          id: row.id,
          groupId: row.groupId,
          groupName: row.groupName,
          studentCode: row.studentCode,
          fullName: row.fullName,
        }));

        res.json({
          items,
          total: Number(totalRows[0]?.total ?? 0),
          limit: parsed.limit,
          offset: parsed.offset,
        });
        return;
      }

      const [rows, totalRows] = await Promise.all([
        db
          .select({
            id: students.id,
            userId: students.userId,
            groupId: students.groupId,
            groupName: groups.name,
            studentCode: students.studentCode,
            dateOfBirth: students.dateOfBirth,
            fullName: users.fullName,
            username: users.username,
            email: users.email,
            isActive: users.isActive,
          })
          .from(students)
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, eq(students.groupId, groups.id))
          .where(whereClause)
          .orderBy(asc(users.fullName))
          .limit(parsed.limit)
          .offset(parsed.offset),
        db.select({ total: count() }).from(students).where(whereClause),
      ]);

      const items: GroupStudentDto[] = rows;

      res.json({
        items,
        total: Number(totalRows[0]?.total ?? 0),
        limit: parsed.limit,
        offset: parsed.offset,
      });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/:id/parents',
    requirePermission('parent_students.view', {
      legacyRoles: ['admin', 'teacher', 'student', 'parent'],
    }),
    requireRole('admin', 'teacher', 'student', 'parent'),
    validateRequest({ params: idParamSchema }),
    async (req, res, next) => {
      try {
        const db = dbProvider();
      const authUser = req.authUser!;
      const { id } = idParamSchema.parse(req.params);

      let resolvedStudentId = id;
      let studentMeta: {
        id: string;
        userId: string;
        studentCode: string;
        fullName: string;
        groupId: string | null;
        groupName: string | null;
      } | null = null;

      if (authUser.role === 'student') {
        const [ownStudent] = await db
          .select({
            id: students.id,
            userId: students.userId,
            studentCode: students.studentCode,
            fullName: users.fullName,
            groupId: students.groupId,
            groupName: groups.name,
          })
          .from(students)
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, and(eq(students.groupId, groups.id), isNull(groups.deletedAt)))
          .where(
            and(
              eq(students.userId, authUser.id),
              or(eq(students.id, id), eq(students.userId, id)),
            ),
          )
          .limit(1);

        if (!ownStudent) {
          res.status(403).json({ error: 'Students may only view their own linked parents' });
          return;
        }
        studentMeta = ownStudent;
        resolvedStudentId = ownStudent.id;
      } else if (authUser.role === 'parent') {
        const [linkedRow] = await db
          .select({
            id: students.id,
            userId: students.userId,
            studentCode: students.studentCode,
            fullName: users.fullName,
            groupId: students.groupId,
            groupName: groups.name,
          })
          .from(parentStudents)
          .innerJoin(students, eq(parentStudents.studentId, students.id))
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, and(eq(students.groupId, groups.id), isNull(groups.deletedAt)))
          .where(
            and(eq(parentStudents.parentUserId, authUser.id), eq(parentStudents.studentId, id)),
          )
          .limit(1);

        if (!linkedRow) {
          res
            .status(403)
            .json({ error: 'Parents may only view relationships involving their linked children' });
          return;
        }
        studentMeta = linkedRow;
        resolvedStudentId = linkedRow.id;
      } else if (authUser.role === 'teacher') {
        const assignedGroupIds = await resolveTeacherAssignedGroupIds(db, authUser.id);
        if (assignedGroupIds.length === 0) {
          res.status(403).json({
            error: 'Teachers may only view linked parents for students in their authorized groups',
          });
          return;
        }

        const [teacherScopedStudent] = await db
          .select({
            id: students.id,
            userId: students.userId,
            studentCode: students.studentCode,
            fullName: users.fullName,
            groupId: students.groupId,
            groupName: groups.name,
          })
          .from(students)
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, and(eq(students.groupId, groups.id), isNull(groups.deletedAt)))
          .where(and(eq(students.id, id), inArray(students.groupId, assignedGroupIds)))
          .limit(1);

        if (!teacherScopedStudent) {
          res.status(403).json({
            error: 'Teachers may only view linked parents for students in their authorized groups',
          });
          return;
        }
        studentMeta = teacherScopedStudent;
      } else {
        // admin
        const [adminStudent] = await db
          .select({
            id: students.id,
            userId: students.userId,
            studentCode: students.studentCode,
            fullName: users.fullName,
            groupId: students.groupId,
            groupName: groups.name,
          })
          .from(students)
          .innerJoin(users, eq(students.userId, users.id))
          .leftJoin(groups, and(eq(students.groupId, groups.id), isNull(groups.deletedAt)))
          .where(eq(students.id, id))
          .limit(1);

        if (!adminStudent) {
          res.status(404).json({ error: 'Student not found' });
          return;
        }
        studentMeta = adminStudent;
      }

      const parentRows = await db
        .select({
          linkId: parentStudents.id,
          parentUserId: users.id,
          fullName: users.fullName,
          username: users.username,
          email: users.email,
          relationship: parentStudents.relationship,
          isActive: users.isActive,
          linkedAt: parentStudents.createdAt,
        })
        .from(parentStudents)
        .innerJoin(users, eq(parentStudents.parentUserId, users.id))
        .innerJoin(roles, eq(users.roleId, roles.id))
        .where(and(eq(parentStudents.studentId, resolvedStudentId), eq(roles.name, 'parent')))
        .orderBy(asc(users.fullName));

      const items: StudentParentLinkDto[] = parentRows.map((row) => ({
        linkId: row.linkId,
        parentUserId: row.parentUserId,
        fullName: row.fullName,
        username: row.username,
        email: row.email,
        relationship: row.relationship,
        isActive: row.isActive,
        linkedAt: row.linkedAt.toISOString(),
      }));

      res.json({
        student: {
          id: studentMeta.id,
          userId: studentMeta.userId,
          studentCode: studentMeta.studentCode,
          fullName: studentMeta.fullName,
          groupId: studentMeta.groupId ?? null,
          groupName: studentMeta.groupName ?? null,
        },
        items,
      } satisfies StudentParentsResponseDto);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export const studentsRouter = createStudentsRouter();

