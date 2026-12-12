import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import {
  paginationQuerySchema,
  uuidSchema,
  type GroupStudentDto,
} from '../../shared/schemas.ts';
import { getDb } from '../db.ts';
import { requireAuth, requireRole } from '../middleware/auth.ts';
import { validateRequest } from '../middleware/validate.ts';
import { groups, students, users } from '../schema.ts';

export const studentsRouter = Router();

const listStudentsQuerySchema = paginationQuerySchema.extend({
  groupId: uuidSchema.optional(),
  unassigned: z.enum(['true', 'false']).optional(),
});

studentsRouter.use(requireAuth, requireRole('admin', 'teacher'));

studentsRouter.get(
  '/',
  validateRequest({ query: listStudentsQuerySchema }),
  async (req, res, next) => {
    try {
      const db = getDb();
      const parsed = listStudentsQuerySchema.parse(req.query);

      const conditions = [];
      if (parsed.groupId) {
        conditions.push(eq(students.groupId, parsed.groupId));
      } else if (parsed.unassigned === 'true') {
        conditions.push(isNull(students.groupId));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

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
