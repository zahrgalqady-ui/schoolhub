import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  paginationQuerySchema,
  uuidSchema,
  type GroupStudentDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { resolveTeacherAssignedGroupIds } from '../lib/scope.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { requirePermission } from '../middleware/rbac.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups, students, users } from '../schema.ts';

export const studentsRouter = Router();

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

studentsRouter.use(requireAuth, requireRole('admin', 'teacher'));

studentsRouter.get(
  '/',
  requirePermission('students.read', { legacyRoles: ['admin', 'teacher'] }),
  validateRequest({ query: listStudentsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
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
